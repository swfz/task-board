// コンテキストへの節の追記（appendContext）。フィクスチャの複製だけに書き込む。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AppendInput } from './append.ts';
import { appendContext, appendSection, buildSection, contextMarker, parseAppendInput } from './append.ts';
import { Board } from './board.ts';
import { ContextStore } from './context.ts';
import { EpicContextStore } from './epic-context.ts';
import { InvalidInputError } from './todo.ts';
import { ConflictError, NotFoundError, Vault } from './vault.ts';
import { listDir, makeFixture, readText, removeDir } from './testutil.ts';

const DATE = '2026-11-28';

const setup = async () => {
  const f = await makeFixture();
  const store = new ContextStore(f.contexts);
  const epicStore = new EpicContextStore(f.contexts);
  const vault = new Vault(f.vault, f.backup);
  const board = new Board(vault, store, 'obsidian-vault', () => '2026-11-30', epicStore);
  let n = 0;
  /** 状態を読み直してから追記する（サーバーと同じく直列キューの中で） */
  const append = (input: AppendInput) =>
    board.run(async () => {
      const state = await board.rebuild();
      return await appendContext(
        { vault, store, epicStore, state, nextId: async () => `ap${String(++n).padStart(4, '0')}` },
        input,
      );
    });
  return { ...f, store, epicStore, vault, board, append, path: `${f.vault}/daily_note/${DATE}.md` };
};

const input = (target: Record<string, unknown>, rest: Record<string, unknown> = {}): AppendInput =>
  parseAppendInput({
    target,
    title: '背景',
    body: '- 結論: 3 件\n- 詳細は https://example.com/a',
    date: '2026-12-03',
    ...rest,
  });

test('append: 節の形式と marker は title と本文から決まる（日付・出典は含めない）', () => {
  const marker = contextMarker('背景', '- a');
  assert.match(marker, /^[0-9a-f]{10}$/);
  assert.equal(
    buildSection({ title: '背景', body: '- a', date: '2026-12-03', source: 'https://example.com' }, marker),
    `<!-- task-context:${marker} -->\n## 背景（2026-12-03）\n- a\n- 出典: https://example.com\n`,
  );
  // 今の本文は変えずに空行を挟む
  assert.equal(appendSection('', 'S\n'), 'S\n');
  assert.equal(appendSection('a', 'S\n'), 'a\n\nS\n');
  assert.equal(appendSection('a\n', 'S\n'), 'a\n\nS\n');
  assert.equal(appendSection('a\n\n', 'S\n'), 'a\n\nS\n');
  // 前後の改行は除いてから marker を作る
  const p = parseAppendInput({ target: { taskId: 'x' }, title: '背景', body: '\n- a\n\n', date: '2026-12-03' });
  assert.equal(p.body, '- a');
});

test('append: 入力の検証（書く前に 400）', () => {
  const base = { title: 'T', body: 'b', date: '2026-12-03' };
  assert.throws(() => parseAppendInput({ ...base }), InvalidInputError);
  assert.throws(() => parseAppendInput({ ...base, target: { taskId: 'a', epic: 'b' } }), InvalidInputError);
  assert.throws(() => parseAppendInput({ ...base, target: { taskId: 'a' }, title: 'a\nb' }), InvalidInputError);
  assert.throws(() => parseAppendInput({ ...base, target: { taskId: 'a' }, body: '\n\n' }), InvalidInputError);
  assert.throws(() => parseAppendInput({ ...base, target: { taskId: 'a' }, date: '12/03' }), InvalidInputError);
  assert.throws(() => parseAppendInput({ ...base, target: { taskId: 'a' }, log: '1\n2' }), InvalidInputError);
  assert.throws(() => parseAppendInput({ ...base, target: { epic: 'a[b]' } }), InvalidInputError);
  assert.throws(() => parseAppendInput({ ...base, target: { date: DATE, line: 1, original: 'x' } }), InvalidInputError);
  const p = parseAppendInput({ ...base, target: { taskId: 'a' } });
  assert.equal(p.log, 'Tを登録');
  assert.equal(p.logExplicit, false);
  assert.equal(parseAppendInput({ ...base, target: { taskId: 'a' }, log: null }).log, null);
  assert.equal(parseAppendInput({ ...base, target: { taskId: 'a' }, log: ' 手で書いた ' }).logExplicit, true);
});

