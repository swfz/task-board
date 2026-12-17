// タグの変更（applyLineEdit + editTagsLine）の書き込み・照合・コンテキストの追従。フィクスチャの複製だけに書き込む。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Board } from './board.ts';
import { ContextStore } from './context.ts';
import { applyLineEdit } from './line-edit.ts';
import { editBodyLine, editTagsLine } from './todo.ts';
import { ConflictError, Vault } from './vault.ts';
import { listDir, makeFixture, readText, removeDir, writeText } from './testutil.ts';

const DATE = '2026-11-28';

const setup = async () => {
  const f = await makeFixture();
  const store = new ContextStore(f.contexts);
  const vault = new Vault(f.vault, f.backup);
  const board = new Board(vault, store, 'obsidian-vault', () => '2026-11-30');
  let n = 0;
  const deps = () => ({
    vault,
    store,
    tasks: board.current()?.tasks,
    nextId: async () => `tg${String(++n).padStart(4, '0')}`,
  });
  return { ...f, store, vault, board, deps, path: `${f.vault}/daily_note/${DATE}.md` };
};

const tagEdit = (add: string[], remove: string[]) => (original: string) => (newId?: string) =>
  editTagsLine(original, add, remove, newId);

test('タグ: ID の無い行に足すと ID を付け、紐付いていたコンテキストの task と taskId を追従させる', async () => {
  const { dir, board, store, deps, path, backup } = await setup();
  try {
    const s = await board.refresh();
    const row = s.tasks[0];
    assert.equal(row.taskId, null);
    assert.equal(row.contextId, 'aaaaaaaaaaa1');
    const t = { date: DATE, line: row.line, original: row.raw };
    const next = await applyLineEdit(deps(), t, tagEdit(['work'], [])(t.original));
    assert.equal(
      next,
      '- [ ] 資料を作る（定例） [[work/tasks/資料作成]] #work [due:: 2026-11-26] [id:: tg0001] ^e41560',
    );
    assert.ok((await readText(path)).includes(next));
    const c = await store.get('aaaaaaaaaaa1');
    assert.equal(c?.task, '資料を作る（定例） [[work/tasks/資料作成]] #work');
    assert.equal(c?.taskId, 'tg0001');
    // 再構築しても紐付いたまま。未紐付けは増えない
    const after = await board.refresh();
    assert.equal(after.tasks[0].contextId, 'aaaaaaaaaaa1');
    assert.deepEqual(after.tasks[0].tags, ['work']);
    assert.deepEqual(
      after.orphans.map((o) => o.id),
      s.orphans.map((o) => o.id),
    );
    // 書き換えの前にバックアップを取る
    assert.equal((await listDir(backup)).length, 1);

    // 続けて外す（ID はあるので ID の一致で紐付いたまま、task は今のキーへ）
    const t2 = { date: DATE, line: after.tasks[0].line, original: after.tasks[0].raw };
    await applyLineEdit(deps(), t2, tagEdit([], ['work'])(t2.original));
    assert.equal((await store.get('aaaaaaaaaaa1'))?.task, '資料を作る（定例） [[work/tasks/資料作成]]');
    const again = await board.refresh();
    assert.equal(again.tasks[0].contextId, 'aaaaaaaaaaa1');
    assert.deepEqual(again.tasks[0].tags, []);
  } finally {
    await removeDir(dir);
  }
});

test('タグ: ID のある行は ID を保ち、照合は ID で保たれる', async () => {
  const { dir, board, store, deps, path } = await setup();
  try {
    // 週次レビューの行に ID を付け、コンテキストを ID で紐付けておく
    const text = await readText(path);
    await writeText(path, text.replace('#review [due:: 2026-12-03]', '#review [due:: 2026-12-03] [id:: rv0001]'));
    const ctx = await store.create('週次レビューの準備 [[work/tasks/週次レビュー|レビュー]] #review', '', [], 'rv0001');
    const s = await board.refresh();
    const row = s.tasks.find((x) => x.taskId === 'rv0001')!;
    assert.equal(row.contextId, ctx.id);
    const t = { date: DATE, line: row.line, original: row.raw };
    const next = await applyLineEdit(deps(), t, tagEdit(['urgent'], ['review'])(t.original));
    assert.equal(
      next,
      '- [ ] 週次レビューの準備 [[work/tasks/週次レビュー|レビュー]] #urgent [due:: 2026-12-03] [id:: rv0001]',
    );
    const after = await board.refresh();
    const moved = after.tasks.find((x) => x.taskId === 'rv0001')!;
    assert.equal(moved.contextId, ctx.id);
    assert.equal((await store.get(ctx.id))?.task, '週次レビューの準備 [[work/tasks/週次レビュー|レビュー]] #urgent');
  } finally {
    await removeDir(dir);
  }
});

test('タグ: 行が変わっていれば 409（ConflictError）で、ノートもコンテキストも書かない', async () => {
  const { dir, board, store, deps, path, backup } = await setup();
  try {
    const s = await board.refresh();
    const row = s.tasks[0];
    const before = await readText(path);
    const ctxBefore = await store.get('aaaaaaaaaaa1');
    const stale = { date: DATE, line: row.line, original: `${row.raw} 古い` };
    await assert.rejects(applyLineEdit(deps(), stale, tagEdit(['x'], [])(stale.original)), ConflictError);
    // 行番号がずれていても 409
    const shifted = { date: DATE, line: row.line + 1, original: row.raw };
    await assert.rejects(applyLineEdit(deps(), shifted, tagEdit(['x'], [])(shifted.original)), ConflictError);
    // 変更が無い（すでにあるタグを足す）ときも、照合だけは行う
    await assert.rejects(
      applyLineEdit(deps(), stale, () => stale.original),
      ConflictError,
    );
    assert.equal(await readText(path), before);
    assert.deepEqual(await store.get('aaaaaaaaaaa1'), ctxBefore);
    assert.deepEqual(await listDir(backup).catch(() => []), []);
  } finally {
    await removeDir(dir);
  }
});

test('本文の編集も同じ経路: ID の無い行は ID を付け、コンテキストの task を追従させる', async () => {
  const { dir, board, store, deps } = await setup();
  try {
    const s = await board.refresh();
    const row = s.tasks[0];
    const t = { date: DATE, line: row.line, original: row.raw };
    const next = await applyLineEdit(deps(), t, (newId) => editBodyLine(t.original, '資料を作る（臨時）', newId));
    assert.equal(next, '- [ ] 資料を作る（臨時） [due:: 2026-11-26] [id:: tg0001] ^e41560');
    const c = await store.get('aaaaaaaaaaa1');
    assert.equal(c?.task, '資料を作る（臨時）');
    assert.equal(c?.taskId, 'tg0001');
    assert.equal((await board.refresh()).tasks[0].contextId, 'aaaaaaaaaaa1');
  } finally {
    await removeDir(dir);
  }
});

test('タグ: 変更が無ければ書き込まず、ID も付けない', async () => {
  const { dir, board, deps, path, backup } = await setup();
  try {
    const s = await board.refresh();
    const row = s.tasks.find((x) => x.tags.includes('home'))!;
    const before = await readText(path);
    const t = { date: DATE, line: row.line, original: row.raw };
    assert.equal(await applyLineEdit(deps(), t, tagEdit(['home'], ['nothing'])(t.original)), row.raw);
    assert.equal(await readText(path), before);
    assert.deepEqual(await listDir(backup).catch(() => []), []);
  } finally {
    await removeDir(dir);
  }
});
