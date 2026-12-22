// デイリーノートの `## Todo` を読む・1 行だけ書き換えるための純粋ロジック。
// パース規則は bin/carry-todos（Ruby）の todo_range / todo_blocks に合わせている。
// lines は `\r` を除いた行（eol.ts の splitLines / parseLines）を受け取る。CRLF のノートも LF と同じに読める。

import { isColumnStatus } from '../public/kanban.js';
import { hasLineBreak } from './eol.ts';

export const TODO_HEADING = '## Todo';

export interface TodoBlock {
  /** 0 始まりの行番号（チェックボックス行） */
  line: number;
  raw: string;
  /** インデントされたサブ項目の行（そのまま） */
  children: string[];
}

export interface ParsedTask {
  status: string;
  checked: boolean;
  /** チェックボックス以降の本文（due / blockid を含む、そのまま） */
  rest: string;
  /** 表示・編集用の本文（due と blockid を除き前後空白を落としたもの） */
  body: string;
  key: string;
  due: string | null;
  /** 行に書いた `[id:: x]` の値。無ければ null */
  taskId: string | null;
  /** 行に書いた `[epic:: 名前]` の値（前後の空白を落とす）。無ければ null */
  epic: string | null;
  blockId: string | null;
  links: string[];
  tags: string[];
}

const CHECKBOX_RE = /^- \[(.)\] ?/;
const DUE_RE = /\[due::\s*([^\]]*?)\s*\]/;
const DUE_RE_G = /\s*\[due::[^\]]*\]/g;
const TASK_ID_RE_ALL = /\[id::\s*([^\]]*?)\s*\]/g;
const EMPTY_TASK_ID_RE = /\[id::\s*\]/;
const TASK_ID_RE_G = /\s*\[id::[^\]]*\]/g;
const EPIC_RE_ALL = /\[epic::\s*([^\]]*?)\s*\]/g;
const EPIC_RE_G = /\s*\[epic::[^\]]*\]/g;
const BLOCK_ID_RE = /\s+\^([A-Za-z0-9-]+)\s*$/;
const LINK_RE = /\[\[([^\]]+?)\]\]/g;
const TAG_RE = /(?:^|\s)#([^\s#[\]]+)/g;
export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** `## Todo` 見出しから、次の `#` / `##` 見出しの手前までの範囲 [start, end)。start は見出し行 */
export const todoRange = (lines: string[]): [number, number] | null => {
  const head = lines.indexOf(TODO_HEADING);
  if (head < 0) return null;
  let stop = lines.length;
  for (let i = head + 1; i < lines.length; i++) {
    if (/^#{1,2} /.test(lines[i])) {
      stop = i;
      break;
    }
  }
  return [head, stop];
};

const isIndented = (line: string): boolean => /^[ \t]/.test(line) && line.trim() !== '';

/** トップレベルの `- [` 行と、その下のインデント行を 1 ブロックにする */
export const todoBlocks = (lines: string[]): TodoBlock[] => {
  const range = todoRange(lines);
  if (!range) return [];
  const blocks: TodoBlock[] = [];
  let current: TodoBlock | null = null;
  for (let i = range[0] + 1; i < range[1]; i++) {
    const line = lines[i];
    if (line.startsWith('- [')) {
      current = { line: i, raw: line, children: [] };
      blocks.push(current);
    } else if (isIndented(line)) {
      if (current) current.children.push(line);
    } else if (line.trim() !== '') {
      current = null;
    }
  }
  return blocks;
};

/**
 * lineNo のタスク行と、その下のサブ項目（インデント行）の範囲 [start, end)。
 * todoBlocks と同じく、サブ項目の間の空行はブロックに含めるが、最後のサブ項目の後ろの空行は残す
 */
export const blockSpan = (lines: string[], lineNo: number): [number, number] => {
  const range = todoRange(lines);
  const end = range && lineNo < range[1] ? range[1] : lines.length;
  let last = lineNo;
  for (let i = lineNo + 1; i < end; i++) {
    if (isIndented(lines[i])) last = i;
    else if (lines[i].trim() !== '') break;
  }
  return [lineNo, last + 1];
};

