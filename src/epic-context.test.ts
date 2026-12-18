import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { Board } from './board.ts';
import { ContextStore, LogFormatError, newLogEntry } from './context.ts';
import { EpicContextStore, EpicExistsError, parseEpic, serializeEpic } from './epic-context.ts';
import { renameEpicEdits } from './epics.ts';
import { listDir, makeFixture, readText, removeDir, tempDir, writeText } from './testutil.ts';
import { Vault } from './vault.ts';

test('serializeEpic / parseEpic: 記号を含む名前・以前の名前・作業ログを往復できる', () => {
  const c = {
    id: 'eeeeeeeeeee1',
    name: 'DB 移行: "第2期" #infra',
    aliases: ['DB移行', 'db: old'],
    created: '2026-12-01T00:00:00.000Z',
    updated: '2026-12-02T00:00:00.000Z',
    body: '# 背景\n\n- https://example.com\n',
    log: [newLogEntry('2026-12-02', 'キックオフ')],
  };
  const text = serializeEpic(c);
  assert.match(text, /^---\nid: eeeeeeeeeee1\nkind: epic\n/);
  assert.deepEqual(parseEpic(text), c);
  // kind が無い（タスクのコンテキスト）・名前が無いものは読まない
  assert.equal(parseEpic(text.replace('kind: epic\n', '')), null);
  assert.equal(parseEpic(text.replace(/name: .*\n/, '')), null);
});

