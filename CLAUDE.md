# CLAUDE.md

Obsidian のデイリーノートの `## Todo` を Web 画面で見て操作し、タスクごとのコンテキストを Vault の外に持つローカル Web アプリ。機能の仕様は README.md にある(700 行超)。ここにはエージェントが作業に使う要点だけを書く。

## コマンド

| 用途                         | コマンド                                                                                                                                                                                                             |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 依存のインストール           | `pnpm install --frozen-lockfile`                                                                                                                                                                                     |
| 単体テスト                   | `pnpm test`(`node --test "src/**/*.test.ts"`。`src/server.test.ts` はサーバーを別プロセスで起動して HTTP の層を確かめる)                                                                                             |
| カバレッジ                   | `pnpm test:coverage`(`pnpm test` に `--experimental-test-coverage` を付けたもの。lines 90% / branches 85% / functions 90% を下回ると失敗する。CI はこちら。`src/server.ts` は別プロセスで起動するため計測に入らない) |
| 型チェック                   | `pnpm typecheck`(`tsc --noEmit`)                                                                                                                                                                                     |
| 起動                         | `pnpm start`(http://127.0.0.1:48731/。`OBSIDIAN_VAULT` が必要。下の「ダミーの Vault で起動する」)                                                                                                                    |
| 既存タスクへの ID の一括付与 | `pnpm assign-ids -- --date YYYY-MM-DD [--backfill] --dry-run`                                                                                                                                                        |
| 振り返り材料の取り込み       | `pnpm import-retro -- --dry-run [--from YYYY-MM-DD] [--show-unmatched]`                                                                                                                                              |
| 整形                         | `pnpm format`(prettier。確認だけなら `pnpm format:check`。`fixtures/` と `pnpm-lock.yaml` は `.prettierignore` で除外)                                                                                               |
| lint                         | `pnpm lint`(Biome)                                                                                                                                                                                                   |

- `assign-ids` / `import-retro` は Vault のノートやコンテキストを書き換える(副作用がある)。エージェントが試すときは必ず `--dry-run` を付け、`OBSIDIAN_VAULT` などは `fixtures/` を複製した一時ディレクトリに向ける
- CI(`.github/workflows/ci.yml`)は `pnpm install --frozen-lockfile` → `pnpm lint` → `pnpm typecheck` → `pnpm test:coverage`
- コミット時は lefthook(`lefthook.yml`)がステージしたファイルへの `prettier --check` と、`pnpm lint` / `pnpm typecheck` を実行する。clone 後に一度 `GIT_CONFIG_GLOBAL=/dev/null pnpm exec lefthook install` で `.git/hooks/` に入れる
  - グローバルの `core.hooksPath` を使っている環境では素の `lefthook install` が失敗するため、インストール時だけグローバル設定を隠す。同じ理由で `prepare` / `postinstall` での自動インストールはしない(`pnpm-workspace.yaml` の `allowBuilds` で lefthook の postinstall を止めている)

## 前提

- Node.js はリポジトリ直下の `.node-version` のバージョン(`package.json` の `engines` は `>=26`)。TypeScript は Node 標準の型ストリップで直接実行するのでビルドは無い
- pnpm は `package.json` の `packageManager` のバージョン
- 環境変数: `OBSIDIAN_VAULT`(Vault のルート)は必須で、未設定なら起動しない。任意のもの(`TASK_CONTEXT_DIR` / `TASK_BOARD_BACKUP_DIR` / `RETRO_DIR` / `PORT` / `POLL_INTERVAL_MS` / `CLAUDE_PROJECTS_DIR`)と既定値は README.md の「環境変数」の表を参照
- `pnpm start` / `assign-ids` / `import-retro` はリポジトリ直下の `.env` があれば読む(`.env.example` を複製する。`.env` は git に入れない)。シェルの環境変数が優先される

### ダミーの Vault で起動する

実際の Vault を触らないよう、`fixtures/` を書き込める場所へ複製して環境変数で向ける(README.md の「起動」と同じ手順)。

```sh
mkdir -p /tmp/tb && cp -r fixtures/vault /tmp/tb/vault && cp -r fixtures/contexts /tmp/tb/contexts
OBSIDIAN_VAULT=/tmp/tb/vault TASK_CONTEXT_DIR=/tmp/tb/contexts TASK_BOARD_BACKUP_DIR=/tmp/tb/backup pnpm start
```

行の ID を試すときは `fixtures/id/vault` と `fixtures/id/contexts` を使う。

## 構成

- 主要ファイルの役割は README.md の「ファイル構成」の表を参照
- `src/` はサーバー側(TypeScript)。`node:http` のサーバーは `src/server.ts`
- `public/*.js` はビルドせずにそのままブラウザへ配るので、素の JavaScript で書く。型は隣の `.d.ts`(例: `public/due.js` と `public/due.d.ts`)に書き、単体テストは `src/*.test.ts` から読む
- API の定義は `openapi.json`(`GET /api/openapi.json` で返す)。API を変えたらここも直す

## ログ・エラーの確認

- ログはサーバーの `console.log` / `console.error` だけで、`pnpm start` の標準出力・標準エラーに `[task-board]` 接頭辞で出る(ファイルには書かない)
  - 起動時: `[task-board] vault=…`、`[task-board] context=… backup=…`、`[task-board] http://127.0.0.1:<port>/`
  - API が 500(`内部エラー`)を返したときは `console.error('[task-board]', e)` で例外が出る(`src/server.ts` の `toReply`)。400 / 404 / 409 / 422 はログに出さず応答の `error` に理由が入る
  - ファイル変化のポーリングの失敗は `[task-board] poll`
- フロントのエラーはブラウザの console に出る
