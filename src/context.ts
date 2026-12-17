// タスクごとのローカルコンテキスト（Vault の外に 1 タスク 1 Markdown）を読み書きする。
// 紐付けは frontmatter の taskId（ノートの行の `[id:: ]`）を優先し、無ければ task（正規化済み本文）で行う。

import { randomBytes } from 'node:crypto';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ClaudeSession } from './sessions.ts';
import { parseSessions, SessionFormatError, sessionsLine } from './sessions.ts';

export type ContextStatus = 'active' | 'done' | 'orphan' | 'deleted';

/** 手で残す作業ログの 1 件 */
export interface WorkLogEntry {
  id: string;
  /** 作業した日（YYYY-MM-DD） */
  date: string;
  /** 1 行の本文 */
  text: string;
  /** 記録した日時（ISO 8601） */
  created: string;
}

export interface TaskContext {
  id: string;
  task: string;
  /** 紐付いた行の `[id:: ]` の値（任意）。行に ID があれば照合で記録する */
  taskId?: string;
  created: string;
  updated: string;
  status: ContextStatus;
  body: string;
  /** 作業ログ（記録順）。frontmatter の log に 1 行の JSON 配列で持つ */
  log: WorkLogEntry[];
  /** log の値が読めなかったときの元の文字列。書き戻すときはこれをそのまま残す（ログを黙って消さない） */
  logRaw?: string;
  /** 紐づけた Claude Code のセッション（記録順）。frontmatter の sessions に 1 行の JSON 配列で持つ */
  sessions?: ClaudeSession[];
  /** sessions の値が読めなかったときの元の文字列（log と同じく、書き戻すときはそのまま残す） */
  sessionsRaw?: string;
}

export const ID_RE = /^[a-z0-9]{12}$/;
export const LOG_ID_RE = /^[a-z0-9]{8}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const STATUSES: ContextStatus[] = ['active', 'done', 'orphan', 'deleted'];

export const newId = (len = 12): string => {
  const bytes = randomBytes(len);
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  return [...bytes].map((b) => chars[b % chars.length]).join('');
};

const nowIso = (): string => new Date().toISOString();

/**
 * frontmatter 付き Markdown に直す。task は記号を含むので JSON 文字列（YAML の二重引用符形式）で書く。
 * 作業ログは `log: [{...}, ...]` の 1 行（JSON 配列 = YAML のフローシーケンス）。ログが無ければ行ごと省く
 */
export const serialize = (c: TaskContext): string =>
  [
    '---',
    `id: ${c.id}`,
    `task: ${JSON.stringify(c.task)}`,
    ...(c.taskId ? [`taskId: ${JSON.stringify(c.taskId)}`] : []),
    `created: ${c.created}`,
    `updated: ${c.updated}`,
    `status: ${c.status}`,
    ...(c.logRaw !== undefined ? [`log: ${c.logRaw}`] : c.log.length ? [`log: ${JSON.stringify(c.log)}`] : []),
    ...sessionsLine(c),
    '---',
    '',
  ].join('\n') + c.body;

const isLogEntry = (x: unknown): x is WorkLogEntry => {
  const e = x as Record<string, unknown>;
  return (
    !!e &&
    typeof e === 'object' &&
    typeof e.id === 'string' &&
    LOG_ID_RE.test(e.id) &&
    typeof e.date === 'string' &&
    DATE_RE.test(e.date) &&
    typeof e.text === 'string' &&
    typeof e.created === 'string'
  );
};

/** log の値（JSON 配列）を読む。読めなければ logRaw に元の文字列を残す */
const parseLog = (v: string | undefined): Pick<TaskContext, 'log' | 'logRaw'> => {
  if (v === undefined || v === '') return { log: [] };
  try {
    const arr: unknown = JSON.parse(v);
    if (Array.isArray(arr) && arr.every(isLogEntry)) {
      return { log: arr.map(({ id, date, text, created }) => ({ id, date, text, created })) };
    }
  } catch {
    // 下で logRaw にする
  }
  return { log: [], logRaw: v };
};

export const parse = (text: string): TaskContext | null => {
  const m = text.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!m) return null;
  const fm: Record<string, string> = {};
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^([A-Za-z_]+):\s?(.*)$/);
    if (!kv) continue;
    let v = kv[2].trim();
    if (v.startsWith('"')) {
      try {
        v = JSON.parse(v);
      } catch {
        // そのまま使う
      }
    }
    fm[kv[1]] = v;
  }
  if (!ID_RE.test(fm.id ?? '') || typeof fm.task !== 'string') return null;
  let body = text.slice(m[0].length);
  if (body.startsWith('\n')) body = body.slice(1);
  return {
    id: fm.id,
    task: fm.task,
    ...(fm.taskId ? { taskId: fm.taskId } : {}),
    created: fm.created ?? '',
    updated: fm.updated ?? '',
    status: STATUSES.includes(fm.status as ContextStatus) ? (fm.status as ContextStatus) : 'active',
    body,
    ...parseLog(fm.log),
    ...parseSessions(fm.sessions),
  };
};

