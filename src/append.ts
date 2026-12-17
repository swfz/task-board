// コンテキストへの節の追記（POST /api/context/append）。会話で得た背景・調査結果を、既存の本文を変えずに足す。
// 全文置換（/api/context）と違い、サーバーが今の本文を読んで末尾に足すので、呼び出し側が本文を持ち回らない。
// server.ts は import した時点でサーバーを起動するので、テストから呼べるようにここへ切り出している。

import { createHash } from 'node:crypto';
import type { ContextStore, WorkLogEntry } from './context.ts';
import { LogFormatError, newLogEntry } from './context.ts';
import type { EpicContextStore } from './epic-context.ts';
import type { ClaudeSession } from './sessions.ts';
import { InvalidSessionError, mergeSession, SessionFormatError, sessionInput } from './sessions.ts';
import { DATE_RE, InvalidInputError, normalizeEpic, taskIdOf, withTaskId } from './todo.ts';
import type { Vault } from './vault.ts';
import { ConflictError, NotFoundError } from './vault.ts';

/** 追記先。行の ID・行（ファイル名 + 行番号 + 元の行の全文）・エピック名のどれか */
export type AppendTarget =
  | { kind: 'taskId'; taskId: string }
  | { kind: 'line'; date: string; line: number; original: string }
  | { kind: 'epic'; epic: string; createEpic: boolean };

export interface AppendInput {
  target: AppendTarget;
  title: string;
  /** 節の本文（前後の改行は除く） */
  body: string;
  /** 見出しと作業ログの日付（YYYY-MM-DD） */
  date: string;
  source: string | null;
  /** 作業ログの文。null なら残さない */
  log: string | null;
  /** log を明示したか（省略時の既定文は、本文を追記したときだけ残す） */
  logExplicit: boolean;
  /** 同時に紐づける Claude Code のセッション（任意）。cwd が空なら、サーバーがトランスクリプトから補う */
  session: SessionInput | null;
}

/** 紐づけるセッションの入力（検証済み） */
export interface SessionInput {
  id: string;
  cwd: string;
  note: string;
}

export interface AppendResult {
  kind: 'task' | 'epic';
  contextId: string;
  taskId?: string;
  /** 本文に節を足したか（同じ marker が既にあれば false） */
  appended: boolean;
  logAdded: boolean;
  marker: string;
  /** session を指定したとき、紐づけたセッション ID（既に紐づいていても返す） */
  sessionId?: string;
}

/** 追記先の解決に使う、今の一覧（board の状態）の一部 */
export interface AppendState {
  note: { date: string } | null;
  tasks: {
    line: number;
    raw: string;
    key: string;
    taskId: string | null;
    epic: string | null;
    duplicateId: boolean;
    contextId: string | null;
  }[];
}

export interface AppendDeps {
  vault: Vault;
  store: ContextStore;
  epicStore: EpicContextStore;
  /** 直列キューの中で読み直した状態 */
  state: AppendState;
  /** 新しい行 ID を 1 つ採る（直列キューの中で呼ぶ） */
  nextId: () => Promise<string>;
}

const MARKER_PREFIX = '<!-- task-context:';

/** 節の印。見出しと本文から決まる（日付・出典は含めない）。同じ内容の再実行を見分ける */
export const contextMarker = (title: string, body: string): string =>
  createHash('sha1').update(`${title}\n${body}`, 'utf8').digest('hex').slice(0, 10);

export const markerComment = (marker: string): string => `${MARKER_PREFIX}${marker} -->`;

/** 追記する節（末尾は改行 1 つ） */
export const buildSection = (input: Pick<AppendInput, 'title' | 'body' | 'date' | 'source'>, marker: string): string =>
  `${[markerComment(marker), `## ${input.title}（${input.date}）`, input.body, ...(input.source ? [`- 出典: ${input.source}`] : [])].join('\n')}\n`;

/** 今の本文は 1 文字も変えず、空行を挟んで節を足す */
export const appendSection = (current: string, section: string): string => {
  if (current === '') return section;
  if (current.endsWith('\n\n')) return current + section;
  if (current.endsWith('\n')) return `${current}\n${section}`;
  return `${current}\n\n${section}`;
};

const oneLine = (v: unknown, label: string, max: number): string => {
  if (typeof v !== 'string') throw new InvalidInputError(`${label} がありません`);
  if (/[\r\n]/.test(v)) throw new InvalidInputError(`${label} に改行は使えません`);
  const s = v.trim();
  if (!s) throw new InvalidInputError(`${label} が空です`);
  if (s.length > max) throw new InvalidInputError(`${label} は ${max} 文字までにしてください`);
  return s;
};