/** carry-todos と同じ挿入位置。リスト最終行の直後、リストが無ければ見出しの直後 */
export const insertIndex = (lines: string[]): number | null => {
  const range = todoRange(lines);
  if (!range) return null;
  let last = -1;
  for (let i = range[0]; i < range[1]; i++) {
    if (lines[i].startsWith('- [') || isIndented(lines[i])) last = i;
  }
  return (last >= 0 ? last : range[0]) + 1;
};

/**
 * 照合キー: チェック状態・[due:: ]・[id:: ]・[epic:: ]・行末 ^blockid・前後空白を除き、連続空白を 1 つにする。
 * ID・エピックを足しても外してもキーは変わらない（コンテキストの紐付け・履歴の遡りが途切れない）
 */
export const normalizeKey = (line: string): string =>
  line
    .replace(CHECKBOX_RE, '')
    .replace(DUE_RE_G, ' ')
    .replace(TASK_ID_RE_G, ' ')
    .replace(EPIC_RE_G, ' ')
    .replace(BLOCK_ID_RE, '')
    .replace(/\s+/g, ' ')
    .trim();

const stripMeta = (rest: string): string =>
  rest.replace(DUE_RE_G, '').replace(TASK_ID_RE_G, '').replace(EPIC_RE_G, '').replace(BLOCK_ID_RE, '').trim();

/** 行の `[epic:: 名前]` の値。無ければ null。空の `[epic:: ]` は飛ばし、空でない最初の値を返す */
export const epicOf = (line: string): string | null =>
  [...line.matchAll(EPIC_RE_ALL)].map((m) => m[1]).find((v) => v !== '') ?? null;

/** 行の `[id:: x]` の値。無ければ null。空の `[id:: ]` は飛ばし、空でない最初の値を返す */
export const taskIdOf = (line: string): string | null =>
  [...line.matchAll(TASK_ID_RE_ALL)].map((m) => m[1]).find((v) => v !== '') ?? null;

/** 行から `[id:: ]` を取り除く（前の空白ごと）。withTaskId の逆 */
export const stripTaskId = (line: string): string => line.replace(TASK_ID_RE_G, '');

/**
 * 行に `[id:: id]` を足す。位置は本文・[due:: ] の後ろ、行末の ^blockid の前（無ければ行末の空白の前）。
 * ID 以外の部分は 1 文字も変えない（stripTaskId で元に戻る）。すでに ID があればそのまま返す
 */
export const withTaskId = (line: string, id: string): string => {
  if (taskIdOf(line) !== null) return line;
  // 空の `[id:: ]`（テンプレートの置き場など）があれば、そこに値を入れる（2 つ目の欄を足さない）
  if (EMPTY_TASK_ID_RE.test(line)) return line.replace(EMPTY_TASK_ID_RE, `[id:: ${id}]`);
  const field = ` [id:: ${id}]`;
  const bm = line.match(BLOCK_ID_RE);
  if (bm && bm.index !== undefined) return `${line.slice(0, bm.index)}${field}${line.slice(bm.index)}`;
  const tail = line.match(/[ \t]*$/)![0];
  return `${line.slice(0, line.length - tail.length)}${field}${tail}`;
};

export const parseTask = (line: string): ParsedTask => {
  const m = line.match(CHECKBOX_RE);
  const status = m ? m[1] : ' ';
  const rest = m ? line.slice(m[0].length) : line;
  const due = rest.match(DUE_RE)?.[1] ?? null;
  const blockId = rest.match(BLOCK_ID_RE)?.[1] ?? null;
  const body = stripMeta(rest);
  const links = [...body.matchAll(LINK_RE)].map((x) => x[1]);
  const tags = [...body.replace(LINK_RE, ' ').matchAll(TAG_RE)].map((x) => x[1]);
  return {
    status,
    // 完了は [x] / [X] だけ。[/] などの途中状態は未完了として扱う
    checked: status === 'x' || status === 'X',
    rest,
    body,
    key: normalizeKey(line),
    due: due || null,
    taskId: taskIdOf(rest),
    epic: epicOf(rest),
    blockId,
    links,
    tags,
  };
};

