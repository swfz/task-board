// サーバーを別プロセスで起動して、HTTP の層（API 定義とルーティングの対応・楽観ロック・追記の応答）を確かめる。
// フィクスチャの複製に向け、.env は読まない（実 Vault を向かないように）。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { after, before, test } from 'node:test';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeFixture, readText, removeDir } from './testutil.ts';

const SERVER = fileURLToPath(new URL('./server.ts', import.meta.url));
// 本番の既定 48731 と重ならない範囲から選ぶ（PORT=0 は Host の検査が実ポートと合わなくなるので使えない）
const PORT = 41000 + Math.floor(Math.random() * 7000);
const BASE = `http://127.0.0.1:${PORT}`;

let proc: ChildProcess;
let dir: string;

before(async () => {
  const f = await makeFixture();
  dir = f.dir;
  proc = spawn(process.execPath, [SERVER], {
    env: {
      PATH: process.env.PATH,
      OBSIDIAN_VAULT: f.vault,
      TASK_CONTEXT_DIR: f.contexts,
      TASK_BOARD_BACKUP_DIR: f.backup,
      PORT: String(PORT),
      CLAUDE_PROJECTS_DIR: join(f.dir, 'claude-projects'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('サーバーが起動しません')), 10000);
    proc.stdout!.on('data', (b: Buffer) => {
      if (b.toString().includes(`${BASE}/`)) {
        clearTimeout(timer);
        resolve();
      }
    });
    proc.on('exit', (code) => reject(new Error(`サーバーが終了しました（${code}）`)));
  });
});

after(async () => {
  proc?.kill();
  if (dir) await removeDir(dir);
});

const post = async (path: string, body: unknown, headers: Record<string, string> = { origin: BASE }) => {
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Record<string, any> };
};

const state = async (): Promise<Record<string, any>> =>
  (await fetch(`${BASE}/api/state`)).json() as Promise<Record<string, any>>;

test('server: API 定義の paths とルーティング（server.ts）が一致する', async () => {
  const res = await fetch(`${BASE}/api/openapi.json`);
  assert.equal(res.status, 200);
  const spec = (await res.json()) as { openapi: string; paths: Record<string, Record<string, unknown>> };
  assert.equal(spec.openapi, '3.1.0');
  const src = await readText(SERVER);
  const routes = new Set([
    ...[...src.matchAll(/url\.pathname === '(\/api\/[^']+)'/g)].map((m) => `get ${m[1]}`),
    ...[...src.matchAll(/case '(\/api\/[^']+)'/g)].map((m) => `post ${m[1]}`),
  ]);
  const documented = new Set(
    Object.entries(spec.paths).flatMap(([p, ops]) => Object.keys(ops).map((m) => `${m} ${p}`)),
  );
  assert.deepEqual([...documented].sort(), [...routes].sort());
});

test('server: ページが読むファイル（index.html の参照と public/*.js の相対 import）はすべて配信される', async () => {
  const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
  const html = await readText(join(publicDir, 'index.html'));
  const paths = new Set([...html.matchAll(/(?:href|src)="(\/[^"]+)"/g)].map((m) => m[1]));
  for (const name of (await readdir(publicDir)).filter((n) => n.endsWith('.js'))) {
    const js = await readText(join(publicDir, name));
    for (const m of js.matchAll(/from '\.\/([^']+)'/g)) paths.add(`/${m[1]}`);
  }
  assert.ok(paths.has('/app.js'));
  for (const p of paths) {
    const res = await fetch(`${BASE}${p}`);
    await res.arrayBuffer();
    assert.equal(res.status, 200, p);
  }
});

test('server: /api/context/append は Origin を確かめ、結果だけを返す', async () => {
  const s = await state();
  const row = s.tasks[0];
  const req = {
    target: { date: s.note.date, line: row.line, original: row.raw },
    title: '背景',
    body: '- a',
    date: '2026-12-03',
  };
  assert.equal((await post('/api/context/append', req, {})).status, 403);
  assert.equal((await post('/api/context/append', { ...req, title: '' })).status, 400);
  const r = await post('/api/context/append', req);
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.json), ['result']);
  assert.equal(r.json.result.contextId, 'aaaaaaaaaaa1');
  assert.equal(r.json.result.appended, true);
  const again = await post('/api/context/append', { ...req, target: { taskId: r.json.result.taskId } });
  assert.equal(again.json.result.appended, false);
  assert.equal((await post('/api/context/append', { ...req, target: { taskId: 'nonexi' } })).status, 404);
});

