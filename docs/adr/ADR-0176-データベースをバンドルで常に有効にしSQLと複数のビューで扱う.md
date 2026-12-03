# ADR-0176-データベースをバンドルで常に有効にしSQLと複数のビューで扱う

- 状態: 採用
- 日付: 2026-11-26
- 置換元: ADR-0166 の「データベース表示はノート単位で有効にする」部分、ADR-0174 の「`database: true` を自動で書き込む」「設定の既定をオンにする」部分
- 置換先: ADR-0191（ビューは利用者が足し、各ビューが自分の設定を持つ）

## 背景

設定のオンと、ノートの frontmatter の `database: true` の両方が必要で、既存の設定がオフのままだと database ブロックが表示されなかった。ビューも表とボードだけだった。

## 決定

- database ブロックは、`.marxen` バンドルの `index.md` で常に表示する。設定「データベース表示を有効にする」と frontmatter の `database: true` を廃止する。
  - 普通の `.md` では database ブロックをコードとして表示するだけで、何も読み書きしない。人から受け取った Markdown を開いただけで、隣に `database.db` ができたり、他のノートの frontmatter が書き換わったりしないようにするため。Rust 側（`require_bundle_note`）でも、バンドル以外のノートからの読み書きを拒否する。
  - `/` メニューとブロックハンドルの `+` も、バンドルの中でだけデータベースを出す。
  - ブロックが読み書きできるのは、これまでどおりワークスペース内の SQLite ファイルとノートのフォルダーだけ。パスの `..` はどの OS でも親フォルダーとして扱い、途中で一度でもワークスペースの外に出るパスは拒否する。
- **SQL で作る**: ブロックのキーの後に `CREATE TABLE` 文を書くと、その表がまだないときだけ作る。表の名前は `CREATE TABLE` から取る。`sqlite:` を省くと、ノートのフォルダーの `database.db` を使う。
  - 実行するのは、指定した表を作る `CREATE TABLE` 1 文だけ。`;` で区切った複数の文、他の種類の文、別の表の作成は拒否する（Rust の `create_table_statement`）。ノートは他人から受け取ることもあるため。
  - 表がすでにあれば、文を書き換えても既存の表は変えない。
- **ビュー**: 表、ボード、ギャラリー、リスト、カレンダーをタブで切り替える。最初のビューは `view:` で決める。
  - ボードは `group:`、なければ「状態」「status」などの列でまとめる。カードを別の列へドラッグすると値を変える。
  - カレンダーは `date:`、なければ最初の日付の列で、月ごとに並べる。カードを別の日へドラッグすると日付を変える。
  - `sort:`（列名と `asc` / `desc`）、`filter:`（`=`、`!=`、`~`（含む）、`>`、`<`、`>=`、`<=`）、検索欄で絞り込む。
- **型**: SQLite の宣言型（`BOOLEAN`、`DATE`、`INTEGER` など）を列の `kind` として返す。チェックボックス、日付入力、数値入力で編集する。ノートのフォルダーでは値から型を推定する。
- `/` メニューのデータベースは、`CREATE TABLE タスク (名前, 状態, 期限, 完了)` 付きの SQLite で挿入する（表・ボード・カレンダー）。バンドルの隣のノートを一覧にするもの（`folder: ..`）も残す。

## 確認方法

- `cargo test --features dev-tools --lib database`（`CREATE TABLE` の検証、表の作成、宣言型）と `cargo test --features dev-tools --test workspace database`（バンドル以外のノートの拒否、`folder: ..`）。
- `npx vitest run src/domain/database-block.test.ts src/domain/database-view.test.ts src/presentation/database`。
- `tests/live/harness/live.html`（メモリー上の代替データベース）で、行の追加、型付きセルの入力、ボード、カレンダーを目視で確認した。
- 実アプリの SQLite ファイルでの操作は未確認。
