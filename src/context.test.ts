import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ContextStore, InvalidLogError, LogFormatError, newLogEntry, parse, serialize } from './context.ts';
import { removeDir, tempDir } from './testutil.ts';

test('serialize / parse: 記号を含む task を往復できる', () => {
  const c = {
    id: 'abcdefghij12',
    task: '資料を作る: "引用" [[work/tasks/資料作成|別名]] #tag \\ バックスラッシュ',
    created: '2026-11-30T00:00:00.000Z',
    updated: '2026-11-30T00:00:00.000Z',
    status: 'orphan' as const,
    body: '# 見出し\n\n本文\n---\n区切り線も本文\n',
    log: [],
  };
  assert.deepEqual(parse(serialize(c)), c);
});

test('ContextStore: 作成・更新・一覧。変更が無ければ updated を進めない', async () => {
  const dir = await tempDir();
  try {
    const store = new ContextStore(`${dir}/nested`);
    const c = await store.create('key', 'body');
    assert.deepEqual(
      (await store.list()).map((x) => x.id),
      [c.id],
    );
    const same = await store.update(c.id, { body: 'body' });
    assert.deepEqual(same?.updated, c.updated);
    await new Promise((r) => setTimeout(r, 5));
    const next = await store.update(c.id, { body: 'changed' });
    assert.notDeepEqual(next?.updated, c.updated);
    assert.deepEqual((await store.get(c.id))?.body, 'changed');
    assert.deepEqual(await store.update('zzzzzzzzzzzz', { body: 'x' }), null);
  } finally {
    await removeDir(dir);
  }
});

test('serialize / parse: 作業ログは frontmatter の log に 1 行の JSON 配列で持ち、本文とは分ける', () => {
  const c = {
    id: 'abcdefghij12',
    task: 'タスク',
    created: '2026-11-30T00:00:00.000Z',
    updated: '2026-11-30T00:00:00.000Z',
    status: 'active' as const,
    body: '自由記述\n---\nlog: これは本文\n',
    log: [
      { id: 'abcd1234', date: '2026-11-29', text: '"引用" と --- と \\ を含む', created: '2026-11-29T10:00:00.000Z' },
      { id: 'efgh5678', date: '2026-11-30', text: '2 件目', created: '2026-11-30T10:00:00.000Z' },
    ],
  };
  const text = serialize(c);
  const fm = text.split('\n---\n')[0];
  assert.deepEqual(fm.split('\n').filter((l) => l.startsWith('log: ')).length, 1);
  assert.deepEqual(parse(text), c);
  // ログが無ければ log 行を書かない
  assert.deepEqual(
    serialize({ ...c, log: [] })
      .split('\n---\n')[0]
      .includes('\nlog:'),
    false,
  );
});

test('parse: 読めない log は元の文字列のまま残し、書き戻しても消さない', async () => {
  const text = '---\nid: abcdefghij12\ntask: "t"\ncreated: x\nupdated: x\nstatus: active\nlog: [{"broken"\n---\nbody';
  const c = parse(text)!;
  assert.deepEqual(c.log, []);
  assert.deepEqual(c.logRaw, '[{"broken"');
  assert.deepEqual(serialize(c), text);
  const dir = await tempDir();
  try {
    const store = new ContextStore(dir);
    await store.write(c);
    // status の更新ではそのまま残る
    await store.update(c.id, { status: 'done' }, false);
    assert.deepEqual((await store.get(c.id))?.logRaw, '[{"broken"');
    // ログの書き換えは拒否する
    await assert.rejects(store.addLog(c.id, newLogEntry('2026-11-30', 'x')), LogFormatError);
  } finally {
    await removeDir(dir);
  }
});

test('ContextStore: 作業ログの追加・削除。本文は変えない', async () => {
  const dir = await tempDir();
  try {
    const store = new ContextStore(dir);
    const c = await store.create('key', '本文');
    const e1 = newLogEntry('2026-11-28', '  調査した  ');
    const e2 = newLogEntry('2026-11-30', '実装した');
    await store.addLog(c.id, e1);
    await store.addLog(c.id, e2);
    let got = await store.get(c.id);
    assert.deepEqual(
      got?.log.map((e) => [e.date, e.text]),
      [
        ['2026-11-28', '調査した'],
        ['2026-11-30', '実装した'],
      ],
    );
    assert.deepEqual(got?.body, '本文');
    assert.notDeepEqual(await store.removeLog(c.id, e1.id), null);
    got = await store.get(c.id);
    assert.deepEqual(
      got?.log.map((e) => e.id),
      [e2.id],
    );
    assert.deepEqual(await store.removeLog(c.id, e1.id), null);
    assert.deepEqual(await store.addLog('zzzzzzzzzzzz', e1), null);
  } finally {
    await removeDir(dir);
  }
});

test('newLogEntry: 日付の形式・改行・空の本文は受け付けない', () => {
  assert.throws(() => newLogEntry('2026/11/30', 'x'), InvalidLogError);
  assert.throws(() => newLogEntry('2026-11-30', 'a\nb'), InvalidLogError);
  assert.throws(() => newLogEntry('2026-11-30', '   '), InvalidLogError);
  assert.match(newLogEntry('2026-11-30', 'x').id, /^[a-z0-9]{8}$/);
});

test('removeLog: log が読めないコンテキストでは LogFormatError（404 にしない）', async () => {
  const dir = await tempDir();
  try {
    const store = new ContextStore(dir);
    const c = parse('---\nid: abcdefghij12\ntask: "t"\ncreated: x\nupdated: x\nstatus: active\nlog: nope\n---\n')!;
    await store.write(c);
    await assert.rejects(store.removeLog(c.id, 'abcd1234'), LogFormatError);
  } finally {
    await removeDir(dir);
  }
});

test('serialize / parse / update: taskId は任意。taskId だけの変更も書き、undefined で消す', async () => {
  const c = parse(
    serialize({
      id: 'abcdefghijk1',
      task: 'a',
      taskId: 'k7m2qx',
      created: 'c',
      updated: 'u',
      status: 'active',
      body: '本文',
      log: [],
    }),
  );
  assert.equal(c?.taskId, 'k7m2qx');
  assert.equal(c?.body, '本文');
  const none = parse(
    serialize({ id: 'abcdefghijk1', task: 'a', created: 'c', updated: 'u', status: 'active', body: '', log: [] }),
  );
  assert.equal(none && 'taskId' in none, false);
  const dir = await tempDir();
  try {
    const store = new ContextStore(dir);
    const created = await store.create('a', '');
    const withId = await store.update(created.id, { taskId: 'b8n3wy' }, false);
    assert.equal((await store.get(created.id))?.taskId, 'b8n3wy');
    // touch=false では updated を進めない
    assert.equal(withId?.updated, created.updated);
    await store.update(created.id, { taskId: undefined }, false);
    assert.equal((await store.get(created.id))?.taskId, undefined);
  } finally {
    await removeDir(dir);
  }
});