const parseTarget = (v: unknown): AppendTarget => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new InvalidInputError('target がありません');
  const t = v as Record<string, unknown>;
  const kinds = ['taskId', 'line', 'epic'].filter((k) => t[k] !== undefined);
  if (kinds.length !== 1)
    throw new InvalidInputError('target には taskId・{ date, line, original }・epic のどれか 1 つを指定してください');
  if (t.taskId !== undefined) {
    if (typeof t.taskId !== 'string' || !t.taskId) throw new InvalidInputError('target.taskId が不正です');
    return { kind: 'taskId', taskId: t.taskId };
  }
  if (t.line !== undefined) {
    const { date, line, original } = t;
    if (typeof date !== 'string' || !DATE_RE.test(date)) throw new InvalidInputError('target.date が不正です');
    if (typeof line !== 'number' || !Number.isInteger(line) || line < 0)
      throw new InvalidInputError('target.line が不正です');
    if (typeof original !== 'string' || !original.startsWith('- ['))
      throw new InvalidInputError('target.original がタスク行ではありません');
    return { kind: 'line', date, line, original };
  }
  if (typeof t.epic !== 'string') throw new InvalidInputError('target.epic が不正です');
  const epic = normalizeEpic(t.epic);
  if (!epic) throw new InvalidInputError('エピック名が空です');
  if (t.createEpic !== undefined && typeof t.createEpic !== 'boolean')
    throw new InvalidInputError('target.createEpic が不正です');
  return { kind: 'epic', epic, createEpic: t.createEpic === true };
};

/** リクエストの検証（書き込みの前に 400 にする） */
export const parseAppendInput = (b: Record<string, unknown>): AppendInput => {
  const target = parseTarget(b.target);
  const title = oneLine(b.title, 'title', 200);
  if (typeof b.body !== 'string') throw new InvalidInputError('body がありません');
  const body = b.body.replace(/^(\r?\n)+|(\r?\n)+$/g, '');
  if (!body.trim()) throw new InvalidInputError('body が空です');
  const date = b.date;
  if (typeof date !== 'string' || !DATE_RE.test(date))
    throw new InvalidInputError('date は YYYY-MM-DD で指定してください');
  const source = b.source === undefined || b.source === null ? null : oneLine(b.source, 'source', 2000);
  let log: string | null;
  if (b.log === null) log = null;
  else if (b.log === undefined) log = `${title}を登録`;
  else log = oneLine(b.log, 'log', 500);
  // 作業ログの検証（改行・空）は newLogEntry と同じ。ここで通しておけば、本文を書いた後にログで 400 にならない
  if (log !== null) newLogEntry(date, log);
  return {
    target,
    title,
    body,
    date,
    source,
    log,
    logExplicit: b.log !== undefined && b.log !== null,
    session: optionalSession(b.session),
  };
};

/** session（任意）の検証。`{ id, cwd?, note? }` */
const optionalSession = (v: unknown): SessionInput | null => {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'object' || Array.isArray(v)) throw new InvalidInputError('session が不正です');
  const o = v as Record<string, unknown>;
  try {
    return sessionInput({ id: o.id, cwd: o.cwd, note: o.note });
  } catch (e) {
    if (e instanceof InvalidSessionError) throw new InvalidInputError(`session.${e.message}`);
    throw e;
  }
};

/** セッションの紐づけ（POST /api/context/session）の入力 */
export interface SessionAttachInput {
  target: AppendTarget;
  session: SessionInput;
  date: string;
}

/** リクエストの検証（書き込みの前に 400 にする） */
export const parseSessionAttachInput = (b: Record<string, unknown>): SessionAttachInput => {
  const target = parseTarget(b.target);
  const date = b.date;
  if (typeof date !== 'string' || !DATE_RE.test(date))
    throw new InvalidInputError('date は YYYY-MM-DD で指定してください');
  let session: SessionInput;
  try {
    session = sessionInput({ id: b.sessionId, cwd: b.cwd, note: b.note });
  } catch (e) {
    if (e instanceof InvalidSessionError) throw new InvalidInputError(e.message);
    throw e;
  }
  return { target, session, date };
};

/** 今のセッション一覧に足した一覧（変わらなければ元の配列）。読めない sessions には書かない */
const withSession = (
  c: { id: string; sessions?: ClaudeSession[]; sessionsRaw?: string },
  session: SessionInput | null,
  date: string,
): ClaudeSession[] | undefined => {
  if (!session) return c.sessions;
  if (c.sessionsRaw !== undefined) throw new SessionFormatError(c.id);
  return mergeSession(c.sessions ?? [], session, date);
};

