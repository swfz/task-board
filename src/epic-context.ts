// エピックごとのローカルコンテキスト（背景・目的、作業ログ、名前の変更の履歴）を読み書きする。
// タスクのコンテキストと同じ保存先（TASK_CONTEXT_DIR）の下の epics/ に、1 エピック 1 Markdown で置く。
// タスクのコンテキスト（ContextStore）は保存先の直下のファイルしか読まないので、照合・未紐付けの対象にはならない。
// ファイル名はランダムな ID（エピック名は記号や日本語を含むので使わない）。エピック名は frontmatter の name に持ち、名前で引く。

import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { WorkLogEntry } from './context.ts';
import { ID_RE, LOG_ID_RE, LogFormatError, newId } from './context.ts';
import type { ClaudeSession } from './sessions.ts';
import { parseSessions, SessionFormatError, sessionsLine } from './sessions.ts';

export interface EpicContext {
  id: string;
  /** エピック名（行の `[epic:: ]` の値） */
  name: string;
  /**
   * 以前の名前（名前を変えた順）。名前の変更は表示中のノートの行だけを書き換え、過去のノートは前の名前のまま残るので、
   * 進み具合はこの名前の行も同じエピックとして数える
   */
  aliases: string[];
  created: string;
  updated: string;
  /** 背景・目的（Markdown） */
  body: string;
  /** 作業ログ（記録順） */
  log: WorkLogEntry[];
  /** log の値が読めなかったときの元の文字列。書き戻すときはこれをそのまま残す（ログを黙って消さない） */
  logRaw?: string;
  /** 紐づけた Claude Code のセッション（記録順） */
  sessions?: ClaudeSession[];
  /** sessions の値が読めなかったときの元の文字列（書き戻すときはそのまま残す） */
  sessionsRaw?: string;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const FILE_RE = /^[a-z0-9]{12}\.md$/;

const nowIso = (): string => new Date().toISOString();

/** frontmatter 付き Markdown に直す。name・aliases は記号を含むので JSON（YAML の二重引用符形式・フローシーケンス）で書く */
export const serializeEpic = (c: EpicContext): string =>
  [
    '---',
    `id: ${c.id}`,
    'kind: epic',
    `name: ${JSON.stringify(c.name)}`,
    ...(c.aliases.length ? [`aliases: ${JSON.stringify(c.aliases)}`] : []),
    `created: ${c.created}`,
    `updated: ${c.updated}`,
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

const parseJson = (v: string): unknown => {
  try {
    return JSON.parse(v);
  } catch {
    return undefined;
  }
};

export const parseEpic = (text: string): EpicContext | null => {
  const m = text.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!m) return null;
  const fm: Record<string, string> = {};
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^([A-Za-z_]+):\s?(.*)$/);
    if (kv) fm[kv[1]] = kv[2].trim();
  }
  const name = parseJson(fm.name ?? '');
  if (!ID_RE.test(fm.id ?? '') || fm.kind !== 'epic' || typeof name !== 'string' || !name) return null;
  const aliasesRaw = fm.aliases ? parseJson(fm.aliases) : [];
  const aliases = Array.isArray(aliasesRaw)
    ? aliasesRaw.filter((a): a is string => typeof a === 'string' && a !== '')
    : [];
  let log: WorkLogEntry[] = [];
  let logRaw: string | undefined;
  if (fm.log) {
    const arr = parseJson(fm.log);
    if (Array.isArray(arr) && arr.every(isLogEntry))
      log = arr.map(({ id, date, text, created }) => ({ id, date, text, created }));
    else logRaw = fm.log;
  }
  let body = text.slice(m[0].length);
  if (body.startsWith('\n')) body = body.slice(1);
  return {
    id: fm.id,
    name,
    aliases,
    created: fm.created ?? '',
    updated: fm.updated ?? '',
    body,
    log,
    ...(logRaw !== undefined ? { logRaw } : {}),
    ...parseSessions(fm.sessions),
  };
};

const isNotFound = (e: unknown): boolean => (e as NodeJS.ErrnoException)?.code === 'ENOENT';

/** 名前の変更で、変更先の名前のエピックのコンテキストがすでにあるとき */
export class EpicExistsError extends Error {}

export class EpicContextStore {
  readonly dir: string;

  /** contextDir はタスクのコンテキストの保存先。エピックはその下の epics/ に置く */
  constructor(contextDir: string) {
    this.dir = join(contextDir, 'epics');
  }

  path(id: string): string {
    if (!ID_RE.test(id)) throw new Error(`不正な ID: ${id}`);
    return join(this.dir, `${id}.md`);
  }

