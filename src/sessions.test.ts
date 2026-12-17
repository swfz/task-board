// Claude Code のセッションの紐づけ（frontmatter の sessions・cwd の補完・/api/context/session の本体）。フィクスチャの複製だけに書き込む。
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AppendInput, SessionAttachInput } from './append.ts';
import { appendContext, attachSession, parseAppendInput, parseSessionAttachInput } from './append.ts';
import { Board } from './board.ts';
import { ContextStore, parse, serialize } from './context.ts';
import { EpicContextStore, parseEpic, serializeEpic } from './epic-context.ts';
import { findSessionCwd, mergeSession, parseSessions, SessionFormatError, sessionIdOf } from './sessions.ts';
import { InvalidInputError } from './todo.ts';
import { Vault } from './vault.ts';
import { makeFixture, readText, removeDir, tempDir, writeText } from './testutil.ts';

const S1 = '0f8e2c1a-3b4d-4e5f-8a9b-0c1d2e3f4a5b';
const S2 = '11111111-2222-4333-8444-555555555555';

const setup = async () => {
  const f = await makeFixture();
  const store = new ContextStore(f.contexts);
  const epicStore = new EpicContextStore(f.contexts);
  const vault = new Vault(f.vault, f.backup);
  const board = new Board(vault, store, 'obsidian-vault', () => '2026-11-30', epicStore);
  let n = 0;
  const deps = async () => ({
    vault,
    store,
    epicStore,
    state: await board.rebuild(),
    nextId: async () => `ss${String(++n).padStart(4, '0')}`,
  });
  const attach = (input: SessionAttachInput) => board.run(async () => await attachSession(await deps(), input));
  const append = (input: AppendInput) => board.run(async () => await appendContext(await deps(), input));
  return { ...f, store, epicStore, board, attach, append };
};

test('sessions: UUID だけを受け付け、小文字にそろえる', () => {
  assert.equal(sessionIdOf(` ${S1.toUpperCase()} `), S1);
  for (const bad of ['', 'abc', '../../etc/passwd', `${S1}/x`, `${S1}.jsonl`, null, 1]) {
    assert.throws(() => sessionIdOf(bad), /UUID/);
  }
  assert.throws(
    () => parseSessionAttachInput({ target: { taskId: 'a' }, sessionId: '../x', date: '2026-12-04' }),
    InvalidInputError,
  );
  assert.throws(
    () => parseSessionAttachInput({ target: { taskId: 'a' }, sessionId: S1, cwd: 'rel/path', date: '2026-12-04' }),
    InvalidInputError,
  );
  assert.throws(
    () => parseSessionAttachInput({ target: { taskId: 'a' }, sessionId: S1, note: 'a\nb', date: '2026-12-04' }),
    InvalidInputError,
  );
  assert.throws(
    () =>
      parseAppendInput({ target: { taskId: 'a' }, title: 'T', body: 'b', date: '2026-12-04', session: { id: 'x' } }),
    InvalidInputError,
  );
});

test('sessions: frontmatter の sessions を 1 行の JSON 配列で読み書きし、無ければ行ごと省く', () => {
  const s = { id: S1, cwd: '/home/u/work', note: 'メモ', date: '2026-12-04', created: '2026-12-04T00:00:00.000Z' };
  const c = {
    id: 'abcdefghijk1',
    task: 't',
    created: 'c',
    updated: 'u',
    status: 'active' as const,
    body: '本文\n',
    log: [],
    sessions: [s],
  };
  const text = serialize(c);
  assert.match(text, new RegExp(`^sessions: \\[\\{"id":"${S1}"`, 'm'));
  assert.deepEqual(parse(text), c);
  assert.doesNotMatch(serialize({ ...c, sessions: [] }), /^sessions:/m);
  const e = {
    id: 'abcdefghijk2',
    name: 'E',
    aliases: [],
    created: 'c',
    updated: 'u',
    body: '',
    log: [],
    sessions: [s],
  };
  assert.deepEqual(parseEpic(serializeEpic(e)), e);
  // cwd・note の無い要素は空で読む
  assert.deepEqual(parseSessions(JSON.stringify([{ id: S2, date: '2026-12-04', created: 'x' }])).sessions, [
    { id: S2, cwd: '', note: '', date: '2026-12-04', created: 'x' },
  ]);
  // 読めなければ元の文字列のまま持ち、書き戻しても変えない
  const broken = parse(text.replace(/^sessions: .*$/m, 'sessions: [{"id":"not-uuid"}]'))!;
  assert.deepEqual(broken.sessions, undefined);
  assert.equal(broken.sessionsRaw, '[{"id":"not-uuid"}]');
  assert.match(serialize(broken), /^sessions: \[\{"id":"not-uuid"\}\]$/m);
});

