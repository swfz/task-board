// Obsidian デイリーノートの Todo を Web で見て操作するローカルサーバー。
// 127.0.0.1 だけに bind し、書き込み系 API は Origin が自分自身のときだけ受け付ける。

import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { homedir } from 'node:os';
import { basename, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { appendContext, attachSession, parseAppendInput, parseSessionAttachInput } from './append.ts';
import type { SessionInput } from './append.ts';
import type { BoardState } from './board.ts';
import { Board, DONE_HISTORY_MAX_DAYS, isBindable } from './board.ts';
import { ContextStore, ID_RE, InvalidLogError, LOG_ID_RE, LogFormatError, newLogEntry } from './context.ts';
import { vaultRoot } from './env.ts';
import { EpicContextStore, EpicExistsError } from './epic-context.ts';
import type { EpicMembers } from './epics.ts';
import { renameEpicEdits, summarizeEpics } from './epics.ts';
import type { EpicTimeline } from './epic-timeline.ts';
import { epicTimeline } from './epic-timeline.ts';
import { findSessionCwd, InvalidSessionError, SessionFormatError, sessionIdOf } from './sessions.ts';
import { HistoryService } from './history.ts';
import { applyLineEdit } from './line-edit.ts';
import { contextToFollow } from './match.ts';
import { taskDetail, taskIdParam } from './task-detail.ts';
import { taskIdGenerator } from './taskid.ts';
import {
  DATE_RE,
  editBodyLine,
  editTagsLine,
  InvalidInputError,
  newTaskLine,
  normalizeEpic,
  normalizeKey,
  setDueLine,
  setEpicLine,
  setStatusLine,
  taskIdOf,
  toggleLine,
  withTaskId,
} from './todo.ts';
import type { BlockRef } from './vault.ts';
import { assertPermutation, ConflictError, NotFoundError, planTaskIds, Vault } from './vault.ts';

const env = process.env;
const CONFIG = {
  vault: vaultRoot(env),
  contextDir: env.TASK_CONTEXT_DIR ?? join(homedir(), '.local/share/task-context'),
  backupDir: env.TASK_BOARD_BACKUP_DIR ?? join(homedir(), 'tmp/task-board'),
  port: Number(env.PORT ?? 48731),
  pollMs: Number(env.POLL_INTERVAL_MS ?? 2000),
  /** Claude Code のトランスクリプトの置き場所（セッションの cwd を補うときに読む） */
  claudeProjectsDir: env.CLAUDE_PROJECTS_DIR ?? join(homedir(), '.claude/projects'),
};
const MAX_BODY_BYTES = 1024 * 1024;

const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));
const OPENAPI_PATH = fileURLToPath(new URL('../openapi.json', import.meta.url));
const STATIC: Record<string, string> = {
  '/': 'index.html',
  '/app.js': 'app.js',
  '/order.js': 'order.js',
  '/due.js': 'due.js',
  '/holiday.js': 'holiday.js',
  '/link.js': 'link.js',
  '/link-icons.js': 'link-icons.js',
  '/session.js': 'session.js',
  '/done.js': 'done.js',
  '/calendar.js': 'calendar.js',
  '/layout.js': 'layout.js',
  '/state.js': 'state.js',
  '/kanban.js': 'kanban.js',
  '/epic-timeline.js': 'epic-timeline.js',
  '/style.css': 'style.css',
  '/favicon.svg': 'favicon.svg',
};
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
};

const vault = new Vault(CONFIG.vault, CONFIG.backupDir);
const store = new ContextStore(CONFIG.contextDir);
const epicStore = new EpicContextStore(CONFIG.contextDir);
const board = new Board(vault, store, basename(vault.root), undefined, epicStore);
const history = new HistoryService(vault);
/** エピックごとの対象タスク（進み具合とタイムラインで共有する）の、状態の version ごとの計算 */
let membersCache: { version: number; p: Promise<Map<string, EpicMembers>> } | null = null;
/** エピックのタイムライン（`/api/epic/timeline`）の、状態の version ごと・エピック名ごとの計算 */
let timelineCache: { version: number; byName: Map<string, Promise<EpicTimeline>> } | null = null;
/** エピックの進み具合（`/api/epics`）の、状態の version ごとの計算 */
let epicsCache: { version: number; p: Promise<{ noteDate: string | null; epics: unknown[] }> } | null = null;
/** 一覧の追加日（`/api/task/added`）の、状態の version ごとの計算 */
let addedCache: { version: number; p: Promise<{ noteDate: string; added: Record<string, unknown> }> } | null = null;

const ALLOWED_HOSTS = new Set([`127.0.0.1:${CONFIG.port}`, `localhost:${CONFIG.port}`]);
const ALLOWED_ORIGINS = new Set([...ALLOWED_HOSTS].map((h) => `http://${h}`));

class HttpError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