const hasLog = (log: WorkLogEntry[], date: string, text: string): boolean =>
  log.some((e) => e.date === date && e.text === text);

/** 追記の本体。直列キューの中で呼ぶ */
export const appendContext = async (deps: AppendDeps, input: AppendInput): Promise<AppendResult> => {
  const marker = contextMarker(input.title, input.body);
  const section = buildSection(input, marker);
  if (input.target.kind === 'epic') return await appendEpic(deps, input, input.target, marker, section);
  return await appendTask(deps, input, input.target, marker, section);
};

/** 本文と作業ログの書き込み計画（どちらも、既にあれば足さない） */
const plan = (input: AppendInput, marker: string, body: string, log: WorkLogEntry[]) => {
  const appended = !body.includes(markerComment(marker));
  const wantLog = input.log !== null && (appended || input.logExplicit) && !hasLog(log, input.date, input.log);
  return { appended, wantLog };
};

const appendTask = async (
  deps: AppendDeps,
  input: AppendInput,
  target: Exclude<AppendTarget, { kind: 'epic' }>,
  marker: string,
  section: string,
): Promise<AppendResult> => {
  const { store } = deps;
  const row = resolveRow(deps.state, target);
  const sessionId = input.session ? { sessionId: input.session.id } : {};

  if (row.contextId) {
    const c = await store.get(row.contextId);
    if (!c) throw new ConflictError('コンテキストが見つかりません。状態を取り直してください');
    const { appended, wantLog } = plan(input, marker, c.body, c.log);
    // 本文を書いた後にログ・セッションで失敗しないよう、読めない log・sessions は先に断る
    if (wantLog && c.logRaw !== undefined) throw new LogFormatError(c.id);
    const sessions = withSession(c, input.session, input.date);
    // ID の無い行は、行の指定で何か書くときだけ付ける（行の照合で 409 になれば何も書かない）
    const newId = target.kind === 'line' && (appended || wantLog) ? await ensureLineId(deps, target) : null;
    const log = wantLog ? [...c.log, newLogEntry(input.date, input.log!)] : c.log;
    const patch = {
      ...(appended ? { body: appendSection(c.body, section) } : {}),
      ...(wantLog ? { log } : {}),
      ...(newId && !c.taskId ? { taskId: newId } : {}),
      ...(sessions !== c.sessions ? { sessions } : {}),
    };
    if (Object.keys(patch).length) await store.update(c.id, patch);
    return {
      kind: 'task',
      contextId: c.id,
      taskId: newId ?? row.taskId ?? undefined,
      appended,
      logAdded: wantLog,
      marker,
      ...sessionId,
    };
  }

  // コンテキストの無いタスク: 本文（キー）で既存のものを探さず、行の ID 付きで新しく作る。
  // 同じ本文の、どの行にも紐付いていないコンテキストを拾って上書きしないため（照合は ID を優先するので、作ったものはこの行に付く）
  const taskId = row.taskId ?? (target.kind === 'line' ? await ensureLineId(deps, target) : null);
  if (!taskId) throw new ConflictError('行の ID がありません。状態を取り直してください');
  const log = input.log !== null ? [newLogEntry(input.date, input.log)] : [];
  const sessions = input.session ? mergeSession([], input.session, input.date) : [];
  const c = await store.create(row.key, section, log, taskId, sessions);
  return { kind: 'task', contextId: c.id, taskId, appended: true, logAdded: log.length > 0, marker, ...sessionId };
};

/** 行の指定を、書く直前の一覧の行に解決する（無い・変わった・ID が重複なら 404 / 409） */
const resolveRow = (
  state: AppendState,
  target: Exclude<AppendTarget, { kind: 'epic' }>,
): AppendState['tasks'][number] => {
  if (!state.note) throw new NotFoundError('表示できるデイリーノートがありません');
  let row: AppendState['tasks'][number] | undefined;
  if (target.kind === 'taskId') {
    row = state.tasks.find((t) => t.taskId === target.taskId);
    if (!row) throw new NotFoundError(`ID ${target.taskId} のタスクが表示中のノートにありません`);
  } else {
    if (target.date !== state.note.date)
      throw new ConflictError('表示中のノートが変わりました。状態を取り直してください');
    row = state.tasks.find((t) => t.line === target.line && t.raw === target.original);
    if (!row) throw new ConflictError('対象の行が変わっています。状態を取り直してください');
  }
  // 同じ ID の行が複数あると、どの行のコンテキストか決まらない
  if (row.duplicateId)
    throw new ConflictError(`ID ${row.taskId} が複数の行に書かれています。重複した行の [id:: ] を直してください`);
  return row;
};