test('sessions: 同じ ID は 1 件にまとめ、cwd・note は空のときだけ補う（冪等）', () => {
  const a = mergeSession([], { id: S1, cwd: '', note: '' }, '2026-12-04');
  assert.equal(a.length, 1);
  const b = mergeSession(a, { id: S1, cwd: '/w', note: 'n' }, '2026-12-05');
  assert.deepEqual(
    b.map(({ cwd, note, date }) => ({ cwd, note, date })),
    [{ cwd: '/w', note: 'n', date: '2026-12-04' }],
  );
  // 既に値があれば上書きしない。変わらなければ同じ配列を返す
  assert.equal(mergeSession(b, { id: S1, cwd: '/other', note: '別' }, '2026-12-06'), b);
  assert.equal(mergeSession(b, { id: S2, cwd: '', note: '' }, '2026-12-06').length, 2);
});

test('sessions: cwd をトランスクリプトの先頭付近の行から補う（無ければ空）', async () => {
  const dir = await tempDir();
  try {
    await mkdir(join(dir, '-home-u-work'), { recursive: true });
    await mkdir(join(dir, '-home-u-other'), { recursive: true });
    const lines = [{ type: 'summary' }, 'broken {', { type: 'user', cwd: '/home/u/work', sessionId: S1 }];
    await writeFile(
      join(dir, '-home-u-work', `${S1}.jsonl`),
      lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n'),
    );
    assert.equal(await findSessionCwd(dir, S1), '/home/u/work');
    assert.equal(await findSessionCwd(dir, S2), '');
    assert.equal(await findSessionCwd(join(dir, 'none'), S1), '');
    // UUID でない ID ではパスを組み立てない
    assert.equal(await findSessionCwd(dir, '../-home-u-work/x'), '');
    // 先頭の数十行に cwd が無ければ空
    await writeFile(
      join(dir, '-home-u-other', `${S2}.jsonl`),
      `${Array.from({ length: 60 }, () => '{"type":"x"}').join('\n')}\n{"cwd":"/late"}`,
    );
    assert.equal(await findSessionCwd(dir, S2), '');
    // 同じ名前のディレクトリは読まずに飛ばし、ほかのプロジェクトのファイルを探し続ける
    const S3 = '33333333-2222-4333-8444-555555555555';
    await mkdir(join(dir, '-home-u-a', `${S3}.jsonl`), { recursive: true });
    assert.equal(await findSessionCwd(dir, S3), '');
    await mkdir(join(dir, '-home-u-b'), { recursive: true });
    await writeFile(join(dir, '-home-u-b', `${S3}.jsonl`), '{"cwd":"/home/u/b"}\n');
    assert.equal(await findSessionCwd(dir, S3), '/home/u/b');
  } finally {
    await removeDir(dir);
  }
});

test('sessions: 既存のコンテキスト・無いタスク・エピックに紐づけ、同じ ID の再登録では増えない', async () => {
  const { dir, store, epicStore, board, attach } = await setup();
  try {
    const s = await board.rebuild();
    const withCtx = s.tasks.find((t) => t.contextId === 'aaaaaaaaaaa1')!;
    const r1 = await attach(
      parseSessionAttachInput({
        target: { date: s.note!.date, line: withCtx.line, original: withCtx.raw },
        sessionId: S1,
        date: '2026-12-04',
      }),
    );
    assert.deepEqual([r1.contextId, r1.changed], ['aaaaaaaaaaa1', true]);
    const before = await readText(store.path('aaaaaaaaaaa1'));
    const r2 = await attach(
      parseSessionAttachInput({
        target: { date: s.note!.date, line: withCtx.line, original: withCtx.raw },
        sessionId: S1,
        date: '2026-12-05',
      }),
    );
    assert.equal(r2.changed, false);
    assert.equal(await readText(store.path('aaaaaaaaaaa1')), before);
    // cwd が空なら後から補う
    const r3 = await attach(
      parseSessionAttachInput({
        target: { date: s.note!.date, line: withCtx.line, original: withCtx.raw },
        sessionId: S1,
        cwd: '/w',
        date: '2026-12-05',
      }),
    );
    assert.equal(r3.changed, true);
    assert.deepEqual(
      (await store.get('aaaaaaaaaaa1'))!.sessions!.map((x) => [x.id, x.cwd, x.date]),
      [[S1, '/w', '2026-12-04']],
    );

    // コンテキストの無いタスクは、行に ID を付けて新しく作る
    const s2 = await board.rebuild();
    const none = s2.tasks.find((t) => t.body.startsWith('週次レビュー'))!;
    assert.equal(none.contextId, null);
    const r4 = await attach(
      parseSessionAttachInput({
        target: { date: s2.note!.date, line: none.line, original: none.raw },
        sessionId: S2,
        note: 'メモ',
        date: '2026-12-04',
      }),
    );
    const created = (await store.get(r4.contextId))!;
    assert.equal(created.body, '');
    assert.deepEqual(
      created.sessions!.map((x) => [x.id, x.note]),
      [[S2, 'メモ']],
    );
    assert.ok(created.taskId);

    // エピック: 無い名前は createEpic が要る
    await assert.rejects(
      attach(parseSessionAttachInput({ target: { epic: '新しいエピック' }, sessionId: S1, date: '2026-12-04' })),
      /createEpic/,
    );
    const r5 = await attach(
      parseSessionAttachInput({
        target: { epic: '新しいエピック', createEpic: true },
        sessionId: S1,
        date: '2026-12-04',
      }),
    );
    assert.equal(r5.kind, 'epic');
    assert.deepEqual(
      (await epicStore.get(r5.contextId))!.sessions!.map((x) => x.id),
      [S1],
    );

    // 削除
    assert.ok(await store.removeSession('aaaaaaaaaaa1', S1));
    assert.equal((await store.get('aaaaaaaaaaa1'))!.sessions, undefined);
    assert.doesNotMatch(await readText(store.path('aaaaaaaaaaa1')), /^sessions:/m);
    assert.equal(await store.removeSession('aaaaaaaaaaa1', S1), null);
    assert.ok(await epicStore.removeSession(r5.contextId, S1));
  } finally {
    await removeDir(dir);
  }
});

