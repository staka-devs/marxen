import { expect, test, type Page } from "@playwright/test";

test("view settings preserve live selection and show mode-specific cursor", async ({ page }) => {
  await page.goto("/tests/live/harness/live.html");
  await page.evaluate(() => { window.__harness.setValue("編集位置 😀 の確認\n\n次の段落\n"); window.__harness.echoCursor(3, 3); window.__harness.setVimMode("normal"); });
  await page.locator(".cm-content").focus();
  await expect(page.locator(".cm-activeLine")).toContainText("編集位置");
  await expect.poll(() => page.locator(".cm-cursor").first().evaluate((el) => parseFloat(getComputedStyle(el).width))).toBeGreaterThan(5);
  const value = await page.evaluate(() => window.__harness.getValue());
  await page.evaluate(() => window.__harness.setPreferences({ fontSize: 22, lineHeight: 2, lineNumbers: false, wordWrap: false }));
  await expect(page.locator(".cm-editor")).toHaveCSS("font-size", "22px");
  await expect(page.locator(".cm-content")).toHaveCSS("line-height", "44px");
  await expect(page.locator(".cm-lineNumbers")).toHaveCount(0);
  await expect(page.locator(".cm-lineWrapping")).toHaveCount(0);
  expect(await page.evaluate(() => window.__harness.getValue())).toBe(value);
  expect(await page.evaluate(() => window.__harness.getEdits())).toEqual([]);
  await page.evaluate(() => window.__harness.setVimMode("insert"));
  await expect(page.locator(".cm-cursor").first()).toHaveCSS("width", "2px");
  await page.keyboard.type("Z");
  await expect.poll(() => harnessValue(page)).toBe(value.slice(0, 3) + "Z" + value.slice(3));
  expect(await page.evaluate(() => window.__harness.getEdits())).toEqual([[{ range: { start: 3, end: 3 }, text: "Z" }]]);
});

test("line numbers sit on rendered code lines, keep clear of the text and never overlap", async ({ page }) => {
  await page.goto("/tests/live/harness/live.html");
  await page.evaluate(() => window.__harness.setValue(["見出し", "", "```ts", "const a = 1;", "const b = 2;", "```", "", "```python", "print('x')", "```", "", "| a | b |", "| - | - |", "| 1 | 2 |", "", "末尾"].join("\n")));
  const code = page.locator('.marxen-block-lines[data-layout="code"]');
  await expect(code.first()).toHaveText("45");
  await expect(code.nth(1)).toHaveText("9");
  for (const fontSize of [12, 15, 22]) {
    await page.evaluate((size) => window.__harness.setPreferences({ fontSize: size, lineHeight: 2 }), fontSize);
    await expect.poll(() => page.evaluate(() => {
      // Re-rendering after a settings change briefly removes the block; keep polling until it is back.
      const pre = document.querySelector(".marxen-live-widget pre");
      const column = document.querySelector('.marxen-block-lines[data-layout="code"]');
      if (!pre || !column) return Infinity;
      const lines = [...pre.querySelectorAll(".line")].map((line) => { const box = line.getBoundingClientRect(); return box.top + box.height / 2; });
      const numbers = [...column.children].map((number) => { const box = number.getBoundingClientRect(); return box.top + box.height / 2; });
      if (lines.length !== numbers.length) return Infinity;
      return Math.max(...numbers.map((center, index) => Math.abs(center - lines[index])));
    })).toBeLessThan(2);
  }
  const layout = await page.evaluate(() => {
    const labels = [...document.querySelectorAll(".cm-lineNumbers .cm-gutterElement")].flatMap((element) => element.querySelector(".marxen-block-lines") ? [...element.querySelector(".marxen-block-lines")!.children] : [element]).filter((element) => element.textContent).map((element) => {
      const range = document.createRange(); range.selectNodeContents(element); return range.getBoundingClientRect();
    });
    const sorted = labels.sort((a, b) => a.top - b.top);
    return {
      gap: document.querySelector(".cm-content")!.getBoundingClientRect().left - Math.max(...labels.map((box) => box.right)),
      overlap: Math.max(...sorted.slice(1).map((box, index) => sorted[index].bottom - box.top)),
    };
  });
  expect(layout.gap).toBeGreaterThanOrEqual(12);
  expect(layout.overlap).toBeLessThanOrEqual(0);
});