export class InvalidInputError extends Error {}

const assertSingleLine = (s: string, label: string): void => {
  if (hasLineBreak(s)) throw new InvalidInputError(`${label} に改行は使えません`);
};

/** チェック状態を切り替えた行 */
export const toggleLine = (line: string, checked: boolean): string => {
  if (!CHECKBOX_RE.test(line)) throw new InvalidInputError('チェックボックス行ではありません');
  return line.replace(/^- \[.\]/, checked ? '- [x]' : '- [ ]');
};

/** 状態（括弧の中の 1 文字）だけを書き換えた行。設定できるのはカンバンの列の記号だけ */
export const setStatusLine = (line: string, status: string): string => {
  if (!isColumnStatus(status)) throw new InvalidInputError('status が不正です');
  if (!CHECKBOX_RE.test(line)) throw new InvalidInputError('チェックボックス行ではありません');
  return `- [${status}]${line.slice('- [ ]'.length)}`;
};

/** 本文の入力に期限・ID の欄を書かせない（それぞれ専用の欄・自動採番で扱う） */
const assertNoFields = (body: string): void => {
  if (/\[due::/.test(body)) throw new InvalidInputError('期限は期限欄で設定してください');
  if (/\[id::/.test(body)) throw new InvalidInputError('ID は本文に書けません（自動で付けます）');
  if (/\[epic::/.test(body)) throw new InvalidInputError('エピックはエピック欄で設定してください');
};

/**
 * 本文を差し替えた行。チェック状態・エピック・期限・ID・blockid は元の行のものを保つ。
 * 並びは「本文 [epic:: ] [due:: ] [id:: ] ^blockid」。元の行に ID が無く newId があれば、その ID を付ける
 */
export const editBodyLine = (line: string, newBody: string, newId?: string): string => {
  assertSingleLine(newBody, '本文');
  const body = newBody.trim();
  if (!body) throw new InvalidInputError('本文が空です');
  assertNoFields(body);
  const m = line.match(/^- \[.\]/);
  if (!m) throw new InvalidInputError('チェックボックス行ではありません');
  const t = parseTask(line);
  const id = t.taskId ?? newId ?? null;
  let out = `${m[0]} ${body}`;
  if (t.epic !== null) out += ` [epic:: ${t.epic}]`;
  if (t.due !== null) out += ` [due:: ${t.due}]`;
  if (id) out += ` [id:: ${id}]`;
  if (t.blockId) out += ` ^${t.blockId}`;
  return out;
};

/**
 * 期限を設定・変更・削除した行。既存の [due:: ] はその位置で置き換え、無ければ [id:: ] と blockid の手前に入れる。
 * 元の行に ID が無く newId があれば、その ID も付ける
 */
export const setDueLine = (line: string, due: string | null, newId?: string): string => {
  if (!CHECKBOX_RE.test(line)) throw new InvalidInputError('チェックボックス行ではありません');
  if (due !== null && !DATE_RE.test(due)) throw new InvalidInputError('期限は YYYY-MM-DD で指定してください');
  let out: string;
  if (due === null) {
    out = line.replace(/[ \t]*\[due::[^\]]*\]/g, '');
  } else if (DUE_RE.test(line)) {
    out = line.replace(/\[due::[^\]]*\]/, `[due:: ${due}]`);
  } else {
    const im = line.match(/[ \t]*\[id::[^\]]*\]/);
    const bm = line.match(BLOCK_ID_RE);
    const at = im?.index ?? bm?.index;
    out =
      at !== undefined
        ? `${line.slice(0, at)} [due:: ${due}]${line.slice(at)}`
        : `${line.replace(/[ \t]+$/, '')} [due:: ${due}]`;
  }
  return newId ? withTaskId(out, newId) : out;
};

