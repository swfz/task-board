import { join } from 'node:path';
import { defineConfig, devices } from '@playwright/test';
import { E2E_DIR, E2E_PORT as port } from './e2e/paths.ts';

export default defineConfig({
  testDir: './e2e',
  // サーバーと Vault を 1 つ共有し、テストがノートを書き換えるので直列に流す
  workers: 1,
  fullyParallel: false,
  // testing.L3.no-retry: 失敗をリトライで隠さない
  retries: 0,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? [['list'], ['github']] : 'list',
  use: {
    // 書き込み系 API は Origin が 127.0.0.1:<port> のときだけ受け付けるので、localhost ではなく 127.0.0.1 で開く
    baseURL: `http://127.0.0.1:${port}`,
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'node e2e/prepare.ts && pnpm start',
    url: `http://127.0.0.1:${port}/`,
    reuseExistingServer: false,
    timeout: 30_000,
    env: {
      E2E_DIR,
      OBSIDIAN_VAULT: join(E2E_DIR, 'vault'),
      TASK_CONTEXT_DIR: join(E2E_DIR, 'contexts'),
      TASK_BOARD_BACKUP_DIR: join(E2E_DIR, 'backup'),
      RETRO_DIR: join(E2E_DIR, 'retrospectives'),
      CLAUDE_PROJECTS_DIR: join(E2E_DIR, 'claude-projects'),
      PORT: String(port),
    },
  },
});