/** Add a database view with the given layout through its "+" menu, as a user does. */
async function addView(page: Page, layout: string): Promise<void> {
  const database = page.locator('[data-marxen-kind="database"][data-hydrated="true"]');
  await database.getByRole("button", { name: "ビューを追加" }).click();
  await database.locator(".marxen-database-popover").getByRole("button", { name: layout, exact: true }).click();
}

test("a database is used through its own UI and never turns into its SQL", async ({ page }) => {
  await page.goto("/tests/live/harness/live.html");
  await page.evaluate(() => window.__harness.setValue(["# タスク", "", "```database", "CREATE TABLE タスク (名前 TEXT, 状態 TEXT)", "```", "", "末尾"].join("\n")));
  const database = page.locator('[data-marxen-kind="database"][data-hydrated="true"]');
  await expect(database.locator(".marxen-special-title")).toHaveText("タスク");
  await expect(database.locator("details.marxen-source")).toBeHidden();
  await database.locator(".marxen-special-title").click();
  await database.locator(".marxen-database-add-row").click();
  await page.keyboard.type("買い物");
  await page.keyboard.press("Tab");
  await page.keyboard.type("todo");
  await page.keyboard.press("Enter");
  await expect(database.locator('input[data-column="状態"]')).toHaveValue("todo");
  await expect(page.locator(".cm-line", { hasText: "CREATE TABLE" })).toHaveCount(0);
  await addView(page, "ボード");
  await expect.poll(() => page.evaluate(() => window.__harness.getValue())).toContain("view: table\nview: ボード (board)\nCREATE TABLE");
  await expect(page.locator('[data-marxen-kind="database"][data-hydrated="true"] .marxen-board-lane')).toHaveCount(2);
  await expect(page.locator(".cm-line", { hasText: "CREATE TABLE" })).toHaveCount(0);
});

test("select options are picked from a list, group the board and keep the editor's width", async ({ page }) => {
  await page.goto("/tests/live/harness/live.html");
  await page.evaluate(() => window.__harness.setValue(["```database", "CREATE TABLE タスク (名前 TEXT, 状態 TEXT_SELECT, タグ TEXT_MULTI_SELECT)", "```", "", "末尾"].join("\n")));
  const database = page.locator('[data-marxen-kind="database"][data-hydrated="true"]');
  await database.locator(".marxen-database-add-row").click();
  await page.keyboard.type("設計");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await page.keyboard.type("進行中");
  await page.keyboard.press("Enter");
  await expect(database.locator('[data-column="状態"] .marxen-option')).toHaveText("進行中");
  await database.locator('[data-place="grid"][data-column="タグ"]').click();
  for (const tag of ["UI", "急ぎ"]) {
    await page.keyboard.type(tag);
    await page.keyboard.press("Enter");
  }
  await page.keyboard.press("Escape");
  await expect(database.locator('[data-column="タグ"] .marxen-option')).toHaveText(["UI", "急ぎ"]);
  await addView(page, "ボード");
  const board = page.locator('[data-marxen-kind="database"][data-hydrated="true"]');
  await expect(board.locator(".marxen-board-lane")).toHaveCount(2);
  for (let index = 0; index < 3; index += 1) await board.locator(".marxen-board-lane").last().locator(".marxen-database-add-row").click();
  const widths = await page.evaluate(() => [document.querySelector(".cm-content")!.getBoundingClientRect().width, document.querySelector(".cm-scroller")!.clientWidth]);
  expect(widths[0]).toBeLessThanOrEqual(widths[1]);
});