interface Reply {
  status: number;
  body: string | Buffer;
  type: string;
}

const json = (body: unknown, status = 200): Reply => ({
  status,
  body: JSON.stringify(body),
  type: 'application/json; charset=utf-8',
});

const str = (v: unknown, label: string): string => {
  if (typeof v !== 'string') throw new HttpError(400, `${label} がありません`);
  return v;
};

interface LineTarget {
  date: string;
  line: number;
  original: string;
}

const lineTarget = (b: Record<string, unknown>): LineTarget => {
  const date = str(b.date, 'date');
  if (!DATE_RE.test(date)) throw new HttpError(400, 'date が不正です');
  const line = b.line;
  if (typeof line !== 'number' || !Number.isInteger(line) || line < 0) throw new HttpError(400, 'line が不正です');
  return { date, line, original: str(b.original, 'original') };
};

const blockRef = (v: unknown, label: string): BlockRef => {
  if (!v || typeof v !== 'object') throw new HttpError(400, `${label} がありません`);
  const b = v as Record<string, unknown>;
  const line = b.line;
  if (typeof line !== 'number' || !Number.isInteger(line) || line < 0)
    throw new HttpError(400, `${label}.line が不正です`);
  const children = b.children;
  if (!Array.isArray(children) || !children.every((c) => typeof c === 'string')) {
    throw new HttpError(400, `${label}.children が不正です`);
  }
  return { line, original: str(b.original, `${label}.original`), children };
};

/**
 * コンテキストの ID。id が無ければ key で既存を探し、それも無ければ initialBody の本文で作る。
 * key で探すのは、今の一覧でどの行にも紐付いていないものだけ（同じ本文の別の行のコンテキストを奪わない）。
 * 新しく作るときは taskId（行の ID）を記録する
 */
const contextFor = async (body: Record<string, unknown>, initialBody = '', taskId?: string): Promise<string> => {
  const id = body.id;
  if (typeof id === 'string' && id !== '') {
    if (!ID_RE.test(id)) throw new HttpError(400, 'id が不正です');
    return id;
  }
  const key = str(body.key, 'key').trim();
  if (!key) throw new HttpError(400, 'key が空です');
  const linked = new Set((board.current()?.tasks ?? []).map((t) => t.contextId).filter((x) => x !== null));
  const exists = (await store.list()).find((c) => c.task === key && !linked.has(c.id));
  return exists ? exists.id : (await store.create(key, initialBody, [], taskId)).id;
};

/**
 * 削除した行に紐付いていたコンテキスト（deleted にするもの）。画面の状態（board.current()）が date のノートのときだけ引く。
 * 日付をまたいだ直後など、別のノートを表示中なら追従させない（key での引き当てもしない。別のノートの行のコンテキストを消さないため）
 */
const contextToDelete = (
  date: string,
  line: number,
  original: string,
  contexts: { id: string; task: string }[],
): string | null => {
  const cur = board.current();
  if (cur?.note?.date !== date) return null;
  return contextToFollow(cur.tasks, line, original, contexts, normalizeKey(original));
};

/** 行の ID を、コンテキストに記録してよい ID として返す（今の一覧でその ID の先頭行のときだけ。重複 ID の 2 行目は null） */
const recordableLineId = (t: LineTarget | null): string | null => {
  const id = t ? taskIdOf(t.original) : null;
  if (!t || !id) return null;
  const first = board.current()?.tasks.find((x) => x.taskId === id);
  return first && first.line === t.line && first.raw === t.original ? id : null;
};

/**
 * 既存のコンテキストに新しく付けた行の ID を記録してよいか。
 * コンテキストが ID を持っていない、または持っている ID の行が今の一覧に無いときだけ（別の行の紐付けを動かさない）
 */
const canRecordTaskId = async (contextId: string): Promise<boolean> => {
  const c = await store.get(contextId);
  if (!c) return false;
  return !c.taskId || !(board.current()?.tasks ?? []).some((t) => t.taskId === c.taskId);
};

/** 使用済みを集めて、続けて採番できる関数を返す（直列キューの中で呼ぶ） */
const idGenerator = () => taskIdGenerator({ vault, store });

/** 行の書き換え（applyLineEdit）に渡すもの。直列キューの中で呼ぶ */
const lineEditDeps = () => ({
  vault,
  store,
  tasks: board.current()?.tasks,
  nextId: async () => (await idGenerator())(),
});

/** task: { date, line, original } があれば対象の行（作業ログ・コンテキストの保存で、行に ID を付けるため。任意） */
/** 入力のエピック名（行の `[epic:: ]` と同じ検証）。空は 400 */
const epicName = (v: unknown): string => {
  const name = normalizeEpic(str(v, 'name'));
  if (!name) throw new HttpError(400, 'エピック名が空です');
  return name;
};

