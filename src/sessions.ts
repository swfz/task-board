// タスク・エピックのコンテキストに紐づける Claude Code のセッション（`claude --resume <ID>` で戻るため）。
// frontmatter の sessions に、作業ログ（log）と同じく 1 行の JSON 配列で持つ。読めなければ元の文字列のまま残し、追加・削除は断る

import type { FileHandle } from 'node:fs/promises';
import { open, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

/** 紐づけたセッション 1 件 */
export interface ClaudeSession {
  /** セッション ID（UUID。`claude --resume` に渡す値） */
  id: string;
  /** セッションを起動したディレクトリ（`claude --resume` はそこで起動しないと見つからない）。分からなければ空 */
  cwd: string;
  /** 任意のメモ。無ければ空 */
  note: string;
  /** 紐づけた日（YYYY-MM-DD） */
  date: string;
  /** 記録した日時（ISO 8601） */
  created: string;
}

/** セッション ID の形（UUID。大文字小文字は問わず、保存は小文字） */
export const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_CWD = 1000;
const MAX_NOTE = 200;

export class InvalidSessionError extends Error {}
export class SessionFormatError extends Error {
  constructor(id: string) {
    super(
      `コンテキスト ${id} の sessions が読めないため、セッションを書き換えられません（ファイルを直接直してください）`,
    );
  }
}

const isSession = (x: unknown): x is ClaudeSession => {
  const e = x as Record<string, unknown>;
  return (
    !!e &&
    typeof e === 'object' &&
    typeof e.id === 'string' &&
    SESSION_ID_RE.test(e.id) &&
    (e.cwd === undefined || typeof e.cwd === 'string') &&
    (e.note === undefined || typeof e.note === 'string') &&
    typeof e.date === 'string' &&
    DATE_RE.test(e.date) &&
    typeof e.created === 'string'
  );
};

/** sessions の値（JSON 配列）を読む。無い・空なら sessions を省く。読めなければ sessionsRaw に元の文字列を残す */
export const parseSessions = (v: string | undefined): { sessions?: ClaudeSession[]; sessionsRaw?: string } => {
  if (v === undefined || v === '') return {};
  try {
    const arr: unknown = JSON.parse(v);
    if (Array.isArray(arr) && arr.every(isSession)) {
      if (!arr.length) return {};
      return {
        sessions: arr.map(({ id, cwd, note, date, created }) => ({
          id: id.toLowerCase(),
          cwd: cwd ?? '',
          note: note ?? '',
          date,
          created,
        })),
      };
    }
  } catch {
    // 下で sessionsRaw にする
  }
  return { sessionsRaw: v };
};

/** frontmatter の sessions の行（無ければ空配列 = 行ごと省く） */
export const sessionsLine = (c: { sessions?: ClaudeSession[]; sessionsRaw?: string }): string[] =>
  c.sessionsRaw !== undefined
    ? [`sessions: ${c.sessionsRaw}`]
    : c.sessions?.length
      ? [`sessions: ${JSON.stringify(c.sessions)}`]
      : [];

/** 入力の 1 行の文字列（任意）。改行は不可、前後の空白は除く */
const optionalLine = (v: unknown, label: string, max: number): string => {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') throw new InvalidSessionError(`${label} が不正です`);
  if (/[\r\n]/.test(v)) throw new InvalidSessionError(`${label} に改行は使えません`);
  const s = v.trim();
  if (s.length > max) throw new InvalidSessionError(`${label} は ${max} 文字までにしてください`);
  return s;
};

/** セッション ID の検証（UUID だけ。パスの組み立てに使う前に必ず通す） */
export const sessionIdOf = (v: unknown): string => {
  if (typeof v !== 'string' || !SESSION_ID_RE.test(v.trim()))
    throw new InvalidSessionError('sessionId は UUID で指定してください');
  return v.trim().toLowerCase();
};

/** 紐づける入力 `{ id, cwd?, note? }` の検証。cwd は絶対パスだけ */
export const sessionInput = (v: {
  id: unknown;
  cwd?: unknown;
  note?: unknown;
}): { id: string; cwd: string; note: string } => {
  const id = sessionIdOf(v.id);
  const cwd = optionalLine(v.cwd, 'cwd', MAX_CWD);
  if (cwd && !cwd.startsWith('/')) throw new InvalidSessionError('cwd は絶対パスで指定してください');
  return { id, cwd, note: optionalLine(v.note, 'note', MAX_NOTE) };
};

/**
 * 一覧にセッションを足す。同じ ID が既にあれば 1 件のまま、cwd・note が空のときだけ入力の値で補う（冪等）。
 * 変わらなければ元の配列をそのまま返す
 */
export const mergeSession = (
  list: ClaudeSession[],
  s: { id: string; cwd: string; note: string },
  date: string,
): ClaudeSession[] => {
  const cur = list.find((x) => x.id === s.id);
  if (!cur) {
    if (!DATE_RE.test(date)) throw new InvalidSessionError('date は YYYY-MM-DD で指定してください');
    return [...list, { id: s.id, cwd: s.cwd, note: s.note, date, created: new Date().toISOString() }];
  }
  const cwd = cur.cwd || s.cwd;
  const note = cur.note || s.note;
  if (cwd === cur.cwd && note === cur.note) return list;
  return list.map((x) => (x === cur ? { ...x, cwd, note } : x));
};

/** トランスクリプトの先頭から読む行数・バイト数の上限 */
const HEAD_LINES = 50;
const HEAD_BYTES = 256 * 1024;

/**
 * セッションの起動ディレクトリを、Claude Code のトランスクリプト（`<projectsDir>/<プロジェクト>/<ID>.jsonl`）の先頭付近の行の cwd から引く。
 * 見つからなければ空。ID は UUID のときだけ探す（パスの走査に使わせない）
 */
export const findSessionCwd = async (projectsDir: string, sessionId: string): Promise<string> => {
  if (!SESSION_ID_RE.test(sessionId)) return '';
  let dirs: string[];
  try {
    dirs = (await readdir(projectsDir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return '';
  }
  for (const d of dirs) {
    const cwd = await readCwd(join(projectsDir, d, `${sessionId}.jsonl`));
    if (cwd !== null) return cwd;
  }
  return '';
};

/** jsonl の先頭だけを読み、最初に cwd を持つ行の値を返す。ファイルが無ければ null、cwd が無ければ空 */
const readCwd = async (path: string): Promise<string | null> => {
  // 通常のファイルだけを読む（同じ名前のディレクトリなどは無いものとして扱う）
  try {
    if (!(await stat(path)).isFile()) return null;
  } catch {
    return null;
  }
  let fh: FileHandle;
  try {
    fh = await open(path, 'r');
  } catch {
    return null;
  }
  try {
    const buf = Buffer.alloc(HEAD_BYTES);
    const { bytesRead } = await fh.read(buf, 0, HEAD_BYTES, 0);
    const lines = buf.subarray(0, bytesRead).toString('utf8').split('\n').slice(0, HEAD_LINES);
    for (const line of lines) {
      try {
        const o: unknown = JSON.parse(line);
        const cwd = (o as Record<string, unknown> | null)?.cwd;
        if (typeof cwd === 'string' && cwd.startsWith('/') && !/[\r\n]/.test(cwd) && cwd.length <= MAX_CWD) return cwd;
      } catch {
        // 途中で切れた行・壊れた行は飛ばす
      }
    }
    return '';
  } catch {
    // 読めない（stat の後で差し替わった・権限など）ときは cwd 不明
    return '';
  } finally {
    await fh.close().catch(() => {});
  }
};