test("formula columns follow edits, the footer totals them and the timeline draws dated rows", async ({ page }) => {
  await page.goto("/tests/live/harness/live.html");
  await page.evaluate(() => window.__harness.setValue(["```database", 'formula: 倍 = prop("数") * 2', "date: 開始", "CREATE TABLE 作業 (名前 TEXT, 数 NUMERIC, 開始 DATE)", "```", "", "末尾"].join("\n")));
  const database = page.locator('[data-marxen-kind="database"][data-hydrated="true"]');
  await database.locator(".marxen-database-add-row").click();
  await page.keyboard.type("設計");
  await page.keyboard.press("Tab");
  await page.keyboard.type("21");
  await page.keyboard.press("Tab");
  await database.locator('[data-place="grid"][data-column="開始"]').fill("2026-12-01");
  await expect(database.locator("tbody .marxen-database-readonly")).toHaveText("42");
  await database.locator(".marxen-database-calc select").nth(3).selectOption("sum");
  await expect(database.locator(".marxen-database-calc-value")).toHaveText("42");
  await addView(page, "タイムライン");
  await expect(page.locator('[data-marxen-kind="database"][data-hydrated="true"] .marxen-timeline-bar')).toHaveText("設計");
});

test("grouped tables, yen totals, list formulas and the chart and form views work in a real browser", async ({ page }) => {
  await page.goto("/tests/live/harness/live.html");
  await page.evaluate(() => window.__harness.setValue(["```database", "group: 状態", "format: 価格 = yen", "calc: 価格 = sum", 'formula: 数 = prop("タグ").filter(current != "古").length()', "CREATE TABLE 品 (名前 TEXT, 価格 NUMERIC, 状態 TEXT_STATUS, タグ TEXT_MULTI_SELECT)", "```", "", "末尾"].join("\n")));
  const database = page.locator('[data-marxen-kind="database"][data-hydrated="true"]');
  await database.locator(".marxen-database-add-row").click();
  await page.keyboard.type("机");
  await page.keyboard.press("Tab");
  await page.keyboard.type("1200");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await page.locator(".marxen-option-item", { hasText: "進行中" }).click();
  await database.locator('[data-place="grid"][data-column="タグ"]').click();
  for (const tag of ["新", "古"]) {
    await page.keyboard.type(tag);
    await page.keyboard.press("Enter");
  }
  await page.keyboard.press("Escape");
  await expect(database.locator(".marxen-database-group-heading").first()).toHaveText("進行中1");
  await expect(database.locator(".marxen-database-calc-value")).toContainText("1,200");
  await expect(database.locator("tbody .marxen-database-readonly")).toHaveText("1");
  await addView(page, "グラフ");
  await expect(page.locator('[data-marxen-kind="database"][data-hydrated="true"] .marxen-chart-row').first()).toHaveText("進行中1");
  await addView(page, "フォーム");
  const form = page.locator('[data-marxen-kind="database"][data-hydrated="true"] .marxen-database-form');
  await form.getByLabel("名前").fill("椅子");
  await form.getByRole("button", { name: "送信" }).click();
  await expect.poll(() => harnessValue(page)).toContain("view: フォーム (form)");
  await page.locator('[data-marxen-kind="database"][data-hydrated="true"]').getByRole("tab", { name: "表" }).click();
  await expect(page.locator('[data-marxen-kind="database"][data-hydrated="true"] tbody [data-column="名前"]')).toHaveCount(2);
});

test("native focus keeps the caret even when the main thread stalls right after it", async ({ page }) => {
  await page.goto("/tests/live/harness/live.html");
  const content = page.locator(".cm-content");
  await page.evaluate(() => { window.__harness.setValue("編集位置"); window.__harness.echoCursor(3, 3); });
  await expect(content).toContainText("編集位置");
  await content.evaluate((element: HTMLElement) => {
    element.focus();
    // CodeMirror only recognises the browser's jump to the start within 200ms of focus.
    const end = Date.now() + 300;
    while (Date.now() < end) { /* stall */ }
  });
  await page.keyboard.type("Z");
  await expect.poll(() => harnessValue(page)).toBe("編集位Z置");
  expect(await page.evaluate(() => window.__harness.getEdits())).toEqual([[{ range: { start: 3, end: 3 }, text: "Z" }]]);
});

