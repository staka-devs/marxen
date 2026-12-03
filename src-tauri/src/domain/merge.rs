//! Three-way merge of AI range edits with the user's concurrent edits.
//!
//! The AI edits a copy of `base`; meanwhile the user turns `base` into `live`.
//! Edits that touch none of the user's changes move by the length the user
//! added or removed before them. An edit that overlaps or touches a user
//! change is a conflict, and the whole merge is refused.
use crate::contracts::{TextEdit, Utf16Offset, Utf16Range};
use crate::domain::isolation::{minimal_edit, utf16_len};

/// More differing lines than this are not merged; the caller reports a conflict.
const MAX_DIFF_LINES: isize = 2000;

/// Differing line runs as `(base_from, base_to, live_from, live_to)`, or None past `MAX_DIFF_LINES`.
fn line_hunks(a: &[&str], b: &[&str]) -> Option<Vec<(usize, usize, usize, usize)>> {
    let (n, m) = (a.len() as isize, b.len() as isize);
    let offset = n + m + 1;
    let mut v = vec![0isize; (2 * offset + 1) as usize];
    // trace[d] keeps diagonals -d..=d after step d, for the backtrack below.
    let mut trace: Vec<Vec<isize>> = Vec::new();
    let mut end = None;
    'search: for d in 0..=(n + m).min(MAX_DIFF_LINES) {
        for k in (-d..=d).step_by(2) {
            let at = |k: isize| (k + offset) as usize;
            let mut x = if k == -d || (k != d && v[at(k - 1)] < v[at(k + 1)]) {
                v[at(k + 1)]
            } else {
                v[at(k - 1)] + 1
            };
            let mut y = x - k;
            while x < n && y < m && a[x as usize] == b[y as usize] {
                x += 1;
                y += 1;
            }
            v[at(k)] = x;
            if x >= n && y >= m {
                end = Some(d);
                break 'search;
            }
        }
        trace.push(v[(offset - d) as usize..=(offset + d) as usize].to_vec());
    }
    let end = end?;
    let (mut x, mut y) = (n, m);
    // One line deleted (true) or inserted (false) at each base/live point, last first.
    let mut steps = Vec::new();
    for d in (1..=end).rev() {
        let previous = &trace[(d - 1) as usize];
        let get = |k: isize| previous[(k + d - 1) as usize];
        let k = x - y;
        let prior_k = if k == -d || (k != d && get(k - 1) < get(k + 1)) {
            k + 1
        } else {
            k - 1
        };
        let prior_x = get(prior_k);
        let prior_y = prior_x - prior_k;
        while x > prior_x && y > prior_y {
            x -= 1;
            y -= 1;
        }
        steps.push((prior_x as usize, prior_y as usize, x > prior_x));
        x = prior_x;
        y = prior_y;
    }
    let mut hunks: Vec<(usize, usize, usize, usize)> = Vec::new();
    for (x, y, deleted) in steps.into_iter().rev() {
        let (to_x, to_y) = if deleted { (x + 1, y) } else { (x, y + 1) };
        match hunks.last_mut() {
            Some(last) if last.1 == x && last.3 == y => {
                last.1 = to_x;
                last.3 = to_y;
            }
            _ => hunks.push((x, to_x, y, to_y)),
        }
    }
    Some(hunks)
}

/// Exact changes turning `base` into `live`, as edits in `base` UTF-16 offsets; None when too many lines differ.
pub(crate) fn text_changes(base: &str, live: &str) -> Option<Vec<TextEdit>> {
    let a: Vec<&str> = base.split_inclusive('\n').collect();
    let b: Vec<&str> = live.split_inclusive('\n').collect();
    let mut starts = Vec::with_capacity(a.len() + 1);
    let mut total = 0u32;
    for line in &a {
        starts.push(total);
        total += utf16_len(line);
    }
    starts.push(total);
    let mut changes = Vec::new();
    for (a_from, a_to, b_from, b_to) in line_hunks(&a, &b)? {
        // A hunk spans whole lines; keep only the characters that differ inside it.
        let Some(edit) = minimal_edit(&a[a_from..a_to].concat(), &b[b_from..b_to].concat()) else {
            continue;
        };
        let at = starts[a_from];
        changes.push(TextEdit {
            range: Utf16Range {
                start: Utf16Offset(at + edit.range.start.0),
                end: Utf16Offset(at + edit.range.end.0),
            },
            text: edit.text,
        });
    }
    Some(changes)
}