test('append: 既存本文のあるコンテキストへ追記し、行に ID を付け、作業ログを 1 件残す', async () => {
  const { dir, board, store, append, path } = await setup();
  try {
    const s = await board.refresh();
    const row = s.tasks[0];
    assert.equal(row.contextId, 'aaaaaaaaaaa1');
    const before = (await store.get('aaaaaaaaaaa1'))!;
    const r = await append(
      input({ date: DATE, line: row.line, original: row.raw }, { source: 'https://example.com/a' }),
    );
    assert.equal(r.kind, 'task');
    assert.equal(r.contextId, 'aaaaaaaaaaa1');
    assert.equal(r.taskId, 'ap0001');
    assert.equal(r.appended, true);
    assert.equal(r.logAdded, true);
    const c = (await store.get('aaaaaaaaaaa1'))!;
    assert.ok(c.body.startsWith(before.body), '既存の本文は 1 文字も変えない');
    assert.equal(
      c.body,
      `${before.body}\n${buildSection({ title: '背景', body: '- 結論: 3 件\n- 詳細は https://example.com/a', date: '2026-12-03', source: 'https://example.com/a' }, r.marker)}`,
    );
    assert.equal(c.taskId, 'ap0001');
    assert.deepEqual(
      c.log.map((e) => [e.date, e.text]),
      [['2026-12-03', '背景を登録']],
    );
    assert.ok((await readText(path)).includes('[id:: ap0001] ^e41560'));
    assert.equal((await board.refresh()).tasks[0].contextId, 'aaaaaaaaaaa1');
  } finally {
    await removeDir(dir);
  }
});

test('append: 同じ内容の再実行は本文もログも増やさない。log を明示したときだけログを足す', async () => {
  const { dir, board, store, append } = await setup();
  try {
    const row = (await board.refresh()).tasks[0];
    const first = await append(input({ date: DATE, line: row.line, original: row.raw }));
    const once = (await store.get(first.contextId))!;
    // 日付をまたいだ再実行（既定のログ文）: 何も書かない
    const again = await append(input({ taskId: first.taskId }, { date: '2026-12-04' }));
    assert.deepEqual([again.appended, again.logAdded, again.marker], [false, false, first.marker]);
    const twice = (await store.get(first.contextId))!;
    assert.equal(twice.body, once.body);
    assert.equal(twice.updated, once.updated);
    // log を明示すると、本文は変えずにログだけ足す。同じ日・同じ文なら足さない
    const explicit = await append(input({ taskId: first.taskId }, { log: '背景を再確認' }));
    assert.deepEqual([explicit.appended, explicit.logAdded], [false, true]);
    const dup = await append(input({ taskId: first.taskId }, { log: '背景を再確認' }));
    assert.equal(dup.logAdded, false);
    const c = (await store.get(first.contextId))!;
    assert.equal(c.body, once.body);
    assert.deepEqual(
      c.log.map((e) => e.text),
      ['背景を登録', '背景を再確認'],
    );
    // 別の節は追記する。log: null なら作業ログは残さない
    const other = await append(input({ taskId: first.taskId }, { title: '調査結果', log: null }));
    assert.deepEqual([other.appended, other.logAdded], [true, false]);
    assert.equal((await store.get(first.contextId))!.log.length, 2);
  } finally {
    await removeDir(dir);
  }
});

test('append: コンテキストの無いタスクには、行の ID 付きで 1 件だけ作る', async () => {
  const { dir, board, store, append, contexts } = await setup();
  try {
    const row = (await board.refresh()).tasks.find((t) => t.body.startsWith('週次レビュー'))!;
    assert.equal(row.contextId, null);
    const n = (await listDir(contexts)).length;
    const r = await append(input({ date: DATE, line: row.line, original: row.raw }));
    assert.equal((await listDir(contexts)).length, n + 1);
    const c = (await store.get(r.contextId))!;
    assert.equal(c.taskId, r.taskId);
    assert.equal(c.task, row.key);
    assert.ok(c.body.startsWith(`<!-- task-context:${r.marker} -->\n## 背景（2026-12-03）\n`));
    assert.equal(c.log.length, 1);
    const after = (await board.refresh()).tasks.find((t) => t.taskId === r.taskId)!;
    assert.equal(after.contextId, r.contextId);
    // 再実行しても増えない
    await append(input({ taskId: r.taskId }));
    assert.equal((await listDir(contexts)).length, n + 1);
  } finally {
    await removeDir(dir);
  }
});