test("browser IME composition sends only the final Unicode range edit", async ({ page, context }) => {
  await page.goto("/tests/live/harness/live.html");
  const before = "前😀後\n";
  await page.evaluate((text) => window.__harness.setValue(text), before);
  const content = page.locator(".cm-content");
  await expect(content).toContainText("前😀後");
  await page.evaluate(() => window.__harness.echoCursor(3, 3));
  await content.focus();
  const input = await context.newCDPSession(page);
  // Chromium generates its actual composition/input events; this checks
  // the browser engine, independently of native OS IME validation.
  await input.send("Input.imeSetComposition", { text: "に", selectionStart: 1, selectionEnd: 1 });
  await expect(content).toContainText("前😀に後");
  expect(await page.evaluate(() => window.__harness.getEdits())).toEqual([]);
  expect(await harnessValue(page)).toBe(before);
  await input.send("Input.imeSetComposition", { text: "にほん", selectionStart: 3, selectionEnd: 3 });
  await expect(content).toContainText("前😀にほん後");
  expect(await page.evaluate(() => window.__harness.getEdits())).toEqual([]);
  await input.send("Input.insertText", { text: "日本語😀" });
  await expect.poll(() => harnessValue(page)).toBe("前😀日本語😀後\n");
  expect(await page.evaluate(() => window.__harness.getEdits())).toEqual([
    [{ range: { start: 3, end: 3 }, text: "日本語😀" }],
  ]);
  await input.detach();
});

test("cancelled browser IME composition sends no edit", async ({ page, context }) => {
  await page.goto("/tests/live/harness/live.html");
  const before = "取消😀\n";
  await page.evaluate((text) => window.__harness.setValue(text), before);
  const content = page.locator(".cm-content");
  await expect(content).toContainText("取消😀");
  await page.evaluate(() => window.__harness.echoCursor(2, 2));
  await content.focus();
  const input = await context.newCDPSession(page);
  await input.send("Input.imeSetComposition", { text: "未確定", selectionStart: 3, selectionEnd: 3 });
  await expect(content).toContainText("取消未確定😀");
  expect(await page.evaluate(() => window.__harness.getEdits())).toEqual([]);
  await input.send("Input.imeSetComposition", { text: "", selectionStart: 0, selectionEnd: 0 });
  await expect(content).toContainText("取消😀");
  expect(await harnessValue(page)).toBe(before);
  expect(await page.evaluate(() => window.__harness.getEdits())).toEqual([]);
  await input.detach();
});

test("Normal mode IME cannot commit text into the Vim document", async ({ page, context }) => {
  await page.goto("/tests/live/harness/live.html");
  const before = "Vim の本文😀\n";
  await page.evaluate((text) => { window.__harness.setValue(text); window.__harness.setVimMode("normal"); window.__harness.echoCursor(0, 0); }, before);
  await page.locator(".cm-content").focus();
  const input = await context.newCDPSession(page);
  await input.send("Input.imeSetComposition", { text: "にほんご", selectionStart: 4, selectionEnd: 4 });
  await input.send("Input.insertText", { text: "日本語" });
  await expect.poll(() => page.locator(".cm-content").innerText()).toContain("Vim の本文😀");
  await expect(page.locator(".cm-content")).not.toContainText("日本語");
  expect(await harnessValue(page)).toBe(before);
  expect(await page.evaluate(() => window.__harness.getEdits())).toEqual([]);
  await input.detach();
});

// Issue #6 live widgets: real inline preview inside CodeMirror.
// The harness mounts ONE CodeMirrorEditor with livePreview and no separate
// preview pane. Meaningful assertions target widgets INSIDE `.cm-content`.

/** Read the harness editor value for live-widget assertions. */
async function harnessValue(page: Page): Promise<string> {
  return page.evaluate(() => window.__harness.getValue());
}

/** Park the cursor past the last block so every block renders as a widget. */
async function parkCursorAtEnd(page: Page): Promise<void> {
  await page.evaluate(() => {
    const value = window.__harness.getValue();
    window.__harness.echoCursor(value.length, value.length);
  });
}