/// Move AI `edits` made against `base` onto `live`; None when a user change overlaps or touches one of them.
pub(crate) fn rebase_edits(base: &str, live: &str, edits: &[TextEdit]) -> Option<Vec<TextEdit>> {
    if base == live {
        return Some(edits.to_vec());
    }
    let changes = text_changes(base, live)?;
    edits
        .iter()
        .map(|edit| {
            let (start, end) = (edit.range.start.0 as i64, edit.range.end.0 as i64);
            let mut shift = 0i64;
            for change in &changes {
                let (from, to) = (change.range.start.0 as i64, change.range.end.0 as i64);
                if from <= end && start <= to {
                    return None;
                }
                if to < start {
                    shift += utf16_len(&change.text) as i64 - (to - from);
                }
            }
            Some(TextEdit {
                range: Utf16Range {
                    start: Utf16Offset((start + shift) as u32),
                    end: Utf16Offset((end + shift) as u32),
                },
                text: edit.text.clone(),
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Apply edits in base offsets, last first, as the actor does.
    fn apply(text: &str, edits: &[TextEdit]) -> String {
        let mut units: Vec<u16> = text.encode_utf16().collect();
        for edit in edits.iter().rev() {
            let (start, end) = (edit.range.start.0 as usize, edit.range.end.0 as usize);
            units.splice(start..end, edit.text.encode_utf16());
        }
        String::from_utf16(&units).unwrap()
    }

    /// Changes found by the line diff rebuild the live text exactly, including multi-byte and CRLF lines.
    #[test]
    fn text_changes_rebuild_live() {
        for (base, live) in [
            ("a\nb\nc\n", "a\nB\nc\nd\n"),
            ("一\r\n二\r\n三\r\n", "零\r\n一\r\n三\r\n😀"),
            ("", "new\n"),
            ("x\ny\n", ""),
            ("same\n", "same\n"),
        ] {
            assert_eq!(
                apply(base, &text_changes(base, live).unwrap()),
                live,
                "{base:?} -> {live:?}"
            );
        }
    }

    /// The AI edit moves past user edits before it and ignores those after it.
    #[test]
    fn rebase_moves_edits_past_user_changes() {
        let base = "title\n\nAI part\n\nend\n";
        let at = base.find("AI part").unwrap() as u32;
        let ai = [TextEdit {
            range: Utf16Range {
                start: Utf16Offset(at),
                end: Utf16Offset(at + 7),
            },
            text: "AI の文章".into(),
        }];
        let live = "タイトル追加\ntitle\n\nAI part\n\nend\nmore\n";
        let rebased = rebase_edits(base, live, &ai).unwrap();
        assert_eq!(
            apply(live, &rebased),
            "タイトル追加\ntitle\n\nAI の文章\n\nend\nmore\n"
        );
    }

    /// Edits on the same line but outside the AI range still merge; touching the range is a conflict.
    #[test]
    fn rebase_refuses_only_overlapping_changes() {
        let base = "prefix target suffix\n";
        let ai = [TextEdit {
            range: Utf16Range {
                start: Utf16Offset(7),
                end: Utf16Offset(13),
            },
            text: "TARGET".into(),
        }];
        assert_eq!(
            apply(
                "pre-fix target suffix\n",
                &rebase_edits(base, "pre-fix target suffix\n", &ai).unwrap()
            ),
            "pre-fix TARGET suffix\n"
        );
        assert!(rebase_edits(base, "prefix targets suffix\n", &ai).is_none());
        assert!(rebase_edits(base, "prefix tar suffix\n", &ai).is_none());
    }
}