/** 作業ログを 1 件作る。本文は 1 行だけ */
export const newLogEntry = (date: string, text: string): WorkLogEntry => {
  if (!DATE_RE.test(date)) throw new InvalidLogError('日付は YYYY-MM-DD で指定してください');
  if (/[\r\n]/.test(text)) throw new InvalidLogError('作業ログに改行は使えません');
  const t = text.trim();
  if (!t) throw new InvalidLogError('作業ログが空です');
  return { id: newId(8), date, text: t, created: nowIso() };
};

export class InvalidLogError extends Error {}
export class LogFormatError extends Error {
  constructor(id: string) {
    super(`コンテキスト ${id} の log が読めないため、作業ログを書き換えられません（ファイルを直接直してください）`);
  }
}

const isNotFound = (e: unknown): boolean => (e as NodeJS.ErrnoException)?.code === 'ENOENT';

export class ContextStore {
  readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
  }

  path(id: string): string {
    if (!ID_RE.test(id)) throw new Error(`不正な ID: ${id}`);
    return join(this.dir, `${id}.md`);
  }

  private async names(): Promise<string[]> {
    try {
      return (await readdir(this.dir, { withFileTypes: true }))
        .filter((e) => e.isFile() && /^[a-z0-9]{12}\.md$/.test(e.name))
        .map((e) => e.name);
    } catch (e) {
      if (isNotFound(e)) return [];
      throw e;
    }
  }

  /** ディレクトリ内の各ファイルの mtime 署名（変化検知用） */
  async signature(): Promise<string> {
    const parts: string[] = [];
    for (const name of await this.names()) {
      const st = await stat(join(this.dir, name));
      parts.push(`${name}:${st.mtimeMs}:${st.size}`);
    }
    return parts.sort().join('|');
  }

  async list(): Promise<TaskContext[]> {
    const out: TaskContext[] = [];
    for (const name of await this.names()) {
      const c = parse(await readFile(join(this.dir, name), 'utf8'));
      if (c && `${c.id}.md` === name) out.push(c);
    }
    return out.sort((a, b) => a.created.localeCompare(b.created) || a.id.localeCompare(b.id));
  }

  async get(id: string): Promise<TaskContext | null> {
    try {
      return parse(await readFile(this.path(id), 'utf8'));
    } catch (e) {
      if (isNotFound(e)) return null;
      throw e;
    }
  }

  async write(c: TaskContext): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    await writeFile(this.path(c.id), serialize(c));
  }

  async create(
    task: string,
    body: string,
    log: WorkLogEntry[] = [],
    taskId?: string,
    sessions: ClaudeSession[] = [],
  ): Promise<TaskContext> {
    const now = nowIso();
    const c: TaskContext = {
      id: newId(),
      task,
      ...(taskId ? { taskId } : {}),
      created: now,
      updated: now,
      status: 'active',
      body,
      log,
      ...(sessions.length ? { sessions } : {}),
    };
    await this.write(c);
    return c;
  }

  /** 作業ログを 1 件足す */
  async addLog(id: string, entry: WorkLogEntry): Promise<TaskContext | null> {
    const c = await this.get(id);
    if (!c) return null;
    return await this.update(id, { log: [...c.log, entry] });
  }

  /** 作業ログを 1 件消す。無ければ null */
  async removeLog(id: string, logId: string): Promise<TaskContext | null> {
    const c = await this.get(id);
    if (c?.logRaw !== undefined) throw new LogFormatError(id);
    if (!c?.log.some((e) => e.id === logId)) return null;
    return await this.update(id, { log: c.log.filter((e) => e.id !== logId) });
  }

  /** セッションを 1 件消す。無ければ null */
  async removeSession(id: string, sessionId: string): Promise<TaskContext | null> {
    const c = await this.get(id);
    if (c?.sessionsRaw !== undefined) throw new SessionFormatError(id);
    if (!c?.sessions?.some((s) => s.id === sessionId)) return null;
    return await this.update(id, { sessions: c.sessions.filter((s) => s.id !== sessionId) });
  }

  /** 変更があるときだけ書く。touch=false（照合による status の自動更新）では updated を進めない */
  async update(
    id: string,
    patch: Partial<Pick<TaskContext, 'task' | 'taskId' | 'status' | 'body' | 'log' | 'sessions'>>,
    touch = true,
  ): Promise<TaskContext | null> {
    const c = await this.get(id);
    if (!c) return null;
    if (patch.log && c.logRaw !== undefined) throw new LogFormatError(id);
    if (patch.sessions && c.sessionsRaw !== undefined) throw new SessionFormatError(id);
    const next = { ...c, ...patch };
    // taskId: undefined を渡すと消す
    if ('taskId' in patch && !patch.taskId) delete next.taskId;
    if (
      next.task === c.task &&
      next.taskId === c.taskId &&
      next.status === c.status &&
      next.body === c.body &&
      next.log === c.log &&
      next.sessions === c.sessions
    ) {
      return c;
    }
    if (touch) next.updated = nowIso();
    await this.write(next);
    return next;
  }
}