/**
 * 保存先のエピックのコンテキスト。画面が見ていた id があればそれ（名前が変わっていれば 409）、無ければ名前で引き、無ければ作る
 */
const epicContextFor = async (name: string, id: unknown) => {
  if (typeof id === 'string' && id !== '') {
    if (!ID_RE.test(id)) throw new HttpError(400, 'id が不正です');
    const c = await epicStore.get(id);
    if (!c) throw new HttpError(404, 'エピックのコンテキストがありません');
    if (c.name !== name) throw new ConflictError('エピックの名前が変わっています。再読み込みしてください');
    return c;
  }
  return await epicStore.ensure(name);
};

const optionalTarget = (v: unknown): LineTarget | null => {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'object' || Array.isArray(v)) throw new HttpError(400, 'task が不正です');
  const t = lineTarget(v as Record<string, unknown>);
  if (!t.original.startsWith('- [')) throw new HttpError(400, 'original がタスク行ではありません');
  return t;
};

/**
 * 対象の行に ID が無ければ付ける（replaceLine なので、行が変わっていれば 409・バックアップあり）。
 * 新しく付けた ID を返す。もともと ID があれば null（コンテキストへの記録は照合に任せる）
 */
const ensureLineId = async (t: LineTarget | null): Promise<string | null> => {
  if (!t || taskIdOf(t.original) !== null) return null;
  const id = (await idGenerator())();
  await vault.replaceLine(t.date, t.line, t.original, withTaskId(t.original, id));
  return id;
};

/**
 * 全文置換の保存の楽観ロック（任意）。expectedUpdated を渡したときは id も必須で、今の updated と違えば 409。
 * 画面のコンテキストの編集は、編集の元にした版の updated を送る（送らない呼び出しは従来どおり上書き）。
 * 読んだ時点からほか（スキルの追記など）が書き換えていれば上書きしないために使う
 */
const expectedUpdated = (b: Record<string, unknown>): string | null => {
  const v = b.expectedUpdated;
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string' || !v) throw new HttpError(400, 'expectedUpdated が不正です');
  if (typeof b.id !== 'string' || !b.id) throw new HttpError(400, 'expectedUpdated は id と一緒に指定してください');
  return v;
};

const assertUpdated = (current: { updated: string } | null, expected: string | null): void => {
  if (expected === null || !current) return;
  if (current.updated !== expected) {
    throw new ConflictError(
      'コンテキストが読んだ後に更新されています（ほかからの追記など）。最新を読み直してから保存してください',
    );
  }
};

const dueValue = (v: unknown): string | null => {
  if (v === null || v === undefined || v === '') return null;
  const s = str(v, 'due');
  if (!DATE_RE.test(s)) throw new HttpError(400, '期限は YYYY-MM-DD で指定してください');
  return s;
};

/** タグの配列（任意）。無ければ空。要素は文字列だけ */
const tagList = (v: unknown, label: string): string[] => {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || !v.every((x) => typeof x === 'string')) throw new HttpError(400, `${label} が不正です`);
  return v;
};

const readBody = async (req: IncomingMessage): Promise<Record<string, unknown>> => {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'リクエストが大きすぎます');
    chunks.push(chunk as Buffer);
  }
  try {
    const b: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (b && typeof b === 'object' && !Array.isArray(b)) return b as Record<string, unknown>;
  } catch {
    // 下で 400 にする
  }
  throw new HttpError(400, 'JSON が不正です');
};

/** セッションの cwd が空なら、トランスクリプトから補う（キューの外で読むだけ。見つからなければ空のまま） */
const withCwd = async (s: SessionInput): Promise<SessionInput> =>
  s.cwd ? s : { ...s, cwd: await findSessionCwd(CONFIG.claudeProjectsDir, s.id) };

/** 書き込み → 状態の再構築を 1 つの直列処理で行う */
const mutate = (fn: () => Promise<unknown>): Promise<BoardState> =>
  board.run(async () => {
    await fn();
    return await board.rebuild();
  });

/** エピックごとの対象タスク（同じ version への同時のリクエストは計算を共有する。失敗したら次のリクエストで計算し直す） */
const epicMembersOf = (s: BoardState): Promise<Map<string, EpicMembers>> => {
  if (membersCache?.version !== s.version) {
    const p = board.epicMembers(s.note!.date);
    membersCache = { version: s.version, p };
    p.catch(() => {
      if (membersCache?.p === p) membersCache = null;
    });
  }
  return membersCache.p;
};