test("widgets render inside one editor, active block stays raw", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/tests/live/harness/live.html");
  const content = page.locator(".cm-content");

  await expect(page.locator(".cm-editor")).toHaveCount(1);
  expect(await page.locator('[data-testid="preview"]').count()).toBe(0);

  // Inactive blocks render as widgets inside the editor content.
  await expect(content.locator(".marxen-live-widget table").first()).toBeVisible();
  // The block holding the cursor (heading at offset 0) stays raw source.
  await expect(content.getByText("# ライブ見出し")).toBeVisible();
  expect(await content.locator(".marxen-live-widget h1").count()).toBe(0);

  // Clicking a paragraph widget moves the cursor there: it turns raw while
  // the heading becomes a widget. The raw paragraph styles its bold span in
  // place (ADR-0164); its markers show only while the cursor touches it.
  await content.locator(".marxen-live-widget").getByText("太字").first().click();
  await expect(content.locator(".cm-line .marxen-live-strong").getByText("太字")).toBeVisible();
  await expect(content.locator(".marxen-live-widget h1")).toBeVisible();
  expect(await content.getByText("# ライブ見出し").count()).toBe(0);
});

test("task checkbox emits a minimal range edit preserving unrelated bytes", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/tests/live/harness/live.html");
  const content = page.locator(".cm-content");
  await expect(content.locator(".marxen-live-widget table").first()).toBeVisible();

  const before = await harnessValue(page);
  const lineStart = before.indexOf("- [ ] 未完了タスク");
  expect(lineStart).toBeGreaterThanOrEqual(0);
  const lineEnd = lineStart + "- [ ] 未完了タスク".length;

  const box = content.locator('.marxen-live-widget li.task-list-item input[type="checkbox"]').first();
  await expect(box).toBeEnabled();
  await box.click();
  await page.waitForFunction(() => window.__harness.getEdits().length > 0);

  const edits = await page.evaluate(() => window.__harness.getEdits());
  expect(edits).toHaveLength(1);
  // One line-level range edit: `- [ ]` -> `- [x]`, nothing else.
  expect(edits[0]).toEqual([{ range: { start: lineStart, end: lineEnd }, text: "- [x] 未完了タスク" }]);

  const after = await harnessValue(page);
  expect(after.slice(0, lineStart)).toBe(before.slice(0, lineStart));
  expect(after.slice(lineEnd)).toBe(before.slice(lineEnd));
  expect(after.slice(lineStart, lineEnd)).toBe("- [x] 未完了タスク");
});

test("rendered list and table use compact document spacing", async ({ page }) => {
  await page.goto("/tests/live/harness/live.html");
  await page.evaluate(() => window.__harness.setValue("# 見出し\n\n- [ ] 一つ\n- [ ] 二つ\n\n| 項目 | 状態 |\n| --- | --- |\n| Markdown | 保持 |\n"));
  const list = page.locator(".marxen-live-widget ul");
  const table = page.locator(".marxen-live-widget table");
  await expect(table).toBeVisible();
  const listBox = await list.boundingBox();
  const tableBox = await table.boundingBox();
  expect(listBox).not.toBeNull();
  expect(tableBox).not.toBeNull();
  expect(tableBox!.y - (listBox!.y + listBox!.height)).toBeLessThan(90);
});

test("highlighted code follows dark, light, and contrast themes without changing source", async ({ page }) => {
  await page.goto("/tests/live/harness/live.html");
  const source = '# 見出し\n\n```rust\nfn main() { println!("日本語 😀"); }\n```\n';
  await page.evaluate((text) => window.__harness.setValue(text), source);
  const code = page.locator(".cm-content .marxen-live-widget pre.shiki");
  await expect(code).toBeVisible();
  const stringToken = code.locator("span").filter({ hasText: /^"日本語 😀"$/ }).last();
  for (const [theme, background, foreground] of [
    ["dark", "rgb(36, 41, 46)", "rgb(158, 203, 255)"],
    ["light", "rgb(255, 255, 255)", "rgb(3, 47, 98)"],
    ["contrast", "rgb(255, 255, 255)", "rgb(0, 0, 0)"],
  ]) {
    await page.evaluate((name) => document.getElementById("root")!.setAttribute("data-theme", name), theme);
    await expect(code).toHaveCSS("background-color", background);
    await expect(stringToken).toHaveCSS("color", foreground);
  }
  expect(await harnessValue(page)).toBe(source);
  expect(await page.evaluate(() => window.__harness.getEdits())).toHaveLength(0);
});

