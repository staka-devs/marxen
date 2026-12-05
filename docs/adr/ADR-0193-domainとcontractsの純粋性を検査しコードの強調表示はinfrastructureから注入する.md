# domain と contracts の純粋性を検査し、コードの強調表示は infrastructure から注入する

状態: 採用。日付: 2026-12-05。関連: [ADR-0103](ADR-0103-五層の依存方向とメソッドの文書を検査する.md)、[ADR-0183](ADR-0183-使われないexportと重複コードを検査で防ぐ.md)、[ADR-0092](ADR-0092-同梱シンタックスハイライト用のWebAssemblyをCSPで許可する.md)、#129。

## 背景と選択肢

ADR-0103 の検査は、層の間の依存の向き、内側の層からの OS・UI のパッケージや browser global の参照、文書の欠落を見ている。domain が「純粋な規則」であることそのものは検査していなかった。そのため、次の 2 つが domain に残っていた。

- 会話と発言の ID を作るために、時計を読み、モジュール全体の連番を書き換えていた。
- Shiki の強調表示エンジンを置いていた。WebAssembly と言語ごとのチャンクを読み込み、モジュール全体でキャッシュを持つ。

レビューだけに頼る方法と、検査に規則を足す方法を比べた。前者では同じ逸脱が再び入りうる。

## 決定と理由

`npm run architecture:check` に `purity` 規則を加える。対象は TypeScript と Rust の domain と contracts。

- 実行した時刻や回数で結果が変わる読み取りを禁じる。TypeScript では `Date.now()`、引数のない `new Date()`、`Math.random()`、`performance.now()`、`crypto.randomUUID()` と `crypto.getRandomValues()`。Rust では `SystemTime::now` などの時計と `rand`。値は引数で受け取る。
- モジュール全体で書き換える状態を禁じる。TypeScript ではトップレベルの `let` と `var`。Rust では `static mut` と、内部可変の型（Atomic、Mutex、OnceLock など）を持つ `static`。
- TypeScript の contracts には、関数とクラスを置かない。振る舞いは domain に置く。Rust の contracts にある schema 出力と標準 trait の実装は対象外とする。

application は、ユースケースの状態や世代を持つことがあるため、この規則の対象外とする。

違反していた 2 つの箇所は、次のように直す。

- 会話と発言の ID と作成時刻は、呼び出す側（presentation）が作って渡す。
- domain には、描画パイプラインが必要とするインターフェース `CodeHighlighter` を置く。Shiki を使う実装は `infrastructure/render/shiki-highlighter.ts` に移す。composition root がその実装を選ぶ。画面へは `CodeHighlightProvider` で、clipboard の HTML 生成へは直接渡す。強調表示を渡さないと、コードブロックは色の付かない `<pre><code>` になる。

## 制約と確認方法

検査は、構文から判断できる範囲に限る。トップレベルの `const` が持つ Map の書き換えや、別名で呼んだ時計は検出しない。これらはレビューで確かめる。`rehype-mathjax` の遅延読み込みは、木の変換を分割して読み込むだけなので、規則の対象にしない。

確認方法:

- `scripts/architecture.test.mjs` で、違反する例と違反しない例の両方を検査する。
- `src/domain/render/pipeline.test.ts` で、強調表示を渡したときの出力と、渡さないときの色なしの出力を確かめる。
- e2e のプレビューとライブ表示で、`pre.shiki` が描画されることを確かめる。
