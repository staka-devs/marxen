# ADR-0189-マッピングの途中のキーはNeovimが待つあいだ画面に残す

- 状態: 採用
- 日付: 2026-12-04

## 背景

挿入モードで、キーがマッピングの先頭に当たると、そのキーは Neovim に渡る。たとえば `mapleader` が Space で、`inoremap <Leader>a ...` があると、Space がこれに当たる。

Neovim は、続きのキーか `timeoutlen` を待つあいだ、キーを本文に入れずに持っておく。そのため、次のことが起きていた。

- 返ってくるスナップショットには、まだ Space が無い。
- この古い本文が、エディターに表示された Space を上書きした。
- Neovim のカーソルで、キャレットが 1 文字戻った。

結果として、打った Space が一瞬見えてすぐ消えた。ライブプレビューでもソース表示でも同じだった。

Vim 自身は、マッピングの続きを待つあいだ、打ったキーを画面に表示する。

## 決定

- `ModeUpdate.waiting` を加える。値は `nvim_get_mode().blocking` とし、Neovim がマッピングの続きなどのキーを待っているかを表す。
- 挿入モードの文字キーがマッピングの先頭として Neovim に渡ったときは、その直後に `waiting` を読む。
- `waiting` のあいだ、GUI は次のように扱う。
  - Neovim のスナップショットを後回しにし、エディターに打った文字を残す。
  - Neovim のカーソルでキャレットを戻さない。
- 待ちは次のどちらかで終わる。
  - 次のキー: マッピングが動くか、文字として入る。
  - `timeoutlen` 経過: Neovim が文字として入れる。
- GUI は 300 ms ごとに `waiting` を確かめる。待ちが終わったら、Neovim の本文とカーソルを表示し直す。
- アプリが覚えている「マッピングの途中」の記録は、Neovim の `waiting` に従う。
  - 次の文字キーを振り分けるとき、`waiting` が false なら、記録を捨てる（`timeoutlen` で Neovim がキーを入れ終えている）。
  - 記録があった直後の文字キーは、Neovim にそのまま渡す。`timeoutlen` で Neovim が入れた文字で版が進んでいても、外からの変更とは扱わない。
  - Neovim に渡したあとは、マッピングに当たったかどうかでなく、`waiting` を見て記録を残すかを決める。当たらなかったキーが新しいマッピングの先頭になる場合（Space の連打など）も、画面に残す。

## 確認方法

- `cargo test --features dev-tools --test vim_input insert_mapping_prefix_reports_waiting_until_timeout`（実 Neovim）
- `npx vitest run src/presentation/shell/hooks/useDocumentSession.mapping-prefix.test.tsx src/application/document/registry-client.test.ts`
- 実アプリ（各 OS の WebView）で、`<Leader>` を Space にして挿入モードのマッピングを持つ vimrc を使い、文章を打つ確認は未実施。

## 限界

- `timeoutlen` が過ぎたあとでも、次の文字キーより先に Enter を押すと、記録が残っているため、リストの継続や Markdown 改行をせずに Neovim にそのまま渡す。
- 待ちのあいだに届いた、ほかの本文の変更（AI の変更、外部での変更）は、待ちが終わるまで表示されない。
- 待ちが終わってから表示し直すまでに、最大で約 300 ms の遅れがある。