test("table cell click selects the source span; typing preserves neighbours", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/tests/live/harness/live.html");
  const content = page.locator(".cm-content");
  await expect(content.locator(".marxen-live-widget table").first()).toBeVisible();

  const before = await harnessValue(page);
  const rowAt = before.indexOf("| 日本語 |");
  expect(rowAt).toBeGreaterThanOrEqual(0);
  const spanStart = before.indexOf("**太字**", rowAt);
  const spanEnd = spanStart + "**太字**".length;

  // Clicking the rendered cell selects its exact source span (escaped pipes
  // and code spans intact elsewhere); the block stays raw for editing.
  const cell = content.locator(".marxen-live-widget td").filter({ hasText: "太字" }).first();
  await cell.click();
  await page.waitForFunction(
    (expected: { anchor: number; head: number }) => {
      const sel = window.__harness.getSelection();
      return sel !== null && sel.anchor === expected.anchor && sel.head === expected.head;
    },
    { anchor: spanStart, head: spanEnd },
    { timeout: 15_000 },
  );

  await page.keyboard.type("更新セル");
  await page.waitForFunction(() => window.__harness.getEdits().length >= 4);

  const edits = await page.evaluate(() => window.__harness.getEdits());
  // Keystrokes arrive as separate transactions; the first one replaces the
  // selected cell span, the rest insert at the cursor. Net effect is one
  // cell replacement with unrelated bytes untouched.
  expect(edits[0]).toEqual([{ range: { start: spanStart, end: spanEnd }, text: "更" }]);

  const after = await harnessValue(page);
  expect(after).toBe(before.slice(0, spanStart) + "更新セル" + before.slice(spanEnd));
  expect(after).toContain("A\\|B");
  expect(after).toContain("`x|y`");
});

test("rapid edits discard stale widget results without leaks", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/tests/live/harness/live.html");
  await expect(page.locator(".cm-content .marxen-live-widget table").first()).toBeVisible();

  await page.evaluate(() => {
    window.__harness.setValue("# A\n\ntext A");
    window.__harness.setValue("# B\n\ntext B");
    window.__harness.setValue("# C\n\ntext C");
  });
  const content = page.locator(".cm-content");
  await expect(content.locator(".marxen-live-widget").getByText("text C")).toBeVisible();
  expect(await content.getByText("text A").count()).toBe(0);
  expect(await content.getByText("text B").count()).toBe(0);
  // No rich instances leak from discarded passes.
  expect(await content.locator("canvas").count()).toBe(0);
  expect(await content.locator(".leaflet-container").count()).toBe(0);
  expect(await harnessValue(page)).toBe("# C\n\ntext C");
});

test("malformed blocks stay contained with raw source and errors", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/tests/live/harness/live.html");
  const content = page.locator(".cm-content");
  await expect(content.locator(".marxen-live-widget table").first()).toBeVisible();

  // Cache keys include locale and are an internal implementation detail.
  // Mermaid's own parser rejects the diagram on hydrate; the source stays readable.
  const mermaid = content.locator('.marxen-live-widget [data-marxen-kind="mermaid"]');
  await expect(mermaid.getByRole("alert")).toContainText("Mermaid を描画できません。");
  await expect(mermaid.locator("pre code")).toHaveText("flowchart LR\n    A --> [");
  await expect(mermaid.locator(".marxen-mermaid-output svg")).toHaveCount(0);
  // The malformed block never breaks its neighbours.
  await expect(content.locator(".marxen-live-widget table")).toBeVisible();
  await expect(content.locator(".marxen-live-widget").getByText("末尾の段落。")).toBeVisible();
  const before = await harnessValue(page);
  await page.evaluate(() => window.__harness.setLanguage("en-US"));
  await expect(mermaid.getByRole("alert")).toContainText("Unable to render Mermaid.");
  await expect(mermaid.locator("pre code")).toHaveText("flowchart LR\n    A --> [");
  await expect(content.locator(".marxen-live-widget table")).toBeVisible();
  await expect(content.locator(".marxen-live-widget").getByText("末尾の段落。")).toBeVisible();
  expect(await harnessValue(page)).toBe(before);
});