test('append: 同じ本文の、どの行にも紐付いていないコンテキストを拾わない（上書きしない）', async () => {
  const { dir, board, store, vault, append } = await setup();
  try {
    await vault.insertTask(DATE, '- [ ] 日報を書く [id:: nippo1]');
    await vault.insertTask(DATE, '- [ ] 日報を書く [id:: nippo2]');
    const mine = await store.create('日報を書く', '1 行目の本文\n', [], 'nippo1');
    // 2 行目の削除済みのコンテキスト（ID の行はもう無い）。本文で探すと拾ってしまう
    const stray = await store.create('日報を書く', '残っていた本文\n', [], 'gone99');
    await store.update(stray.id, { status: 'deleted' }, false);
    const s = await board.refresh();
    assert.equal(s.tasks.find((t) => t.taskId === 'nippo1')?.contextId, mine.id);
    assert.equal(s.tasks.find((t) => t.taskId === 'nippo2')?.contextId, null);

    const r = await append(input({ taskId: 'nippo2' }));
    assert.notEqual(r.contextId, stray.id);
    assert.notEqual(r.contextId, mine.id);
    assert.equal((await store.get(stray.id))!.body, '残っていた本文\n');
    assert.equal((await store.get(mine.id))!.body, '1 行目の本文\n');
    const after = await board.refresh();
    assert.equal(after.tasks.find((t) => t.taskId === 'nippo1')?.contextId, mine.id);
    assert.equal(after.tasks.find((t) => t.taskId === 'nippo2')?.contextId, r.contextId);
  } finally {
    await removeDir(dir);
  }
});

test('append: 同じ ID が複数の行にあれば 409、無い ID は 404、行が変わっていれば 409', async () => {
  const { dir, board, vault, append, path } = await setup();
  try {
    await vault.insertTask(DATE, '- [ ] 重複 A [id:: dupdup]');
    await vault.insertTask(DATE, '- [ ] 重複 B [id:: dupdup]');
    const s = await board.refresh();
    const second = s.tasks.find((t) => t.body === '重複 B')!;
    await assert.rejects(append(input({ taskId: 'dupdup' })), ConflictError);
    await assert.rejects(append(input({ date: DATE, line: second.line, original: second.raw })), ConflictError);
    await assert.rejects(append(input({ taskId: 'nonexi' })), NotFoundError);
    const row = s.tasks[1];
    await assert.rejects(append(input({ date: DATE, line: row.line, original: `${row.raw} 変更` })), ConflictError);
    await assert.rejects(append(input({ date: '2026-11-27', line: row.line, original: row.raw })), ConflictError);
    // どれもノートを書き換えていない
    assert.ok(!(await readText(path)).includes('[id:: ap'));
  } finally {
    await removeDir(dir);
  }
});

test('append: エピックは既存の名前だけ。createEpic で新規、以前の名前は 400', async () => {
  const { dir, board, epicStore, vault, append } = await setup();
  try {
    await vault.insertTask(DATE, '- [ ] 移行手順書を書く [epic:: DB移行]');
    await board.refresh();
    // 表示中のノートにある名前（コンテキストはまだ無い）: 作って追記する。空白はまとめる
    const r = await append(input({ epic: ' DB移行 ' }));
    assert.equal(r.kind, 'epic');
    assert.deepEqual([r.appended, r.logAdded], [true, true]);
    const c = (await epicStore.getByName('DB移行'))!;
    assert.equal(c.id, r.contextId);
    assert.ok(c.body.startsWith(`<!-- task-context:${r.marker} -->`));
    // 2 つ目の節は既存の本文の後ろへ。再実行では増えない
    const second = await append(input({ epic: 'DB移行' }, { title: '方針' }));
    const body2 = (await epicStore.get(r.contextId))!.body;
    assert.ok(body2.startsWith(c.body));
    assert.equal(second.appended, true);
    const again = await append(input({ epic: 'DB移行' }, { title: '方針', date: '2026-12-05' }));
    assert.deepEqual([again.appended, again.logAdded], [false, false]);
    assert.equal((await epicStore.get(r.contextId))!.log.length, 2);

    // 無い名前は 404。createEpic なら作る
    await assert.rejects(append(input({ epic: '新しいエピック' })), NotFoundError);
    assert.equal(await epicStore.getByName('新しいエピック'), null);
    const created = await append(input({ epic: '新しいエピック', createEpic: true }));
    assert.equal((await epicStore.getByName('新しいエピック'))?.id, created.contextId);

    // 以前の名前は 400（今の名前を案内）
    await epicStore.rename('新しいエピック', '改名後');
    await assert.rejects(
      append(input({ epic: '新しいエピック' })),
      (e: Error) => e instanceof InvalidInputError && e.message.includes('改名後'),
    );
  } finally {
    await removeDir(dir);
  }
});
