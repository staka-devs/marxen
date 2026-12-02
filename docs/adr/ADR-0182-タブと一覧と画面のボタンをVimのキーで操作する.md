# ADR-0182-タブと一覧と画面のボタンをVimのキーで操作する

- 状態: 採用
- 日付: 2026-12-02
- 関連: ADR-0139、ADR-0179、ADR-0181

## 背景

- **タブ:** キーボードで切り替える操作がなく、vimrc から割り当てられるアプリ操作にも入っていなかった。
- **一覧:** メニュー・パレット・クイックオープン・エクスプローラー・検索結果・データベースの選択肢は、矢印キーでしか動けなかった。同じ移動の処理が 10 か所に書き写されていた。
- **データベース:** シェルの Vim キー処理は capture 段階で動き、除外するのは入力欄とダイアログだけだった。そのため、データベースのボタンやセルで押した Enter・Tab・矢印・文字のキーが Vim に送られ、データベースをキーボードで操作できなかった。
- **規則の置き場所:** データベースの `sort:` / `filter:` の書式は、`domain` と `presentation` の両方で別々に読んでいた。

## 決定

- **タブ:**
  - アプリ操作 `tab-next` / `tab-prev` を加え、「移動」メニュー・コマンドパレット・`:Marxen` から呼べるようにする。
  - Neovim のノーマルモードに、既定で `gt` / `gT` を割り当てる。埋め込みの Neovim にはタブページが 1 つしかないので、本来の動作は失われない。
- **ヒント:**
  - `hints` 操作は、見えているボタン・リンク・入力欄・タブ・選択肢に、同じ長さの文字の目印を付ける。目印は Vimium と同じくホームポジションの文字から使う。
  - 目印の文字を打つと、入力欄にはフォーカスを移し、それ以外はクリックする。`Escape`、ポインター操作、どの目印にも合わない入力で閉じる。
  - キーは window の capture 段階で受け取り、Vim にもフォーカス中の部品にも渡さない。
  - 呼び出し方は 2 つ。ノーマルモードの `<Leader>f`（既定のリーダーは空白）と、エディター・入力欄・ダイアログの外での `f`。エディターの中の `f` は Vim の動作のままにする。
- **既定キーの扱い:** 新しい既定キーも、ADR-0139 と同じ扱いにする。利用者のマッピングがあれば割り当てない（`mapcheck`）。`g:marxen_default_shortcuts = 0` で全部止められる。
- **一覧:**
  - 移動のキーは `presentation/ui/list-keys.ts` の 1 か所で決める。各一覧はそこから読む。
  - 矢印・Home/End に加え、`Ctrl+N` / `Ctrl+P` をどこでも使えるようにする。入力欄の外では `j` / `k` も使えるようにする。
  - 入力欄の中では、Home/End と文字は入力に使う。
- **データベース:**
  - 動いているデータベースは `data-own-keys` を持ち、シェルの Vim キー処理はその中のキーを扱わない。
  - 入力欄の外で `Escape` を押すと、エディターにフォーカスを戻す。
- **規則の置き場所:**
  - `sort:` / `filter:` の読み取り（`parseSort` / `parseFilter`）、列の名前を変えたときの設定の書き換え（`renamedColumnOptions`）、ノートの表示名（`noteTitle`）は `domain/database-view.ts` に置く。
  - 画面側は、これらを呼ぶだけにする。

## 確認方法

- `npx vitest run src/presentation/ui src/domain/database-view.test.ts src/presentation/shell/WorkspaceShell.registry.test.tsx`
- `cargo test --manifest-path src-tauri/Cargo.toml --features dev-tools --test vim_input default_tab_and_hint`
- 実アプリ（各 OS の WebView、日本語入力中のキー）での、ヒント・`gt`・データベースのキー操作は未確認。
