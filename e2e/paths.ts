import { tmpdir } from 'node:os';
import { join } from 'node:path';

// e2e 用のサーバーは fixtures/ を複製したこのディレクトリに向けて起動する（fixtures 自体は書き換えない）。
// 設定（playwright.config.ts）とテストの両方が読むので、ワーカーごとに読み直しても同じパスになるよう固定名にする
export const E2E_PORT = Number(process.env.E2E_PORT ?? 48799);
export const E2E_DIR = join(tmpdir(), `task-board-e2e-${E2E_PORT}`);