/** エピック名に使えない文字（欄の区切りの `]`・`[` と改行） */
const EPIC_BAD_RE = /[[\]\r\n]/;

/** 入力されたエピック名を検証して前後の空白を落とす。空なら null（外す）。不正なら InvalidInputError */
export const normalizeEpic = (input: string | null): string | null => {
  const s = (input ?? '').trim().replace(/\s+/g, ' ');
  if (!s) return null;
  if (EPIC_BAD_RE.test(s)) throw new InvalidInputError('エピック名に [ ] と改行は使えません');
  if (s.length > 80) throw new InvalidInputError('エピック名は 80 文字までにしてください');
  return s;
};

/**
 * エピックを設定・変更・削除した行。既存の [epic:: ] はその位置で置き換え（2 つ目以降は消す）、
 * 無ければ本文とタグの後ろ（[due:: ]・[id:: ]・行末の ^blockid の手前）に入れる。
 * 元の行に ID が無く newId があれば、その ID も付ける。変更が無ければ元の行をそのまま返す
 */
export const setEpicLine = (line: string, epic: string | null, newId?: string): string => {
  if (!CHECKBOX_RE.test(line)) throw new InvalidInputError('チェックボックス行ではありません');
  const name = normalizeEpic(epic);
  let out: string;
  if (name === null) {
    out = line.replace(/[ \t]*\[epic::[^\]]*\]/g, '');
  } else if (/\[epic::/.test(line)) {
    let first = true;
    out = line.replace(/([ \t]*)\[epic::[^\]]*\]/g, (_m, sp: string) => {
      if (!first) return '';
      first = false;
      return `${sp}[epic:: ${name}]`;
    });
  } else {
    const m = line.match(CHECKBOX_RE)!;
    const rest = line.slice(m[0].length);
    const at = metaStart(rest);
    out =
      at !== null
        ? `${m[0]}${rest.slice(0, at)} [epic:: ${name}]${rest.slice(at)}`
        : `${line.replace(/[ \t]+$/, '')} [epic:: ${name}]`;
  }
  if (out === line) return line;
  if (!parseTask(out).body) throw new InvalidInputError('本文の無い行にはエピックを付けられません');
  return newId ? withTaskId(out, newId) : out;
};

/** タグ 1 つに使える文字（TAG_RE の本体と同じ。空白・`#`・`[`・`]` を含まない） */
const TAG_BODY_RE = /^[^\s#[\]]+$/;

/** 入力されたタグを検証して `#` を除いた名前にする。先頭の `#` は 1 つだけ省いてよい。不正なら InvalidInputError */
export const normalizeTag = (input: string): string => {
  const s = input.trim().replace(/^#/, '');
  if (!TAG_BODY_RE.test(s)) throw new InvalidInputError(`タグに使えない文字があります: ${input}`);
  return s;
};

/** 同じ長さの空白で塗る（位置を保ったまま、リンクや期限・ID の欄の中を照合の対象から外す） */
const blank = (s: string, re: RegExp): string => s.replace(re, (m) => ' '.repeat(m.length));

/** 行末のメタ欄（`[epic:: ]` / `[due:: ]` / `[id:: ]` / `^blockid`）が始まる位置。前の空白を含む。無ければ null */
function metaStart(rest: string): number | null {
  const at = [/[ \t]*\[epic::[^\]]*\]/, /[ \t]*\[due::[^\]]*\]/, /[ \t]*\[id::[^\]]*\]/, BLOCK_ID_RE]
    .map((re) => rest.match(re)?.index)
    .filter((i) => i !== undefined);
  return at.length ? Math.min(...at) : null;
}

