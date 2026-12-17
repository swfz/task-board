import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TaskContext } from './context.ts';
import { contextToFollow, reconcile, similarity, topCandidates } from './match.ts';

const ctx = (id: string, task: string, status: TaskContext['status'] = 'active'): TaskContext => ({
  id,
  task,
  status,
  created: id,
  updated: id,
  body: '',
  log: [],
});

test('reconcile: 本文一致で紐付け、重複キーは先頭のタスクに付ける', () => {
  const tasks = [
    { key: 'a', checked: false },
    { key: 'b', checked: true },
    { key: 'a', checked: false },
  ];
  const r = reconcile(tasks, [ctx('1', 'a'), ctx('2', 'b')], new Set());
  assert.deepEqual(r.linked.get(0)?.id, '1');
  assert.deepEqual(r.linked.has(2), false);
  assert.deepEqual(r.linked.get(1)?.id, '2');
  // 完了タスクに紐付いたものは done にする
  assert.deepEqual(r.changes, [{ id: '2', status: 'done' }]);
});

test('reconcile: 紐付かないものは過去の完了行があれば done、無ければ orphan', () => {
  const r = reconcile(
    [{ key: 'x', checked: false }],
    [ctx('1', 'gone'), ctx('2', 'lost'), ctx('3', 'old', 'done')],
    new Set(['gone']),
  );
  assert.deepEqual(r.changes, [
    { id: '1', status: 'done' },
    { id: '2', status: 'orphan' },
  ]);
  assert.deepEqual(
    r.orphans.map((c) => c.id),
    ['2'],
  );
});

test('reconcile: orphan だったものが再び一致したら active に戻る', () => {
  const r = reconcile([{ key: 'a', checked: false }], [ctx('1', 'a', 'orphan')], new Set());
  assert.deepEqual(r.changes, [{ id: '1', status: 'active' }]);
  assert.deepEqual(r.orphans, []);
});

test('similarity / topCandidates: bigram の Jaccard 係数で上位 3 件', () => {
  assert.deepEqual(similarity('abc', 'abc'), 1);
  assert.deepEqual(similarity('ab', 'cd'), 0);
  assert.ok(
    similarity('買い物リストを作成する', '買い物リストを作る') > similarity('買い物リストを作成する', '本を読む'),
  );
  const top = topCandidates('買い物リストを作成する #home', [
    { key: '本を読む' },
    { key: '買い物リストを作る #home' },
    { key: '資料を作る' },
    { key: 'リストを見る' },
  ]);
  assert.deepEqual(top.length, 3);
  assert.deepEqual(top[0].index, 1);
});

test('contextToFollow: 同じキーの 2 行目を編集しても先頭行のコンテキストを奪わない', () => {
  const tasks = [
    { line: 3, raw: '- [ ] a', contextId: 'c1' },
    { line: 4, raw: '- [ ] a', contextId: null },
  ];
  const contexts = [{ id: 'c1', task: 'a' }];
  assert.equal(contextToFollow(tasks, 4, '- [ ] a', contexts, 'a'), null);
  assert.equal(contextToFollow(tasks, 3, '- [ ] a', contexts, 'a'), 'c1');
  // 画面の状態に行が無いときだけキーで探す
  assert.equal(contextToFollow(tasks, 9, '- [ ] a', contexts, 'a'), 'c1');
  assert.equal(contextToFollow(undefined, 4, '- [ ] a', contexts, 'a'), 'c1');
});

test('reconcile: deleted は紐付かなければそのまま（未紐付けに出さない）、同じ本文の行があれば active に戻る', () => {
  const gone = reconcile([{ key: 'x', checked: false }], [ctx('1', 'removed', 'deleted')], new Set());
  assert.deepEqual(gone.changes, []);
  assert.deepEqual(gone.orphans, []);
  const back = reconcile([{ key: 'removed', checked: false }], [ctx('1', 'removed', 'deleted')], new Set());
  assert.deepEqual(back.linked.get(0)?.id, '1');
  assert.deepEqual(back.changes, [{ id: '1', status: 'active' }]);
});

// ---- 行の ID による照合 ----

const ctxId = (id: string, task: string, taskId?: string, status: TaskContext['status'] = 'active'): TaskContext => ({
  ...ctx(id, task, status),
  ...(taskId ? { taskId } : {}),
});

test('reconcile: ID の一致を本文の一致より優先する。本文が変わっていれば task を今のキーに更新する', () => {
  const tasks = [
    { key: '旧本文', checked: false, taskId: null },
    { key: '新本文', checked: false, taskId: 'k7m2qx' },
  ];
  // 1 は本文が「旧本文」のまま記録されているが ID で 2 行目に付く。2 は本文の一致で 1 行目に付く
  const r = reconcile(tasks, [ctxId('1', '旧本文', 'k7m2qx'), ctxId('2', '旧本文')], new Set());
  assert.equal(r.linked.get(1)?.id, '1');
  assert.equal(r.linked.get(0)?.id, '2');
  assert.deepEqual(r.bindings, [{ id: '1', task: '新本文' }]);
  assert.deepEqual(r.changes, []);
});

test('reconcile: 本文の一致で付いたとき、行に ID があれば taskId を記録する', () => {
  const r = reconcile([{ key: 'a', checked: false, taskId: 'b8n3wy' }], [ctxId('1', 'a')], new Set());
  assert.equal(r.linked.get(0)?.id, '1');
  assert.deepEqual(r.bindings, [{ id: '1', taskId: 'b8n3wy' }]);
  // 記録済みなら何もしない
  const again = reconcile([{ key: 'a', checked: false, taskId: 'b8n3wy' }], [ctxId('1', 'a', 'b8n3wy')], new Set());
  assert.deepEqual(again.bindings, []);
});

test('reconcile: 同じ ID が 2 行あれば先頭の行だけに ID で付ける。2 行目の ID は記録しない', () => {
  const tasks = [
    { key: 'A', checked: false, taskId: 'dupq23' },
    { key: 'B', checked: false, taskId: 'dupq23' },
  ];
  const r = reconcile(tasks, [ctxId('1', 'X', 'dupq23'), ctxId('2', 'B')], new Set());
  assert.deepEqual(r.duplicateIds, ['dupq23']);
  assert.equal(r.linked.get(0)?.id, '1');
  // 2 は本文の一致で 2 行目に付くが、2 行目の ID（重複）は記録しない（記録すると次の照合で先頭行へ付け替わる）
  assert.equal(r.linked.get(1)?.id, '2');
  assert.deepEqual(r.bindings, [{ id: '1', task: 'A' }]);
});

test('reconcile: ID で付いた行には本文の一致で別のコンテキストを付けない', () => {
  const tasks = [{ key: 'a', checked: true, taskId: 'k7m2qx' }];
  const r = reconcile(tasks, [ctxId('1', 'a'), ctxId('2', 'old', 'k7m2qx')], new Set());
  assert.equal(r.linked.get(0)?.id, '2');
  assert.deepEqual(r.changes, [
    { id: '1', status: 'orphan' },
    { id: '2', status: 'done' },
  ]);
});

test('reconcile: 過去の完了行は ID でも探す', () => {
  const r = reconcile(
    [{ key: 'x', checked: false, taskId: null }],
    [ctxId('1', '文言を直したタスク', 'k7m2qx'), ctxId('2', '別のタスク', 'b8n3wy')],
    { keys: new Set(), ids: new Set(['k7m2qx']) },
  );
  assert.deepEqual(r.changes, [
    { id: '1', status: 'done' },
    { id: '2', status: 'orphan' },
  ]);
});