test("insertion before identical tasks keeps toggle offsets exact", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/tests/live/harness/live.html");
  const content = page.locator(".cm-content");
  await expect(content.locator(".marxen-live-widget table").first()).toBeVisible();

  const line = "- [ ] 同じ";
  await page.evaluate(() => window.__harness.setValue("- [ ] 同じ\n\n間\n\n- [ ] 同じ\n"));
  await parkCursorAtEnd(page);
  const boxes = content.locator('.marxen-live-widget li.task-list-item input[type="checkbox"]');
  await expect(boxes).toHaveCount(2);

  // Insert a block before both identical tasks: widgets keep their text but
  // move, so reused DOM must rebind to the new offsets (never the neighbor).
  await page.evaluate(() => window.__harness.setValue("# 新規\n\n- [ ] 同じ\n\n間\n\n- [ ] 同じ\n"));
  await parkCursorAtEnd(page);
  await expect(boxes).toHaveCount(2);
  const value = await harnessValue(page);
  const first = value.indexOf(line);
  const second = value.indexOf(line, first + line.length);
  expect(first).toBeGreaterThanOrEqual(0);
  expect(second).toBeGreaterThan(first);

  await boxes.nth(1).click();
  await page.waitForFunction(() => window.__harness.getEdits().length > 0);

  const edits = await page.evaluate(() => window.__harness.getEdits());
  expect(edits[edits.length - 1]).toEqual([{ range: { start: second, end: second + line.length }, text: "- [x] 同じ" }]);

  const after = await harnessValue(page);
  expect(after.slice(0, second)).toContain("- [ ] 同じ");
  expect(after.slice(second, second + line.length)).toBe("- [x] 同じ");
});

test("repeated identical tables activate the clicked copy only", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/tests/live/harness/live.html");
  const content = page.locator(".cm-content");
  await expect(content.locator(".marxen-live-widget table").first()).toBeVisible();

  const table = "| a | b |\n| --- | --- |\n| 1 | 2 |\n";
  await page.evaluate((text: string) => window.__harness.setValue(text), `${table}\n${table}`);
  await parkCursorAtEnd(page);
  const tables = content.locator(".marxen-live-widget table");
  await expect(tables).toHaveCount(2);

  await tables.nth(1).locator("td").first().click();
  const value = await harnessValue(page);
  const firstRow = value.indexOf("| 1 | 2 |");
  const secondRow = value.indexOf("| 1 | 2 |", firstRow + 1);
  // First body cell "1": trimmed content span inside "| 1 | 2 |".
  const expected = { anchor: secondRow + 2, head: secondRow + 3 };
  await page.waitForFunction(
    (want: { anchor: number; head: number }) => {
      const sel = window.__harness.getSelection();
      return sel !== null && sel.anchor === want.anchor && sel.head === want.head;
    },
    expected,
    { timeout: 15_000 },
  );
});

