// e2e のサーバー起動前に fixtures/vault と fixtures/contexts を E2E_DIR へ複製する（前回の実行の書き込みは消してから複製する）
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = process.env.E2E_DIR;
if (!dir) throw new Error('E2E_DIR が未設定');
const root = fileURLToPath(new URL('../', import.meta.url));

rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
cpSync(join(root, 'fixtures/vault'), join(dir, 'vault'), { recursive: true });
cpSync(join(root, 'fixtures/contexts'), join(dir, 'contexts'), { recursive: true });