  private async names(): Promise<string[]> {
    try {
      return (await readdir(this.dir, { withFileTypes: true }))
        .filter((e) => e.isFile() && FILE_RE.test(e.name))
        .map((e) => e.name);
    } catch (e) {
      if (isNotFound(e)) return [];
      throw e;
    }
  }

  /** 作った順。同じ名前のファイルが複数あれば（手で作った場合など）先に作った方だけを返す */
  async list(): Promise<EpicContext[]> {
    const all: EpicContext[] = [];
    for (const name of await this.names()) {
      const c = parseEpic(await readFile(join(this.dir, name), 'utf8'));
      if (c && `${c.id}.md` === name) all.push(c);
    }
    all.sort((a, b) => a.created.localeCompare(b.created) || a.id.localeCompare(b.id));
    const seen = new Set<string>();
    return all.filter((c) => !seen.has(c.name) && seen.add(c.name));
  }

  async get(id: string): Promise<EpicContext | null> {
    try {
      return parseEpic(await readFile(this.path(id), 'utf8'));
    } catch (e) {
      if (isNotFound(e)) return null;
      throw e;
    }
  }

  async getByName(name: string): Promise<EpicContext | null> {
    return (await this.list()).find((c) => c.name === name) ?? null;
  }

  /** 以前の名前 → 今の名前（進み具合の集計で、過去のノートの前の名前を今の名前にまとめる） */
  async aliasMap(): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    const list = await this.list();
    const current = new Set(list.map((c) => c.name));
    for (const c of list) {
      // 今ほかのエピックの名前になっている以前の名前は付け替えない（同じ名前を新しく使い始めたエピックを奪わない）
      for (const a of c.aliases) if (!current.has(a) && !map.has(a)) map.set(a, c.name);
    }
    return map;
  }

  async write(c: EpicContext): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    await writeFile(this.path(c.id), serializeEpic(c));
  }

  /** 名前のコンテキストを返す。無ければ作る（初めて保存するときに作る） */
  async ensure(name: string): Promise<EpicContext> {
    const found = await this.getByName(name);
    if (found) return found;
    const now = nowIso();
    const c: EpicContext = { id: newId(), name, aliases: [], created: now, updated: now, body: '', log: [] };
    await this.write(c);
    return c;
  }

  /** 変更があるときだけ書く */
  async update(
    id: string,
    patch: Partial<Pick<EpicContext, 'body' | 'log' | 'name' | 'aliases' | 'sessions'>>,
  ): Promise<EpicContext | null> {
    const c = await this.get(id);
    if (!c) return null;
    if (patch.log && c.logRaw !== undefined) throw new LogFormatError(id);
    if (patch.sessions && c.sessionsRaw !== undefined) throw new SessionFormatError(id);
    const next = { ...c, ...patch };
    if (
      next.body === c.body &&
      next.log === c.log &&
      next.name === c.name &&
      next.aliases === c.aliases &&
      next.sessions === c.sessions
    )
      return c;
    next.updated = nowIso();
    await this.write(next);
    return next;
  }

  async addLog(id: string, entry: WorkLogEntry): Promise<EpicContext | null> {
    const c = await this.get(id);
    if (!c) return null;
    return await this.update(id, { log: [...c.log, entry] });
  }

  /** 作業ログを 1 件消す。無ければ null */
  async removeLog(id: string, logId: string): Promise<EpicContext | null> {
    const c = await this.get(id);
    if (c?.logRaw !== undefined) throw new LogFormatError(id);
    if (!c?.log.some((e) => e.id === logId)) return null;
    return await this.update(id, { log: c.log.filter((e) => e.id !== logId) });
  }

  /** セッションを 1 件消す。無ければ null */
  async removeSession(id: string, sessionId: string): Promise<EpicContext | null> {
    const c = await this.get(id);
    if (c?.sessionsRaw !== undefined) throw new SessionFormatError(id);
    if (!c?.sessions?.some((s) => s.id === sessionId)) return null;
    return await this.update(id, { sessions: c.sessions.filter((s) => s.id !== sessionId) });
  }

  /**
   * 名前を変える。from のコンテキストが無ければ作ってから変える（過去のノートの from の行を今の名前として数えるため、
   * 以前の名前を必ず残す）。to のコンテキストがすでにあれば EpicExistsError（背景やログを黙ってまとめない）
   */
  async rename(from: string, to: string): Promise<EpicContext> {
    if (from === to) return await this.ensure(from);
    if (await this.getByName(to))
      throw new EpicExistsError(`「${to}」のエピックにはすでに背景や作業ログがあるため、この名前には変えられません`);
    const c = await this.ensure(from);
    const aliases = [...c.aliases.filter((a) => a !== to && a !== from), from];
    return (await this.update(c.id, { name: to, aliases }))!;
  }
}