test("moved special blocks dispose and never duplicate hydration", async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto("/tests/live/harness/live.html");
  const content = page.locator(".cm-content");
  await expect(content.locator(".marxen-live-widget table").first()).toBeVisible();

  const geo = '{"type":"FeatureCollection","features":[{"type":"Feature","properties":{},"geometry":{"type":"Point","coordinates":[139.7,35.6]}}]}';
  const doc = `# 図あり\n\n\`\`\`mermaid\nflowchart LR\n    A --> B\n\`\`\`\n\n\`\`\`geojson\n${geo}\n\`\`\`\n`;
  await page.evaluate((text: string) => window.__harness.setValue(text), doc);
  await expect(content.locator('.marxen-live-widget [data-marxen-kind="mermaid"] svg')).toBeVisible({ timeout: 60_000 });
  await expect(content.locator('.marxen-live-widget [data-marxen-kind="geojson"] .marxen-map svg')).toBeVisible({ timeout: 60_000 });

  // Move both blocks down: still exactly one hydrated view each, no orphans.
  await page.evaluate((text: string) => window.__harness.setValue(`# 先頭\n\n${text}`), doc);
  await expect(content.locator('.marxen-live-widget [data-marxen-kind="mermaid"] svg')).toBeVisible({ timeout: 60_000 });
  expect(await content.locator('.marxen-live-widget [data-marxen-kind="mermaid"] svg').count()).toBe(1);
  expect(await content.locator(".marxen-live-widget .leaflet-container").count()).toBe(1);

  // Remove both blocks: views are disposed, nothing leaks into the editor.
  await page.evaluate(() => window.__harness.setValue("# 空\n"));
  await expect(content.locator('.marxen-live-widget [data-marxen-kind="mermaid"]')).toHaveCount(0);
  expect(await content.locator(".marxen-live-widget .leaflet-container").count()).toBe(0);
  expect(await content.locator(".cm-content canvas").count()).toBe(0);
});

test("relative images hydrate through the resolver, late bytes are discarded", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/tests/live/harness/live.html");
  const content = page.locator(".cm-content");
  await expect(content.locator(".marxen-live-widget table").first()).toBeVisible();

  await page.evaluate(() => window.__harness.setValue("# 画像\n\n![見る](images/日本語.png)\n\n![欠](images/missing.png)\n"));
  await parkCursorAtEnd(page);
  const seen = content.locator('.marxen-live-widget img[alt="見る"]');
  await expect(seen).toHaveAttribute("src", "data:image/png;base64,aG9uZXk=", { timeout: 30_000 });
  const calls = await page.evaluate(() => window.__harness.imageCalls());
  expect(calls).toContain("images/日本語.png");
  // Unresolvable sources keep their authored path with a failed mark.
  await expect(content.locator('.marxen-live-widget img[alt="欠"]')).toHaveAttribute("data-marxen-img", "failed");

  // Switch documents mid-flight: the slow answer must never land anywhere.
  await page.evaluate(() => window.__harness.setValue("# まず\n\n![遅い](images/slow.png)\n"));
  await page.evaluate(() => window.__harness.setValue("# 空\n"));
  await page.waitForTimeout(1000);
  expect(await content.locator('img[src^="data:image"]').count()).toBe(0);
});

test("shell cursor echoes apply per sequence, never swallowed", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/tests/live/harness/live.html");
  const content = page.locator(".cm-content");
  await expect(content.locator(".marxen-live-widget table").first()).toBeVisible();

  // Two navigation echoes with no edit between them: the old rev-dedup
  // swallowed the second one whenever the revision was unchanged. Echoes are
  // echo-suppressed (no selection callback), so application is observed
  // through widget activation: the echoed block turns raw.
  await page.evaluate(() => window.__harness.echoCursor(5, 5));
  await expect(content.getByText("# ライブ見出し")).toBeVisible();
  await page.evaluate(() => window.__harness.echoCursor(20, 20));
  await expect(content.getByText("**太字**")).toBeVisible();
});

test("footnote links jump to definitions and user ids cannot clobber", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/tests/live/harness/live.html");
  const content = page.locator(".cm-content");
  await expect(content.locator(".marxen-live-widget table").first()).toBeVisible();

  // Safe prefix on user HTML: no bare id survives to shadow window members.
  await expect(content.locator('.marxen-live-widget [id="marxen-location"]')).toBeVisible();
  expect(await content.locator('.marxen-live-widget [id="location"]').count()).toBe(0);

  const value = await harnessValue(page);
  const defAt = value.indexOf("[^live]:");
  expect(defAt).toBeGreaterThanOrEqual(0);
  const ref = content.locator('.marxen-live-widget a[href^="#marxen-user-content-fn"]').first();
  await expect(ref).toBeVisible();
  await ref.click();
  await page.waitForFunction(
    (expected: number) => {
      const sel = window.__harness.getSelection();
      return sel !== null && sel.anchor === expected && sel.head === expected;
    },
    defAt,
    { timeout: 15_000 },
  );
});