const handleGet = async (url: URL): Promise<Reply> => {
  if (url.pathname === '/api/state') {
    const v = Number(url.searchParams.get('v') ?? -1);
    // v=-1（初回・409 後の再読み込み）はファイルを読み直してから返す
    const s = v === -1 || !board.current() ? await board.refresh() : board.current()!;
    return v === s.version ? json({ version: s.version, unchanged: true }) : json(s);
  }
  if (url.pathname === '/api/task') {
    // タスク 1 件の内容（ID で引く）。表示中のノートに無ければ過去のノートを遡る
    const id = taskIdParam(url.searchParams.get('id'));
    const s = board.current() ?? (await board.refresh());
    return json(await taskDetail({ state: s, history, vault, store, epicStore }, id));
  }
  if (url.pathname === '/api/task/history') {
    const key = str(url.searchParams.get('key'), 'key');
    const taskId = url.searchParams.get('taskId') || null;
    const s = board.current() ?? (await board.refresh());
    if (!s.note) throw new NotFoundError('表示できるデイリーノートがありません');
    // 一覧の再構築とは別に、選んだタスクの分だけ計算する（直列キューに入れない）
    return json(await history.get(key, s.note.date, taskId));
  }
  if (url.pathname === '/api/task/added') {
    // 一覧に出す、各行の追加日。画面は状態の version が進んだときだけ取り直す（ポーリングごとには取らない）
    const s = board.current() ?? (await board.refresh());
    if (!s.note) return json({ noteDate: null, added: {} });
    // 同じ version への同時のリクエストは 1 回の計算を共有する
    if (addedCache?.version !== s.version) {
      const p = history.addedDates(s.tasks, s.note.date).then((added) => ({ noteDate: s.note!.date, added }));
      addedCache = { version: s.version, p };
      p.catch(() => {
        if (addedCache?.p === p) addedCache = null;
      });
    }
    return json(await addedCache.p);
  }
  if (url.pathname === '/api/epics') {
    // エピックごとの進み具合。画面は状態の version が進んだときだけ取り直す。同じ version への同時のリクエストは計算を共有する
    const s = board.current() ?? (await board.refresh());
    if (!s.note) return json({ noteDate: null, epics: [] });
    if (epicsCache?.version !== s.version) {
      const p = epicMembersOf(s).then((m) => ({ noteDate: s.note!.date, epics: summarizeEpics(m) }));
      epicsCache = { version: s.version, p };
      p.catch(() => {
        if (epicsCache?.p === p) epicsCache = null;
      });
    }
    return json(await epicsCache.p);
  }
  if (url.pathname === '/api/epic/timeline') {
    // エピックの各タスクの追加日〜完了日と、変化・作業ログ・セッションの日付（エピックの詳細のタイムライン）。
    // 画面はエピックの詳細を開いている間、状態の version が進んだときだけ取り直す。同じ version・同じ名前への同時のリクエストは計算を共有する
    const name = epicName(url.searchParams.get('name'));
    const s = board.current() ?? (await board.refresh());
    if (!s.note) return json({ name, noteDate: null, tasks: [] });
    if (timelineCache?.version !== s.version) timelineCache = { version: s.version, byName: new Map() };
    const cache = timelineCache;
    let p = cache.byName.get(name);
    if (!p) {
      const created = epicMembersOf(s).then((members) => epicTimeline({ state: s, history, members }, name));
      cache.byName.set(name, created);
      created.catch(() => cache.byName.get(name) === created && cache.byName.delete(name));
      p = created;
    }
    return json(await p);
  }
  if (url.pathname === '/api/done') {
    // 完了の推移。days は 7〜DONE_HISTORY_MAX_DAYS 日（範囲外は丸める）
    const days = Math.min(
      DONE_HISTORY_MAX_DAYS,
      Math.max(7, Math.floor(Number(url.searchParams.get('days') ?? 91) || 7)),
    );
    return json(await board.doneHistory(days));
  }
  if (url.pathname === '/api/openapi.json') {
    // API の定義（手書きの OpenAPI 3.1）。スキルなどの外部の呼び出し側が読む
    return { status: 200, body: await readFile(OPENAPI_PATH), type: 'application/json; charset=utf-8' };
  }
  if (url.pathname === '/api/note') {
    const rel = str(url.searchParams.get('path'), 'path');
    return json({ path: rel, content: await vault.readVaultNote(rel) });
  }
  throw new HttpError(404, 'not found');
};