const removeTag = (rest: string, tag: string): string => {
  for (;;) {
    // リンクの中の `#`（[[note#見出し]]）と、期限・ID の欄は対象にしない。parseTask と同じく、リンクは空白として扱う
    const masked = blank(blank(rest, LINK_RE), /\[(?:due|id|epic)::[^\]]*\]/g);
    const m = [...masked.matchAll(TAG_RE)].find((x) => x[1] === tag);
    if (!m || m.index === undefined) return rest;
    const end = m.index + m[0].length;
    const start = end - tag.length - 1;
    // TAG_RE の区切り（\s。全角スペースを含む）と同じ範囲の空白を詰める
    const before = rest.slice(0, start).replace(/\s+$/, '');
    const after = rest.slice(end).replace(/^\s+/, '');
    rest = before && after ? `${before} ${after}` : before + after;
  }
};

const addTag = (rest: string, tag: string): string => {
  const at = metaStart(rest);
  if (at === null) return `${rest.replace(/[ \t]+$/, '')} #${tag}`;
  const head = rest.slice(0, at);
  const tail = rest.slice(at);
  return head ? `${head} #${tag}${tail}` : `#${tag}${/^[ \t]/.test(tail) ? '' : ' '}${tail}`;
};

/**
 * タグを足し・外した行。足す位置は本文の末尾（`[due:: ]`・`[id:: ]`・行末の ^blockid の前）で、すでにあるタグは足さない。
 * 外すときはその `#タグ` だけを消して前後の空白を 1 つにする（リンクの中の `#` には触らない）。
 * タグの変更があり、元の行に ID が無く newId があれば、その ID も付ける。変更が無ければ元の行をそのまま返す
 */
export const editTagsLine = (line: string, add: string[], remove: string[], newId?: string): string => {
  const m = line.match(CHECKBOX_RE);
  if (!m) throw new InvalidInputError('チェックボックス行ではありません');
  const adds = add.map(normalizeTag);
  const removes = remove.map(normalizeTag);
  let rest = line.slice(m[0].length);
  for (const tag of removes) rest = removeTag(rest, tag);
  // Obsidian はタグの大文字小文字を区別しないので、#Work があれば work は足さない
  const has = (tag: string) => parseTask(`${m[0]}${rest}`).tags.some((x) => x.toLowerCase() === tag.toLowerCase());
  for (const tag of adds) {
    if (!has(tag)) rest = addTag(rest, tag);
  }
  const out = `${m[0]}${rest}`;
  if (out === line) return line;
  if (!parseTask(out).body) throw new InvalidInputError('タグを外すと本文が空になります');
  return newId ? withTaskId(out, newId) : out;
};

/** 新規 Todo 行を組み立てる。並びは「本文 [epic:: ] [due:: ] [id:: ]」（epic・due・id は任意） */
export const newTaskLine = (body: string, due: string | null, id?: string, epic: string | null = null): string => {
  assertSingleLine(body, '本文');
  const b = body.trim();
  if (!b) throw new InvalidInputError('本文が空です');
  assertNoFields(b);
  if (due !== null && !DATE_RE.test(due)) throw new InvalidInputError('期限は YYYY-MM-DD で指定してください');
  const line = setEpicLine(due ? `- [ ] ${b} [due:: ${due}]` : `- [ ] ${b}`, epic);
  return id ? `${line} [id:: ${id}]` : line;
};

export type DueGroup = 'overdue' | 'week' | 'later' | 'none';

const addDays = (date: string, n: number): string => {
  const [y, m, d] = date.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return dt.toISOString().slice(0, 10);
};

export const shiftDate = addDays;

/** 期限のグループ。今週 = 今日から 7 日以内 */
export const dueGroup = (due: string | null, today: string): DueGroup => {
  if (!due || !DATE_RE.test(due)) return 'none';
  if (due < today) return 'overdue';
  if (due <= addDays(today, 7)) return 'week';
  return 'later';
};

/** ローカルタイムゾーンでの YYYY-MM-DD（toISOString は UTC なので使わない） */
export const localDate = (d = new Date()): string => {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