test('server: 全文置換の保存は expectedUpdated が今の updated と違えば 409（無ければ従来どおり）', async () => {
  const c = (await state()).contexts.aaaaaaaaaaa1;
  const stale = await post('/api/context', {
    id: 'aaaaaaaaaaa1',
    body: '上書き',
    expectedUpdated: '2000-01-01T00:00:00.000Z',
  });
  assert.equal(stale.status, 409);
  assert.equal((await state()).contexts.aaaaaaaaaaa1.body, c.body);
  assert.equal((await post('/api/context', { key: 'x', body: 'b', expectedUpdated: c.updated })).status, 400);
  const ok = await post('/api/context', { id: 'aaaaaaaaaaa1', body: `${c.body}追記`, expectedUpdated: c.updated });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.contexts.aaaaaaaaaaa1.body, `${c.body}追記`);
  // expectedUpdated を送らない画面の保存は変わらない
  assert.equal((await post('/api/context', { id: 'aaaaaaaaaaa1', body: c.body })).status, 200);

  const e = await post('/api/epic/context', { name: '検証', body: '最初' });
  const epic = e.json.epicContexts.find((x: { name: string }) => x.name === '検証');
  assert.equal(
    (await post('/api/epic/context', { name: '検証', id: epic.id, body: '上書き', expectedUpdated: 'old' })).status,
    409,
  );
  assert.equal(
    (await post('/api/epic/context', { name: '検証', body: '上書き', expectedUpdated: epic.updated })).status,
    400,
  );
  assert.equal(
    (await post('/api/epic/context', { name: '検証', id: epic.id, body: '更新', expectedUpdated: epic.updated }))
      .status,
    200,
  );
});

test('server: コンテキストの無いタスクとして key で保存しようとしても、その行の ID のコンテキストが既にあれば 409', async () => {
  const s = await state();
  const row = s.tasks.find((t: { body: string }) => t.body.startsWith('週次レビュー'));
  assert.equal(row.contextId, null);
  // 画面が編集している間に、ほかから追記されてコンテキストができた
  const r = await post('/api/context/append', {
    target: { date: s.note.date, line: row.line, original: row.raw },
    title: '調査結果',
    body: '- 外からの追記',
    date: '2026-12-03',
  });
  assert.equal(r.status, 200);
  const after = await state();
  const now = after.tasks.find((t: { taskId: string }) => t.taskId === r.json.result.taskId);
  const saved = after.contexts[r.json.result.contextId].body;
  // 画面は読んだ時点の「コンテキスト無し」のまま key で保存する（行は ID 付きの今の行）
  const conflict = await post('/api/context', {
    key: now.key,
    body: '画面で書いた本文',
    task: { date: after.note.date, line: now.line, original: now.raw },
  });
  assert.equal(conflict.status, 409);
  const again = await state();
  assert.equal(again.contexts[r.json.result.contextId].body, saved);
  assert.equal(Object.keys(again.contexts).length, Object.keys(after.contexts).length);
  // ID の無い行・コンテキストの無い行の key での保存は従来どおり
  const other = after.tasks.find((t: { body: string }) => t.body.startsWith('本を読む'));
  const ok = await post('/api/context', {
    key: other.key,
    body: '本文',
    task: { date: after.note.date, line: other.line, original: other.raw },
  });
  assert.equal(ok.status, 200);
});