test('parseEpic: 読めない log は logRaw に残し、ログの追加・削除は LogFormatError で断る', async () => {
  const dir = await tempDir();
  try {
    const store = new EpicContextStore(dir);
    await mkdir(store.dir, { recursive: true });
    await writeText(
      store.path('eeeeeeeeeee2'),
      '---\nid: eeeeeeeeeee2\nkind: epic\nname: "A"\nlog: [broken\n---\n本文',
    );
    const c = await store.get('eeeeeeeeeee2');
    assert.equal(c?.logRaw, '[broken');
    await assert.rejects(store.addLog('eeeeeeeeeee2', newLogEntry('2026-12-01', 'x')), LogFormatError);
    // 本文の保存では log をそのまま書き戻す
    await store.update('eeeeeeeeeee2', { body: '新しい本文' });
    assert.match(await readText(store.path('eeeeeeeeeee2')), /\nlog: \[broken\n/);
  } finally {
    await removeDir(dir);
  }
});

test('EpicContextStore: ensure は名前で 1 つだけ作る。保存先は epics/ で、タスクのコンテキストの一覧には出ない', async () => {
  const dir = await tempDir();
  try {
    const store = new EpicContextStore(dir);
    assert.deepEqual(await store.list(), []);
    const a = await store.ensure('採用');
    const again = await store.ensure('採用');
    assert.equal(again.id, a.id);
    assert.deepEqual(await listDir(join(dir, 'epics')), [`${a.id}.md`]);
    assert.equal((await store.getByName('採用'))?.id, a.id);
    assert.deepEqual(await new ContextStore(dir).list(), []);

    const b = await store.update(a.id, { body: '背景' });
    assert.equal(b?.body, '背景');
    assert.notEqual(b?.updated, undefined);
    const withLog = await store.addLog(a.id, newLogEntry('2026-12-01', '面談'));
    assert.equal(withLog?.log.length, 1);
    assert.equal(await store.removeLog(a.id, 'zzzzzzzz'), null);
    assert.deepEqual((await store.removeLog(a.id, withLog!.log[0].id))?.log, []);
  } finally {
    await removeDir(dir);
  }
});

test('EpicContextStore.list: 同じ名前のファイルが複数あれば先に作った方だけを返す', async () => {
  const dir = await tempDir();
  try {
    const store = new EpicContextStore(dir);
    const base = { aliases: [], updated: '2026-12-01T00:00:00.000Z', body: '', log: [] };
    await store.write({ ...base, id: 'eeeeeeeeeee2', name: 'A', created: '2026-12-02T00:00:00.000Z' });
    await store.write({ ...base, id: 'eeeeeeeeeee1', name: 'A', created: '2026-12-01T00:00:00.000Z' });
    await store.write({ ...base, id: 'eeeeeeeeeee3', name: 'B', created: '2026-12-01T00:00:00.000Z' });
    assert.deepEqual(
      (await store.list()).map((c) => c.id),
      ['eeeeeeeeeee1', 'eeeeeeeeeee3'],
    );
  } finally {
    await removeDir(dir);
  }
});

test('EpicContextStore.rename: 以前の名前を残し、変更先にコンテキストがあれば EpicExistsError', async () => {
  const dir = await tempDir();
  try {
    const store = new EpicContextStore(dir);
    // コンテキストが無くても作って以前の名前を残す
    const r1 = await store.rename('DB移行', 'DB 移行');
    assert.deepEqual([r1.name, r1.aliases], ['DB 移行', ['DB移行']]);
    // 元の名前に戻すと、その名前は以前の名前から外れ、直前の名前が残る
    const r2 = await store.rename('DB 移行', 'DB移行');
    assert.equal(r2.id, r1.id);
    assert.deepEqual([r2.name, r2.aliases], ['DB移行', ['DB 移行']]);
    assert.deepEqual(await store.aliasMap(), new Map([['DB 移行', 'DB移行']]));

    await store.ensure('採用');
    await assert.rejects(store.rename('DB移行', '採用'), EpicExistsError);
    assert.equal((await store.getByName('DB移行'))?.id, r1.id);
  } finally {
    await removeDir(dir);
  }
});

test('EpicContextStore.aliasMap: 今ほかのエピックの名前になっている以前の名前は付け替えない', async () => {
  const dir = await tempDir();
  try {
    const store = new EpicContextStore(dir);
    await store.rename('A', 'B');
    await store.ensure('A');
    await store.rename('C', 'D');
    assert.deepEqual(await store.aliasMap(), new Map([['C', 'D']]));
  } finally {
    await removeDir(dir);
  }
});

test('renameEpicEdits: Todo のトップレベルの行のうち、そのエピックの行だけを書き換える', () => {
  const lines = [
    '# 2026-12-03',
    '',
    '## Todo',
    '',
    '- [ ] スキーマを決める [epic:: DB移行] [due:: 2026-12-10]',
    '    - [ ] サブ [epic:: DB移行]',
    '- [x] 移行手順 [epic:: DB移行]',
    '- [ ] 別のもの [epic:: DB移行2]',
    '- [ ] エピックなし',
    '',
    '## メモ',
    '- [ ] メモの行 [epic:: DB移行]',
  ];
  assert.deepEqual(renameEpicEdits(lines, 'DB移行', 'DB 移行'), [
    {
      line: 4,
      original: '- [ ] スキーマを決める [epic:: DB移行] [due:: 2026-12-10]',
      next: '- [ ] スキーマを決める [epic:: DB 移行] [due:: 2026-12-10]',
    },
    { line: 6, original: '- [x] 移行手順 [epic:: DB移行]', next: '- [x] 移行手順 [epic:: DB 移行]' },
  ]);
  assert.deepEqual(renameEpicEdits(lines, '無い', 'x'), []);
});

test('Board: エピックのコンテキストの以前の名前を、進み具合では今の名前として数える', async () => {
  const f = await makeFixture();
  try {
    const vault = new Vault(f.vault, f.backup);
    const epicStore = new EpicContextStore(f.contexts);
    const board = new Board(vault, new ContextStore(f.contexts), 'obsidian-vault', () => '2026-11-30', epicStore);
    const path = join(f.vault, 'daily_note', '2026-11-28.md');
    await writeText(path, (await readText(path)).replace('本を読む [[読書メモ]]', '本を読む [[読書メモ]] [epic:: 新]'));
    const done = await readText(join(f.vault, 'daily_note', '2026-11-27.md'));
    await writeText(
      join(f.vault, 'daily_note', '2026-11-27.md'),
      done.replace('\n## Habits', '- [x] 前の名前で完了 [epic:: 旧]\n\n## Habits'),
    );
    await board.refresh();
    const before = await board.epics('2026-11-28');
    assert.deepEqual(before.map((e) => [e.name, e.total, e.done]).sort(), [
      ['新', 1, 0],
      ['旧', 1, 1],
    ]);

    await epicStore.rename('旧', '新');
    const s = await board.refresh();
    assert.deepEqual(
      s.epicContexts.map((c) => [c.name, c.aliases]),
      [['新', ['旧']]],
    );
    const after = await board.epics('2026-11-28');
    assert.deepEqual(
      after.map((e) => [e.name, e.total, e.done]),
      [['新', 2, 1]],
    );
  } finally {
    await removeDir(f.dir);
  }
});