const handlePost = async (path: string, body: Record<string, unknown>): Promise<Reply> => {
  switch (path) {
    case '/api/task/toggle': {
      const t = lineTarget(body);
      const next = toggleLine(t.original, body.checked === true);
      return json(await mutate(() => vault.replaceLine(t.date, t.line, t.original, next)));
    }
    case '/api/task/status': {
      const t = lineTarget(body);
      const next = setStatusLine(t.original, str(body.status, 'status'));
      return json(await mutate(() => vault.replaceLine(t.date, t.line, t.original, next)));
    }
    case '/api/task/body': {
      const t = lineTarget(body);
      const text = str(body.body, 'body');
      // 入力の検証はキューに入る前に行う（400）
      editBodyLine(t.original, text);
      return json(
        await mutate(async () => {
          // 行に ID が無ければ、本文の編集と同時に付ける。ノートの書き込みが成功してから、
          // 紐付いていたコンテキストの task（と新しく付けた ID）を更新する（line-edit.ts）
          await applyLineEdit(lineEditDeps(), t, (newId) => editBodyLine(t.original, text, newId));
        }),
      );
    }
    case '/api/task/due': {
      const t = lineTarget(body);
      const due = dueValue(body.due);
      setDueLine(t.original, due);
      return json(
        await mutate(async () => {
          // 行に ID が無ければ、期限の変更と同時に付ける
          const newId = taskIdOf(t.original) === null ? (await idGenerator())() : undefined;
          await vault.replaceLine(t.date, t.line, t.original, setDueLine(t.original, due, newId));
          if (!newId) return;
          const key = normalizeKey(t.original);
          const linkedId = contextToFollow(board.current()?.tasks, t.line, t.original, await store.list(), key);
          if (linkedId) await store.update(linkedId, { taskId: newId }, false);
        }),
      );
    }
    case '/api/task/epic': {
      const t = lineTarget(body);
      const epic = body.epic === null || body.epic === undefined ? null : str(body.epic, 'epic');
      // 入力の検証はキューに入る前に行う（400）
      setEpicLine(t.original, epic);
      return json(
        await mutate(async () => {
          // エピックは照合キーに入らないので、キーは変わらない。行に ID が無ければ、期限と同じく同時に付ける
          await applyLineEdit(lineEditDeps(), t, (newId) => setEpicLine(t.original, epic, newId));
        }),
      );
    }
    case '/api/task/tags': {
      const t = lineTarget(body);
      const add = tagList(body.add, 'add');
      const remove = tagList(body.remove, 'remove');
      if (add.length === 0 && remove.length === 0) throw new HttpError(400, 'add か remove を指定してください');
      // 入力の検証はキューに入る前に行う（400）
      editTagsLine(t.original, add, remove);
      return json(
        await mutate(async () => {
          // タグが変わると照合キーも変わる。行に ID が無ければ同時に付け、紐付いていたコンテキストを追従させる
          await applyLineEdit(lineEditDeps(), t, (newId) => editTagsLine(t.original, add, remove, newId));
        }),
      );
    }
    case '/api/task/delete': {
      const t = lineTarget(body);
      const children = body.children;
      if (!Array.isArray(children) || !children.every((c) => typeof c === 'string')) {
        throw new HttpError(400, 'children が不正です');
      }
      return json(
        await mutate(async () => {
          // 消す前に、この行に紐付いていたコンテキストを画面の状態から引く（表示中のノートが違えば引かない）
          const linkedId = contextToDelete(t.date, t.line, t.original, await store.list());
          await vault.deleteTask(t.date, t.line, t.original, children);
          // コンテキストのファイルは消さず、未紐付けに出さないよう deleted にする（同じ本文の行が残っていれば照合で active に戻る）
          if (linkedId) await store.update(linkedId, { status: 'deleted' }, false);
        }),
      );
    }
    case '/api/task/delete-many': {
      // 複数選択したタスクをまとめて消す。blocks は消すブロックだけ（画面で見た行番号・全文・サブ項目）
      const date = str(body.date, 'date');
      if (!DATE_RE.test(date)) throw new HttpError(400, 'date が不正です');
      if (!Array.isArray(body.blocks)) throw new HttpError(400, 'blocks がありません');
      const blocks = body.blocks.map((b, i) => blockRef(b, `blocks[${i}]`));
      // 空・重複・ノートのブロック数より多い指定は vault 側で 400。ここでは表示中の全タスク数を上限にする（キューに入る前に弾く）
      if (blocks.length > (board.current()?.tasks.length ?? 0)) throw new HttpError(400, '消すタスクが多すぎます');
      return json(
        await mutate(async () => {
          // 消す前に、各行に紐付いていたコンテキストを画面の状態から引く（同じコンテキストは 1 回だけ。表示中のノートが違えば引かない）
          const contexts = await store.list();
          const linked = new Set<string>();
          for (const b of blocks) {
            const id = contextToDelete(date, b.line, b.original, contexts);
            if (id) linked.add(id);
          }
          await vault.deleteTasks(date, blocks);
          // 単体の削除と同じく、ファイルは消さずに deleted にする（ノートの書き込みが成功した後だけ）
          for (const id of linked) await store.update(id, { status: 'deleted' }, false);
        }),
      );
    }
    case '/api/task/add': {
      const date = str(body.date, 'date');
      if (!DATE_RE.test(date)) throw new HttpError(400, 'date が不正です');
      const text = str(body.body, 'body');
      const due = dueValue(body.due);
      const epic = body.epic === null || body.epic === undefined ? null : str(body.epic, 'epic');
      // 入力の検証はキューに入る前に行う（400）
      newTaskLine(text, due, undefined, epic);
      return json(
        await mutate(async () => {
          const line = newTaskLine(text, due, (await idGenerator())(), epic);
          await vault.insertTask(date, line);
        }),
      );
    }
    case '/api/task/assign-ids': {
      // 表示中のノートの、ID の無いタスクにまとめて ID を付ける。blocks は画面で見ていた全ブロック（reorder と同じ照合）
      const date = str(body.date, 'date');
      if (!DATE_RE.test(date)) throw new HttpError(400, 'date が不正です');
      if (!Array.isArray(body.blocks)) throw new HttpError(400, 'blocks がありません');
      const blocks = body.blocks.map((b, i) => blockRef(b, `blocks[${i}]`));
      return json(
        await mutate(async () => {
          const plan = planTaskIds(blocks, () => true, await idGenerator());
          await vault.applyTaskIds(date, blocks, plan);
        }),
      );
    }
    case '/api/context': {
      const text = str(body.body, 'body');
      const target = optionalTarget(body.task);
      const expected = expectedUpdated(body);
      return json(
        await mutate(async () => {
          // 楽観ロックは行に ID を付ける前に確かめる（409 なら何も書かない）
          if (expected !== null) {
            if (!ID_RE.test(body.id as string)) throw new HttpError(400, 'id が不正です');
            assertUpdated(await store.get(body.id as string), expected);
          }
          // 対象の行に ID が無ければ付ける（行が変わっていれば 409 で、コンテキストも書かない）
          const lineId = recordableLineId(target);
          // コンテキストの無いタスクとして（key で）保存しようとしたが、その行の ID のコンテキストが既にある
          // （読んだ後に /api/context/append などが作った）。key で別に作ると画面の内容が未紐付けに回るので 409
          if (typeof body.id !== 'string' || body.id === '') {
            if (lineId && (await store.list()).some((c) => c.taskId === lineId)) {
              throw new ConflictError(
                'このタスクのコンテキストが読んだ後に作られています（ほかからの追記など）。最新を読み直してから保存してください',
              );
            }
          }
          const newId = await ensureLineId(target);
          const id = await contextFor(body, text, newId ?? lineId ?? undefined);
          const record = !!newId && (await canRecordTaskId(id));
          const patch = { body: text, ...(record ? { taskId: newId! } : {}) };
          if (!(await store.update(id, patch))) throw new HttpError(404, 'コンテキストがありません');
        }),
      );
    }
    case '/api/context/append': {
      // 節の追記。入力の検証はキューに入る前に行う（400）。応答は追記の結果だけ（状態は次のポーリングで画面に届く）
      const parsed = parseAppendInput(body);
      const input = parsed.session ? { ...parsed, session: await withCwd(parsed.session) } : parsed;
      const result = await board.run(async () => {
        // 書く直前の一覧で対象を解決する（画面が見ていた状態ではなく、ファイルを読み直した状態）
        const state = await board.rebuild();
        const r = await appendContext(
          { vault, store, epicStore, state, nextId: async () => (await idGenerator())() },
          input,
        );
        await board.rebuild();
        return r;
      });
      return json({ result });
    }
    case '/api/context/session': {
      // Claude Code のセッションを紐づける（同じ ID は 1 件にまとめる）。コンテキストが無ければ追記と同じ規則で作る。
      // 応答は状態と、紐づけの結果（result）
      const parsed = parseSessionAttachInput(body);
      const input = { ...parsed, session: await withCwd(parsed.session) };
      let result: unknown;
      const s = await board.run(async () => {
        const state = await board.rebuild();
        result = await attachSession(
          { vault, store, epicStore, state, nextId: async () => (await idGenerator())() },
          input,
        );
        return await board.rebuild();
      });
      return json({ ...s, result });
    }
    case '/api/context/session/delete': {
      const id = str(body.id, 'id');
      if (!ID_RE.test(id)) throw new HttpError(400, 'id が不正です');
      const sessionId = sessionIdOf(body.sessionId);
      const kind = body.kind ?? 'task';
      if (kind !== 'task' && kind !== 'epic') throw new HttpError(400, 'kind は task か epic で指定してください');
      return json(
        await mutate(async () => {
          const removed =
            kind === 'epic' ? await epicStore.removeSession(id, sessionId) : await store.removeSession(id, sessionId);
          if (!removed) throw new HttpError(404, 'セッションがありません');
        }),
      );
    }
    case '/api/task/move': {
      const date = str(body.date, 'date');
      if (!DATE_RE.test(date)) throw new HttpError(400, 'date が不正です');
      const direction = body.direction;
      if (direction !== 'up' && direction !== 'down') throw new HttpError(400, 'direction が不正です');
      const task = blockRef(body.task, 'task');
      const neighbor = blockRef(body.neighbor, 'neighbor');
      return json(await mutate(() => vault.moveTask(date, direction, task, neighbor)));
    }
    case '/api/task/reorder': {
      // blocks は画面で見ていた全ブロック（並び順のまま）、order[k] は新しい並びの k 番目に置く元のブロックの添字
      const date = str(body.date, 'date');
      if (!DATE_RE.test(date)) throw new HttpError(400, 'date が不正です');
      if (!Array.isArray(body.blocks)) throw new HttpError(400, 'blocks がありません');
      const blocks = body.blocks.map((b, i) => blockRef(b, `blocks[${i}]`));
      if (!Array.isArray(body.order)) throw new HttpError(400, 'order がありません');
      const order = body.order as unknown[];
      assertPermutation(order, blocks.length);
      return json(await mutate(() => vault.reorderTasks(date, blocks, order as number[])));
    }
    case '/api/epic/context': {
      // エピックの背景・目的を保存する。コンテキストが無ければ作る（初めて保存したときに作る）
      const name = epicName(body.name);
      const text = str(body.body, 'body');
      const expected = expectedUpdated(body);
      return json(
        await mutate(async () => {
          const c = await epicContextFor(name, body.id);
          assertUpdated(c, expected);
          await epicStore.update(c.id, { body: text });
        }),
      );
    }
    case '/api/epic/log': {
      const name = epicName(body.name);
      const entry = newLogEntry(str(body.date, 'date'), str(body.text, 'text'));
      return json(
        await mutate(async () => {
          const c = await epicContextFor(name, body.id);
          await epicStore.addLog(c.id, entry);
        }),
      );
    }
    case '/api/epic/log/delete': {
      const id = str(body.id, 'id');
      if (!ID_RE.test(id)) throw new HttpError(400, 'id が不正です');
      const logId = str(body.logId, 'logId');
      if (!LOG_ID_RE.test(logId)) throw new HttpError(400, 'logId が不正です');
      return json(
        await mutate(async () => {
          if (!(await epicStore.removeLog(id, logId))) throw new HttpError(404, '作業ログがありません');
        }),
      );
    }
    case '/api/epic/rename': {
      // エピックの名前を変える。表示中のノートの `[epic:: 旧]` の行をすべて `[epic:: 新]` に書き換え（1 回の書き込み・バックアップあり）、
      // エピックのコンテキストの名前も変えて、旧い名前を以前の名前に残す（過去のノートの旧い名前の行も同じエピックとして数えるため）
      const from = epicName(body.name);
      const to = epicName(body.to);
      const date = str(body.date, 'date');
      if (!DATE_RE.test(date)) throw new HttpError(400, 'date が不正です');
      if (from === to) throw new HttpError(400, '同じ名前です');
      return json(
        await mutate(async () => {
          if (board.current()?.note?.date !== date)
            throw new ConflictError('表示中のノートが変わりました。再読み込みしてください');
          // 先にコンテキストの衝突を確かめる（ノートを書いてからコンテキストの変更に失敗しないように）
          if (await epicStore.getByName(to)) {
            throw new EpicExistsError(
              `「${to}」のエピックにはすでに背景や作業ログがあるため、この名前には変えられません`,
            );
          }
          const note = await vault.readNote(date);
          const edits = renameEpicEdits(note.lines, from, to);
          if (edits.length) await vault.rewriteTaskLines(date, note.content, edits);
          await epicStore.rename(from, to);
        }),
      );
    }
    case '/api/context/log': {
      // 本文の検証はコンテキストを作る前に行う（不正な入力で空のコンテキストを作らない）
      const entry = newLogEntry(str(body.date, 'date'), str(body.text, 'text'));
      const target = optionalTarget(body.task);
      return json(
        await mutate(async () => {
          const lineId = recordableLineId(target);
          const newId = await ensureLineId(target);
          const id = await contextFor(body, '', newId ?? lineId ?? undefined);
          if (newId && (await canRecordTaskId(id))) await store.update(id, { taskId: newId }, false);
          if (!(await store.addLog(id, entry))) throw new HttpError(404, 'コンテキストがありません');
        }),
      );
    }
    case '/api/context/log/delete': {
      const id = str(body.id, 'id');
      if (!ID_RE.test(id)) throw new HttpError(400, 'id が不正です');
      const logId = str(body.logId, 'logId');
      if (!LOG_ID_RE.test(logId)) throw new HttpError(400, 'logId が不正です');
      return json(
        await mutate(async () => {
          if (!(await store.removeLog(id, logId))) throw new HttpError(404, '作業ログがありません');
        }),
      );
    }
    case '/api/context/discard': {
      // 未紐付けのコンテキストを片付ける。ファイルは消さずに deleted にする（一覧に出さない。同じ本文の行が戻れば照合で active に戻る）
      const id = str(body.id, 'id');
      if (!ID_RE.test(id)) throw new HttpError(400, 'id が不正です');
      return json(
        await mutate(async () => {
          if (!board.current()?.orphans.some((o) => o.id === id)) {
            throw new ConflictError('未紐付けのコンテキストではありません。再読み込みしてください');
          }
          if (!(await store.update(id, { status: 'deleted' }, false)))
            throw new HttpError(404, 'コンテキストがありません');
        }),
      );
    }
    case '/api/context/rebind': {
      const id = str(body.id, 'id');
      if (!ID_RE.test(id)) throw new HttpError(400, 'id が不正です');
      const taskId = str(body.taskId, 'taskId');
      return json(
        await mutate(async () => {
          const target = board.current()?.tasks.find((t) => t.id === taskId);
          if (!target) throw new ConflictError('紐付け先のタスクが見つかりません。再読み込みしてください');
          if (target.contextId && target.contextId !== id) {
            throw new ConflictError('紐付け先のタスクには別のコンテキストがあります');
          }
          // 照合は「その ID の先頭行」か「同じキーの先頭行」に付くので、それ以外の行は選べない
          const tasks = board.current()?.tasks ?? [];
          if (!isBindable(tasks, target)) {
            throw new HttpError(400, '同じ本文の行が複数あるため、先頭の行にしか紐付けられません');
          }
          // 行の ID はその ID の先頭行のときだけ記録する（重複 ID の 2 行目を記録すると先頭行へ付け替わる）
          const byId = !!target.taskId && tasks.find((t) => t.taskId === target.taskId) === target;
          if (
            !(await store.update(id, { task: target.key, taskId: byId ? target.taskId! : undefined, status: 'active' }))
          ) {
            throw new HttpError(404, 'コンテキストがありません');
          }
        }),
      );
    }
  }
  throw new HttpError(404, 'not found');
};

