import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assignIds, isOpenTask } from './assign-ids.ts';
import { ContextStore } from './context.ts';
import { taskIdGenerator } from './taskid.ts';
import { newTaskLine, stripTaskId, taskIdOf, todoBlocks } from './todo.ts';
import { ConflictError, planTaskIds, Vault } from './vault.ts';
import { listDir, makeIdFixture, readText, removeDir, writeText } from './testutil.ts';

const setup = async () => {
  const f = await makeIdFixture();
  return {
    ...f,
    v: new Vault(f.vault, f.backup),
    store: new ContextStore(f.contexts),
    path: `${f.vault}/daily_note/2026-11-29.md`,
  };
};

const refs = (text: string) =>
  todoBlocks(text.split('\n')).map((b) => ({ line: b.line, original: b.raw, children: b.children }));

test('applyTaskIds（ID を振る）: ID の無いタスク行だけに付け、ほかの行・ID 以外の部分・末尾改行は変えない', async () => {
  const { dir, v, store, path, backup } = await setup();
  try {
    const before = await readText(path);
    const blocks = refs(before);
    const plan = planTaskIds(blocks, () => true, await taskIdGenerator({ vault: v, store }));
    assert.equal(plan.length, 3);
    await v.applyTaskIds('2026-11-29', blocks, plan);
    const after = await readText(path);
    assert.equal(after.endsWith('\n'), true);
    const a = after.split('\n');
    const b = before.split('\n');
    assert.equal(a.length, b.length);
    for (let i = 0; i < a.length; i++) {
      const p = plan.find((x) => x.line === i);
      if (p) {
        assert.equal(taskIdOf(a[i]), p.id);
        assert.equal(stripTaskId(a[i]), b[i]);
      } else {
        assert.equal(a[i], b[i]);
      }
    }
    // 全タスクに ID が付き、既存の ID と重複しない
    const ids = todoBlocks(a).map((x) => taskIdOf(x.raw));
    assert.equal(
      ids.every((x) => x),
      true,
    );
    assert.equal(new Set(plan.map((p) => p.id)).size, 3);
    assert.equal(
      plan.some((p) => ['k7m2qx', 'b8n3wy', 'dupq23'].includes(p.id)),
      false,
    );
    // blockid つきの行は blockid の手前に入る
    assert.match(
      a.find((l) => l.includes('期限つきのIDの無いタスク'))!,
      /\[due:: 2026-12-05\] \[id:: [a-z2-9]{6}\] \^blk02$/,
    );
    assert.equal((await listDir(backup)).length, 1);
    assert.equal(await readText(`${backup}/${(await listDir(backup))[0]}`), before);
  } finally {
    await removeDir(dir);
  }
});

test('applyTaskIds: 1 ブロックでも外部で変わっていたら ConflictError（409）で書かない', async () => {
  const { dir, v, path, backup } = await setup();
  try {
    const before = await readText(path);
    const blocks = refs(before);
    const plan = planTaskIds(
      blocks,
      () => true,
      () => 'zzzzzz',
    );
    await writeText(path, before.replace('IDの無いタスク #home', 'IDの無いタスク #home 追記'));
    await assert.rejects(v.applyTaskIds('2026-11-29', blocks, plan), ConflictError);
    assert.equal((await readText(path)).includes('zzzzzz'), false);
    assert.deepEqual(await listDir(backup).catch(() => []), []);
  } finally {
    await removeDir(dir);
  }
});

test('assignIds（pnpm assign-ids）: dry-run は書かない。対象は ID の無いトップレベルの未完了行（- [ ] ）だけ', async () => {
  const { dir, v, store, path } = await setup();
  try {
    const before = await readText(path);
    const dry = await assignIds(v, store, '2026-11-29', true);
    assert.equal(await readText(path), before);
    const lines = before.split('\n');
    // [x] の完了行と ID のある行は対象外
    assert.deepEqual(
      dry.map((p) => lines[p.line].slice(0, 12)),
      ['- [ ] IDの無いタ', '- [ ] 期限つきのI'],
    );
    assert.equal(isOpenTask('- [/] 進行中'), false);
    const done = await assignIds(v, store, '2026-11-29', false);
    assert.equal(done.length, 2);
    const after = (await readText(path)).split('\n');
    for (const p of done) assert.equal(taskIdOf(after[p.line]), p.id);
    // 2 回目は対象なし
    assert.deepEqual(await assignIds(v, store, '2026-11-29', false), []);
  } finally {
    await removeDir(dir);
  }
});

test('追加: 採番した ID を付けて carry-todos と同じ位置に入れる', async () => {
  const { dir, v, store, path } = await setup();
  try {
    const gen = await taskIdGenerator({ vault: v, store });
    const at = await v.insertTask('2026-11-29', newTaskLine('新しいタスク', '2026-12-10', gen()));
    const line = (await readText(path)).split('\n')[at];
    assert.match(line, /^- \[ \] 新しいタスク \[due:: 2026-12-10\] \[id:: [abcdefghjkmnpqrstuvwxyz23456789]{6}\]$/);
    // 次の採番は今足した ID も避ける
    const taken = taskIdOf(line)!;
    const gen2 = await taskIdGenerator({ vault: v, store });
    assert.equal(Array.from({ length: 200 }, gen2).includes(taken), false);
  } finally {
    await removeDir(dir);
  }
});
