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

/** 過去のノートへの遡り付与（--backfill）の確認用フィクスチャ（fixtures/backfill/）の複製。コンテキストは空 */
export const makeBackfillFixture = async (): Promise<{
  dir: string;
  vault: string;
  contexts: string;
  backup: string;
}> => {
  const dir = await tempDir();
  const src = fileURLToPath(new URL('../fixtures/backfill/', import.meta.url));
  await cp(join(src, 'vault'), join(dir, 'vault'), { recursive: true });
  return { dir, vault: join(dir, 'vault'), contexts: join(dir, 'contexts'), backup: join(dir, 'backup') };
};

/** CRLF のノートの確認用フィクスチャ（fixtures/crlf/）の複製。LF と CRLF のノートが交互・連続して並ぶ。コンテキストは空 */
export const makeCrlfFixture = async (): Promise<{ dir: string; vault: string; contexts: string; backup: string }> => {
  const dir = await tempDir();
  const src = fileURLToPath(new URL('../fixtures/crlf/', import.meta.url));
  await cp(join(src, 'vault'), join(dir, 'vault'), { recursive: true });
  return { dir, vault: join(dir, 'vault'), contexts: join(dir, 'contexts'), backup: join(dir, 'backup') };
};

/** 改行の数え方（`\r\n` の数・`\r` を伴わない `\n` の数・`\r\r` の有無） */
export const eolCounts = (text: string): { crlf: number; lf: number; doubleCr: boolean } => {
  const crlf = (text.match(/\r\n/g) ?? []).length;
  return { crlf, lf: (text.match(/\n/g) ?? []).length - crlf, doubleCr: text.includes('\r\r') };
};

/** 振り返り材料の取り込み（import-retro）の確認用フィクスチャ（fixtures/retro/）の複製。振り返り材料のディレクトリも含む */
export const makeRetroFixture = async (): Promise<{
  dir: string;
  vault: string;
  contexts: string;
  backup: string;
  retro: string;
}> => {
  const dir = await tempDir();
  const src = fileURLToPath(new URL('../fixtures/retro/', import.meta.url));
  for (const d of ['vault', 'contexts', 'retrospectives']) await cp(join(src, d), join(dir, d), { recursive: true });
  return {
    dir,
    vault: join(dir, 'vault'),
    contexts: join(dir, 'contexts'),
    backup: join(dir, 'backup'),
    retro: join(dir, 'retrospectives'),
  };
};
