// taskIdsInNotes の並列化と温め（warmTaskIds）の確認。100 件を超えるノートで、同時実行数の上限に届かせる

import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { extractTaskIds } from './taskid.ts';
import type { NoteFile } from './vault.ts';
import { TASK_ID_SCAN_CONCURRENCY, Vault } from './vault.ts';
import { readText, removeDir, tempDir, writeText } from './testutil.ts';

const NOTES = 150;

const dateOf = (i: number): string => {
  const d = new Date(Date.UTC(2026, 0, 1 + i));
  return d.toISOString().slice(0, 10);
};

/** 日ごとに ID の数を変え、ノートをまたいだ重複と、Todo の外の ID も混ぜる */
const noteText = (i: number): string => {
  const lines = ['## Todo', ''];
  for (let k = 0; k < i % 4; k++) lines.push(`- [ ] task ${i}-${k} [id:: n${i}k${k}]`);
  if (i % 10 === 0) lines.push('- [ ] shared [id:: dupid]');
  lines.push('', '## Memo', '', i % 7 === 0 ? `memo [id:: memo${i}]` : 'memo');
  return `${lines.join('\n')}\n`;
};

const makeVault = async (): Promise<{ dir: string; root: string }> => {
  const dir = await tempDir();
  const root = join(dir, 'vault');
  await mkdir(join(root, 'daily_note'), { recursive: true });
  for (let i = 0; i < NOTES; i++) await writeText(join(root, 'daily_note', `${dateOf(i)}.md`), noteText(i));
  return { dir, root };
};

/** 順番に 1 件ずつ読んで集めた ID（並列版と比べる基準） */
const sequentialIds = async (root: string, dates: string[]): Promise<Set<string>> => {
  const out = new Set<string>();
  for (const d of dates)
    for (const id of extractTaskIds(await readText(join(root, 'daily_note', `${d}.md`)))) out.add(id);
  return out;
};

/** readNote の呼び出し回数と、同時に動いていた数の最大を数える */
class CountingVault extends Vault {
  calls = 0;
  active = 0;
  peak = 0;
  failNext = false;
  /** 読み終えた日付 */
  done = new Set<string>();
  /** この日付の 1 回目の readNote を、Promise が解決するまで止める（読む順序を固定するため） */
  gates = new Map<string, Promise<void>>();

  override async readNote(date: string): Promise<NoteFile> {
    this.calls++;
    this.active++;
    this.peak = Math.max(this.peak, this.active);
    try {
      const gate = this.gates.get(date);
      if (gate) {
        this.gates.delete(date);
        await gate;
      }
      await new Promise((r) => setTimeout(r, 1));
      if (this.failNext) throw new Error('read failed');
      const note = await super.readNote(date);
      this.done.add(date);
      return note;
    } finally {
      this.active--;
    }
  }
}

test('taskIdsInNotes: 並列に読んでも、順番に読んだときと同じ ID の集合になり、同時に読む数は上限以下', async () => {
  const { dir, root } = await makeVault();
  try {
    const vault = new CountingVault(root, join(dir, 'backup'));
    const dates = await vault.listDates();
    assert.equal(dates.length, NOTES);
    const expected = await sequentialIds(root, dates);
    const ids = await vault.taskIdsInNotes();
    assert.deepEqual([...ids].sort(), [...expected].sort());
    assert.ok(ids.has('dupid') && ids.has('memo7') && ids.has('n149k0'));
    assert.equal(vault.calls, NOTES);
    assert.equal(vault.peak, TASK_ID_SCAN_CONCURRENCY);
    // 2 回目（キャッシュあり）も同じ
    assert.deepEqual([...(await vault.taskIdsInNotes())].sort(), [...expected].sort());
  } finally {
    await removeDir(dir);
  }
});

test('taskIdsInNotes: ノートを書き換えた後の呼び出しでは、新しい ID が入り、消えた ID は出ない', async () => {
  const { dir, root } = await makeVault();
  try {
    const vault = new Vault(root, join(dir, 'backup'));
    const first = await vault.taskIdsInNotes();
    assert.ok(first.has('n3k0'));
    await writeText(join(root, 'daily_note', `${dateOf(3)}.md`), '## Todo\n\n- [ ] new [id:: added1] [id:: added2]\n');
    const second = await vault.taskIdsInNotes();
    assert.ok(second.has('added1') && second.has('added2'));
    assert.ok(!second.has('n3k0'));
    assert.deepEqual([...second].sort(), [...(await sequentialIds(root, await vault.listDates()))].sort());
  } finally {
    await removeDir(dir);
  }
});

test('taskIdsInNotes: 同時に呼んでも結果は同じ', async () => {
  const { dir, root } = await makeVault();
  try {
    const vault = new Vault(root, join(dir, 'backup'));
    const [a, b] = await Promise.all([vault.taskIdsInNotes(), vault.taskIdsInNotes()]);
    assert.deepEqual([...a].sort(), [...b].sort());
    assert.equal(a.size, (await sequentialIds(root, await vault.listDates())).size);
  } finally {
    await removeDir(dir);
  }
});

test('warmTaskIds: 実行中は同じ Promise を返す。温め中の taskIdsInNotes は完了を待ってから自分でも走査し、温めが読んだ後の書き込みを拾う', async () => {
  const { dir, root } = await makeVault();
  try {
    const vault = new CountingVault(root, join(dir, 'backup'));
    // 温めを最後のノートで止め、先頭のノートは読み終えた状態にする
    let open!: () => void;
    vault.gates.set(dateOf(NOTES - 1), new Promise<void>((r) => (open = r)));
    const warm = vault.warmTaskIds();
    assert.equal(vault.warmTaskIds(), warm);
    while (!vault.done.has(dateOf(0))) await new Promise((r) => setTimeout(r, 1));
    // 温めがすでに読んだノートへの書き込み（温めの結果をそのまま使うと見落とす）
    await writeText(join(root, 'daily_note', `${dateOf(0)}.md`), '## Todo\n\n- [ ] late [id:: late01]\n');
    const pending = vault.taskIdsInNotes();
    open();
    const ids = await pending;
    assert.ok(ids.has('late01'));
    await warm;
    // 温め 1 回 + 自分の走査 1 回（二重の温めは無い）
    assert.equal(vault.calls, NOTES * 2);
    assert.equal(vault.peak <= TASK_ID_SCAN_CONCURRENCY, true);
  } finally {
    await removeDir(dir);
  }
});

test('warmTaskIds: 失敗しても次の温め・taskIdsInNotes は成功する', async () => {
  const { dir, root } = await makeVault();
  try {
    const vault = new CountingVault(root, join(dir, 'backup'));
    vault.failNext = true;
    const warm = vault.warmTaskIds();
    await assert.rejects(warm, /read failed/);
    vault.failNext = false;
    await vault.warmTaskIds();
    assert.equal((await vault.taskIdsInNotes()).size, (await sequentialIds(root, await vault.listDates())).size);
  } finally {
    await removeDir(dir);
  }
});