test('sessions: 読めない sessions は保持し、追加・削除・append の同時登録は SessionFormatError（本文も書かない）', async () => {
  const { dir, store, board, attach, append } = await setup();
  try {
    const path = store.path('aaaaaaaaaaa1');
    const text = await readText(path);
    await writeText(path, text.replace(/\n---\n/, '\nsessions: [壊れた値]\n---\n'));
    const broken = await readText(path);
    const s = await board.rebuild();
    assert.equal(s.contexts.aaaaaaaaaaa1.sessionsBroken, true);
    assert.deepEqual(s.contexts.aaaaaaaaaaa1.sessions, []);
    const row = s.tasks.find((t) => t.contextId === 'aaaaaaaaaaa1')!;
    const target = { date: s.note!.date, line: row.line, original: row.raw };
    await assert.rejects(
      attach(parseSessionAttachInput({ target, sessionId: S1, date: '2026-12-04' })),
      SessionFormatError,
    );
    await assert.rejects(store.removeSession('aaaaaaaaaaa1', S1), SessionFormatError);
    await assert.rejects(
      append(parseAppendInput({ target, title: '背景', body: '- x', date: '2026-12-04', session: { id: S1 } })),
      SessionFormatError,
    );
    assert.equal(await readText(path), broken);
    // session を付けない追記と、本文の保存は従来どおり（sessions の値はそのまま残る）
    await append(parseAppendInput({ target, title: '背景', body: '- x', date: '2026-12-04' }));
    assert.match(await readText(path), /^sessions: \[壊れた値\]$/m);
  } finally {
    await removeDir(dir);
  }
});

test('sessions: append の session で、追記と同じ処理で紐づける（冪等）', async () => {
  const { dir, store, epicStore, board, append } = await setup();
  try {
    const s = await board.rebuild();
    const row = s.tasks.find((t) => t.body.startsWith('本を読む'))!;
    const req = {
      target: { date: s.note!.date, line: row.line, original: row.raw },
      title: '背景',
      body: '- x',
      date: '2026-12-04',
      session: { id: S1, cwd: '/home/u/work' },
    };
    const r = await append(parseAppendInput(req));
    assert.equal(r.sessionId, S1);
    const c = (await store.get(r.contextId))!;
    assert.deepEqual(
      c.sessions!.map((x) => [x.id, x.cwd]),
      [[S1, '/home/u/work']],
    );
    // 2 回目（taskId 指定）は本文もセッションも増えない
    const again = await append(parseAppendInput({ ...req, target: { taskId: r.taskId } }));
    assert.equal(again.appended, false);
    assert.equal((await store.get(r.contextId))!.sessions!.length, 1);
    // 本文は同じでも、別のセッションなら紐づける
    await append(parseAppendInput({ ...req, target: { taskId: r.taskId }, session: { id: S2 } }));
    assert.deepEqual(
      (await store.get(r.contextId))!.sessions!.map((x) => x.id),
      [S1, S2],
    );
    // エピック
    const e = await append(parseAppendInput({ ...req, target: { epic: 'E', createEpic: true } }));
    assert.deepEqual(
      (await epicStore.get(e.contextId))!.sessions!.map((x) => x.id),
      [S1],
    );
  } finally {
    await removeDir(dir);
  }
});