test('server: /api/context/session は cwd をトランスクリプトから補い、同じ ID は 1 件。読めない sessions は 422', async () => {
  const sid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  await mkdir(join(dir, 'claude-projects', '-home-u-repo'), { recursive: true });
  await writeFile(
    join(dir, 'claude-projects', '-home-u-repo', `${sid}.jsonl`),
    `${JSON.stringify({ type: 'user', cwd: '/home/u/repo' })}\n`,
  );
  const s = await state();
  const row = s.tasks.find((t: { body: string }) => t.body.startsWith('本を読む'));
  const target = { date: s.note.date, line: row.line, original: row.raw };
  assert.equal((await post('/api/context/session', { target, sessionId: '../../x', date: '2026-12-04' })).status, 400);
  const r = await post('/api/context/session', {
    target,
    sessionId: sid.toUpperCase(),
    note: 'メモ',
    date: '2026-12-04',
  });
  assert.equal(r.status, 200);
  assert.equal(r.json.result.changed, true);
  const ctx = r.json.contexts[r.json.result.contextId];
  assert.deepEqual(
    ctx.sessions.map((x: Record<string, string>) => [x.id, x.cwd, x.note]),
    [[sid, '/home/u/repo', 'メモ']],
  );
  const after = await state();
  const now = after.tasks.find((t: { contextId: string }) => t.contextId === r.json.result.contextId);
  const again = await post('/api/context/session', {
    target: { taskId: now.taskId },
    sessionId: sid,
    date: '2026-12-05',
  });
  assert.equal(again.json.result.changed, false);
  assert.equal(again.json.contexts[r.json.result.contextId].sessions.length, 1);
  // append の session（cwd 省略）でも補う
  const other = 'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  await writeFile(
    join(dir, 'claude-projects', '-home-u-repo', `${other}.jsonl`),
    `${JSON.stringify({ cwd: '/home/u/repo2' })}\n`,
  );
  const ap = await post('/api/context/append', {
    target: { taskId: now.taskId },
    title: 'T',
    body: 'b',
    date: '2026-12-04',
    session: { id: other },
  });
  assert.equal(ap.json.result.sessionId, other);
  assert.deepEqual(
    (await state()).contexts[r.json.result.contextId].sessions.map((x: Record<string, string>) => x.cwd),
    ['/home/u/repo', '/home/u/repo2'],
  );
  // 削除
  assert.equal(
    (await post('/api/context/session/delete', { id: r.json.result.contextId, sessionId: other })).status,
    200,
  );
  assert.equal(
    (await post('/api/context/session/delete', { id: r.json.result.contextId, sessionId: other })).status,
    404,
  );
  assert.equal(
    (await post('/api/context/session/delete', { id: r.json.result.contextId, sessionId: sid, kind: 'x' })).status,
    400,
  );
  // 読めない sessions
  const path = join(dir, 'contexts', `${r.json.result.contextId}.md`);
  await writeFile(path, (await readText(path)).replace(/^sessions: .*$/m, 'sessions: 壊れた'));
  assert.equal((await state()).contexts[r.json.result.contextId].sessionsBroken, true);
  assert.equal(
    (await post('/api/context/session', { target: { taskId: now.taskId }, sessionId: other, date: '2026-12-04' }))
      .status,
    422,
  );
  assert.equal(
    (await post('/api/context/session/delete', { id: r.json.result.contextId, sessionId: sid })).status,
    422,
  );
  assert.match(await readText(path), /^sessions: 壊れた$/m);
});

test('server: /api/task は ID の形を確かめ、見つからなければ 404', async () => {
  assert.equal((await fetch(`${BASE}/api/task?id=../x`)).status, 400);
  assert.equal((await fetch(`${BASE}/api/task`)).status, 400);
  assert.equal((await fetch(`${BASE}/api/task?id=zzzzzz`)).status, 404);
  // ID の付いた行を作って引く
  const s = await state();
  const row = s.tasks.find((t: { body: string }) => t.body.startsWith('週次レビュー'));
  const r = await post('/api/context/append', {
    target: { date: s.note.date, line: row.line, original: row.raw },
    title: '背景',
    body: '- 調べた https://example.com/w',
    date: '2026-12-04',
  });
  const res = await fetch(`${BASE}/api/task?id=${r.json.result.taskId}`);
  assert.equal(res.status, 200);
  const d = (await res.json()) as Record<string, any>;
  assert.equal(d.found, 'current');
  assert.equal(d.context.id, r.json.result.contextId);
  assert.ok(d.refLinks.some((l: { url: string }) => l.url === 'https://example.com/w'));
});

