// テスト用の小さなヘルパー。テストはフィクスチャの複製（一時ディレクトリ）に対してだけ書き込む。

import { cp, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const readText = (p: string | URL): Promise<string> => readFile(p, 'utf8');
export const writeText = (p: string, s: string): Promise<void> => writeFile(p, s);
export const removeDir = (p: string): Promise<void> => rm(p, { recursive: true, force: true });
export const listDir = (p: string): Promise<string[]> => readdir(p);
export const statPath = stat;
export const tempDir = (): Promise<string> => mkdtemp(join(tmpdir(), 'task-board-test-'));

export const makeFixture = async (): Promise<{ dir: string; vault: string; contexts: string; backup: string }> => {
  const dir = await tempDir();
  const src = fileURLToPath(new URL('../fixtures/', import.meta.url));
  await cp(join(src, 'vault'), join(dir, 'vault'), { recursive: true });
  await cp(join(src, 'contexts'), join(dir, 'contexts'), { recursive: true });
  return { dir, vault: join(dir, 'vault'), contexts: join(dir, 'contexts'), backup: join(dir, 'backup') };
};

/** ID（`[id:: ]`）の確認用フィクスチャ（fixtures/id/）の複製 */
export const makeIdFixture = async (): Promise<{ dir: string; vault: string; contexts: string; backup: string }> => {
  const dir = await tempDir();
  const src = fileURLToPath(new URL('../fixtures/id/', import.meta.url));
  await cp(join(src, 'vault'), join(dir, 'vault'), { recursive: true });
  await cp(join(src, 'contexts'), join(dir, 'contexts'), { recursive: true });
  return { dir, vault: join(dir, 'vault'), contexts: join(dir, 'contexts'), backup: join(dir, 'backup') };
};