/** 行に ID が無ければ付ける（行が変わっていれば 409）。付けた ID か、もともとの ID を返す */
const ensureLineId = async (deps: AppendDeps, t: { date: string; line: number; original: string }): Promise<string> => {
  const existing = taskIdOf(t.original);
  if (existing) return existing;
  const id = await deps.nextId();
  await deps.vault.replaceLine(t.date, t.line, t.original, withTaskId(t.original, id));
  return id;
};

const appendEpic = async (
  deps: AppendDeps,
  input: AppendInput,
  target: Extract<AppendTarget, { kind: 'epic' }>,
  marker: string,
  section: string,
): Promise<AppendResult> => {
  const { epicStore } = deps;
  let c = await findEpic(deps, target);
  const { appended, wantLog } = plan(input, marker, c?.body ?? '', c?.log ?? []);
  if (c && wantLog && c.logRaw !== undefined) throw new LogFormatError(c.id);
  if (c && input.session && c.sessionsRaw !== undefined) throw new SessionFormatError(c.id);
  c ??= await epicStore.ensure(target.epic);
  const sessions = withSession(c, input.session, input.date);
  const patch = {
    ...(appended ? { body: appendSection(c.body, section) } : {}),
    ...(wantLog ? { log: [...c.log, newLogEntry(input.date, input.log!)] } : {}),
    ...(sessions !== c.sessions ? { sessions } : {}),
  };
  if (Object.keys(patch).length) await epicStore.update(c.id, patch);
  return {
    kind: 'epic',
    contextId: c.id,
    appended,
    logAdded: wantLog,
    marker,
    ...(input.session ? { sessionId: input.session.id } : {}),
  };
};

/**
 * エピック名のコンテキスト。無ければ null（作ってよいかだけ確かめる）。以前の名前の指定は 400、
 * 表示中のノートに無い名前で createEpic でなければ 404
 */
const findEpic = async (deps: AppendDeps, target: Extract<AppendTarget, { kind: 'epic' }>) => {
  const { epicStore, state } = deps;
  const name = target.epic;
  const c = await epicStore.getByName(name);
  if (c) return c;
  const inNote = state.tasks.some((t) => t.epic === name);
  const renamed = (await epicStore.list()).find((x) => x.aliases.includes(name));
  if (!inNote && renamed) {
    throw new InvalidInputError(`「${name}」は以前の名前です。今の名前「${renamed.name}」で指定してください`);
  }
  if (!inNote && !target.createEpic) {
    throw new NotFoundError(
      `エピック「${name}」がありません。新しく作るときは target.createEpic を true にしてください`,
    );
  }
  return null;
};

export interface SessionAttachResult {
  kind: 'task' | 'epic';
  contextId: string;
  sessionId: string;
  /** 一覧が変わったか（同じ ID が既にあり、補うものも無ければ false） */
  changed: boolean;
}

/**
 * セッションをコンテキストに紐づける。直列キューの中で呼ぶ。コンテキストが無ければ追記と同じ規則で作る
 * （タスクは本文で既存のものを探さず、行の ID 付きで新しく作る。エピックは表示中のノートにあるか createEpic のときだけ）
 */
export const attachSession = async (deps: AppendDeps, input: SessionAttachInput): Promise<SessionAttachResult> => {
  const { target, session, date } = input;
  if (target.kind === 'epic') {
    const found = await findEpic(deps, target);
    if (found?.sessionsRaw !== undefined) throw new SessionFormatError(found!.id);
    const c = found ?? (await deps.epicStore.ensure(target.epic));
    const sessions = withSession(c, session, date)!;
    if (sessions !== c.sessions) await deps.epicStore.update(c.id, { sessions });
    return { kind: 'epic', contextId: c.id, sessionId: session.id, changed: sessions !== c.sessions };
  }
  const row = resolveRow(deps.state, target);
  if (row.contextId) {
    const c = await deps.store.get(row.contextId);
    if (!c) throw new ConflictError('コンテキストが見つかりません。状態を取り直してください');
    const sessions = withSession(c, session, date)!;
    if (sessions !== c.sessions) await deps.store.update(c.id, { sessions });
    return { kind: 'task', contextId: c.id, sessionId: session.id, changed: sessions !== c.sessions };
  }
  const taskId = row.taskId ?? (target.kind === 'line' ? await ensureLineId(deps, target) : null);
  if (!taskId) throw new ConflictError('行の ID がありません。状態を取り直してください');
  const c = await deps.store.create(row.key, '', [], taskId, mergeSession([], session, date));
  return { kind: 'task', contextId: c.id, sessionId: session.id, changed: true };
};