const serveStatic = async (path: string): Promise<Reply> => {
  const file = STATIC[path];
  if (!file) throw new HttpError(404, 'not found');
  return {
    status: 200,
    body: await readFile(join(PUBLIC_DIR, file)),
    type: MIME[extname(file)] ?? 'application/octet-stream',
  };
};

const route = async (req: IncomingMessage): Promise<Reply> => {
  // DNS rebinding 対策として Host も確認する
  if (!ALLOWED_HOSTS.has(req.headers.host ?? '')) throw new HttpError(403, 'Host が許可されていません');
  const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
  const isApi = url.pathname.startsWith('/api/');
  if (req.method === 'GET') return isApi ? await handleGet(url) : await serveStatic(url.pathname);
  if (req.method !== 'POST' || !isApi) throw new HttpError(405, 'method not allowed');
  const origin = req.headers.origin;
  if (!origin || !ALLOWED_ORIGINS.has(origin)) throw new HttpError(403, 'Origin が許可されていません');
  if (!(req.headers['content-type'] ?? '').startsWith('application/json')) {
    throw new HttpError(415, 'application/json で送ってください');
  }
  return await handlePost(url.pathname, await readBody(req));
};

const toReply = (e: unknown): Reply => {
  if (e instanceof HttpError) return json({ error: e.message }, e.status);
  if (e instanceof ConflictError) return json({ error: e.message, conflict: true }, 409);
  if (e instanceof InvalidInputError || e instanceof InvalidLogError || e instanceof InvalidSessionError)
    return json({ error: e.message }, 400);
  if (e instanceof EpicExistsError) return json({ error: e.message }, 409);
  if (e instanceof LogFormatError || e instanceof SessionFormatError) return json({ error: e.message }, 422);
  if (e instanceof NotFoundError) return json({ error: e.message }, 404);
  console.error('[task-board]', e);
  return json({ error: '内部エラー' }, 500);
};

const handler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
  let reply: Reply;
  try {
    reply = await route(req);
  } catch (e) {
    reply = toReply(e);
  }
  res.writeHead(reply.status, {
    'content-type': reply.type,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(reply.body);
};

const poll = async (): Promise<void> => {
  try {
    await board.refresh();
  } catch (e) {
    console.error('[task-board] poll', e);
  }
  setTimeout(poll, CONFIG.pollMs);
};

console.log(`[task-board] vault=${vault.root}`);
console.log(`[task-board] context=${CONFIG.contextDir} backup=${CONFIG.backupDir}`);
await poll();
createServer((req, res) => void handler(req, res)).listen(CONFIG.port, '127.0.0.1', () => {
  console.log(`[task-board] http://127.0.0.1:${CONFIG.port}/`);
  // 採番で読む全デイリーノートのキャッシュを裏で温める（最初の追加の待ちを短くする）。
  // 初回の表示（poll）が済んでから始め、待たない。失敗してもログだけ残す
  const t = performance.now();
  vault
    .warmTaskIds()
    .then(() => console.log(`[task-board] warmed task ids in ${Math.round(performance.now() - t)}ms`))
    .catch((e) => console.error('[task-board] warm task ids', e));
});