test('server: /api/epic/timeline はエピックの対象タスクを進み具合と同じ件数で返す。名前が空なら 400', async () => {
  assert.equal((await fetch(`${BASE}/api/epic/timeline`)).status, 400);
  assert.equal((await fetch(`${BASE}/api/epic/timeline?name=${encodeURIComponent(' ')}`)).status, 400);
  const s = await state();
  const row = s.tasks.find((t: { body: string }) => t.body.startsWith('本を読む'));
  const set = await post('/api/task/epic', { date: s.note.date, line: row.line, original: row.raw, epic: '時系列' });
  assert.equal(set.status, 200);
  const res = await fetch(`${BASE}/api/epic/timeline?name=${encodeURIComponent('時系列')}`);
  assert.equal(res.status, 200);
  const tl = (await res.json()) as Record<string, any>;
  const epics = ((await (await fetch(`${BASE}/api/epics`)).json()) as Record<string, any>).epics;
  const summary = epics.find((e: { name: string }) => e.name === '時系列');
  assert.equal(tl.noteDate, s.note.date);
  assert.equal(tl.tasks.length, summary.total);
  const t = tl.tasks[0];
  assert.equal(t.done, false);
  assert.equal(t.lastDate, s.note.date);
  assert.ok(typeof t.addedDate === 'string');
  // 行の id（重ねて開くときに使う）は、表示中のノートの今の行のもの
  const now = (await state()).tasks.find((x: { epic: string | null }) => x.epic === '時系列');
  assert.equal(t.rowId, now.id);
  // 無いエピックは空
  const none = (await (
    await fetch(`${BASE}/api/epic/timeline?name=${encodeURIComponent('無いエピック')}`)
  ).json()) as Record<string, any>;
  assert.deepEqual(none.tasks, []);
});

test('server: /api/task/status は状態の 1 文字だけを書き換える。列に無い記号は 400、行の不一致は 409', async () => {
  const s = await state();
  const row = s.tasks.find((t: { body: string }) => t.body.startsWith('本を読む'));
  const target = { date: s.note.date, line: row.line, original: row.raw };
  for (const status of ['-', '?', '', 'xx', undefined])
    assert.equal((await post('/api/task/status', { ...target, status })).status, 400);
  let raw = row.raw;
  for (const status of ['/', '>', 'x', ' ']) {
    const r = await post('/api/task/status', { ...target, original: raw, status });
    assert.equal(r.status, 200);
    raw = r.json.tasks.find((t: { line: number }) => t.line === row.line).raw;
    assert.equal(raw, `- [${status}]${row.raw.slice(5)}`);
  }
  const stale = await post('/api/task/status', { ...target, original: `${row.raw} 古い`, status: '/' });
  assert.equal(stale.status, 409);
});

test('server: /api/task/add は epic を渡すとエピックの付いた行を足す。使えない名前は 400 で何も書かない', async () => {
  const s = await state();
  const base = { date: s.note.date, body: 'エピックの小タスク', due: '2026-12-10' };
  for (const epic of ['a]b', 1]) assert.equal((await post('/api/task/add', { ...base, epic })).status, 400);
  assert.equal((await state()).tasks.length, s.tasks.length);
  const r = await post('/api/task/add', { ...base, epic: '小タスクの親' });
  assert.equal(r.status, 200);
  const added = r.json.tasks.filter((t: { epic: string | null }) => t.epic === '小タスクの親');
  assert.equal(added.length, 1);
  assert.equal(
    added[0].raw,
    `- [ ] エピックの小タスク [epic:: 小タスクの親] [due:: 2026-12-10] [id:: ${added[0].taskId}]`,
  );
  // epic が無ければ今までどおり
  const plain = await post('/api/task/add', { date: s.note.date, body: 'エピック無しの追加' });
  assert.equal(plain.status, 200);
  assert.equal(plain.json.tasks.find((t: { body: string }) => t.body === 'エピック無しの追加').epic, null);
});
