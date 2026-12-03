# ADR-0188-vimrcのMarxenマッピングをエディターの外でも使う

- 状態: 採用
- 日付: 2026-12-03

## 背景

画面のボタンや入力欄を文字で選ぶヒント（Vimium のような操作）は、次の 2 つの方法で起動していた。

- エディターの中: Neovim の既定マッピング `<Leader>f`
- エディターの外: GUI に固定で書いた `f`

この作りには、次の問題があった。

- データベースは、キーのイベントを外へ伝えない。そのため、データベースのボタンやセルにフォーカスがあると、どちらの方法でも起動できなかった。
- エディターの外の `f` は vimrc で変えられず、エディターの中のキーと揃わなかった。

## 決定

- Neovim から、`:Marxen <操作名>` を実行するノーマルモードのマッピングを集める。
  - 集め方: `nvim_get_keymap('n')` のうち、右辺が `<Cmd>Marxen x<CR>` または `:Marxen x<CR>` のもの。
  - 集めたものは、`NvimConfig.appKeys`（キー表記 → 操作名）として GUI に渡す。
  - キー表記は `keytrans` の形とする（例: `<Space>f`）。`<Leader>` は展開済みである。
- GUI は、エディターの本文以外にフォーカスがあるとき、この割り当てでキーを解釈する。対象には、エクスプローラーやデータベースのボタンなどを含む。
  - キーは capture phase で読む。そのため、イベントを止めるウィジェットの中でも働く。
  - 次のところでは、割り当てでキーを解釈しない。
    - エディターの本文: Neovim がそのまま扱う。
    - 文字の入力欄・選択欄・ダイアログ
  - 途中までのキー列は、1 秒（Neovim の `timeoutlen` の既定）で捨てる。
  - フォーカスしたボタンで、Space から始めたキー列がどの割り当てにもならなかったときは、そのボタンを押す。
- ヒントの既定は、これまでどおり Neovim 側の `<Leader>f` とする。エディターの外の固定の `f` は廃止する。
  - vimrc で別のキーを `:Marxen hints` に割り当てると、エディターの外でもそのキーになる。
  - `g:marxen_default_shortcuts = 0` で既定を止めると、エディターの外でも止まる。
- Neovim が無いとき（ブラウザ表示）は、Neovim の既定と同じ割り当て（`<Space>f`・`gt`・`gT`）を使う。

## 確認方法

- `cargo test --features dev-tools --test vim_input default_tab_and_hint_keys_fire_marxen_commands`
- `npx vitest run src/domain/app-keys.test.ts src/presentation/shell/hooks/useAppKeys.test.tsx`
- 実アプリ（各 OS の WebView）で、データベースから `Space f` を押したときの動きは未確認。

## 限界

- Ctrl / Cmd を含む割り当ては、エディターの外では、既存の固定のショートカットだけが働く。
- 文字の入力欄の中では起動しない。`Escape` で入力欄を抜けてから押す。
- バッファローカルのマッピングは集めない。
