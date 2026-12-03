// エピック（Todo の行の `[epic:: 名前]`）ごとの進み具合。一覧の「エピック別」の見出しに出す。
// 完了したタスクは carry-todos で繰り越されず、完了した日のノートにだけ残るので、過去のノートを遡って数える。

import { parseTask, setEpicLine, todoBlocks } from './todo.ts';

/**
 * エピックの名前の変更で書き換える行。`## Todo` のトップレベルのタスク行のうち、エピックが from のものを to にする
 * （vault.rewriteTaskLines にそのまま渡す形）
 */
export const renameEpicEdits = (lines: string[], from: string, to: string): { line: number; original: string; next: string }[] =>
  todoBlocks(lines)
    .filter((b) => parseTask(b.raw).epic === from)
    .map((b) => ({ line: b.line, original: b.raw, next: setEpicLine(b.raw, to) }));

export interface EpicNoteTask {
  status: string;
  key: string;
  taskId: string | null;
  epic: string | null;
  due: string | null;
  /** 表示用の本文（エピックの詳細の完了一覧に出す）。無ければ key を出す */
  body?: string;
}

export interface EpicNote {
  date: string;
  tasks: EpicNoteTask[];
}

export interface EpicSummary {
  name: string;
  /** 数えたタスクの数（完了 + 表示中のノートにある未完了） */
  total: number;
  /** 完了（x / X）の数 */
  done: number;
  /** 表示中のノートにある未完了のタスクのうち、一番近い期限（YYYY-MM-DD の形のものだけ）。無ければ null */
  nextDue: string | null;
  /**
   * 完了したタスク（エピックの詳細に出す）。完了日（完了の行として続けて現れた一番古いノートの日付）の新しい順。
   * 同じ日の中はノートの行順
   */
  completed: EpicDoneTask[];
}

export interface EpicDoneTask {
  body: string;
  taskId: string | null;
  due: string | null;
  /** 完了にした日（完了の行として続けて現れた一番古いノートの日付） */
  doneDate: string;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

interface DoneTrack {
  item: EpicDoneTask;
  /** 古いノートで未完了の行が出た（完了日はそれより後で確定） */
  frozen: boolean;
}

/**
 * notes は新しい順（先頭が表示中のノート）。タスクごとに一番新しい出現だけを見る。
 * - 同じタスクは行の ID で見分け、ID の無い行は照合キーで見分ける。ID のある行を見たら、そのキーも見たことにする
 *   （ID を後から付けたタスクの、ID の無い古い行を別のタスクとして数えない。同じ本文でも ID が違えば別のタスク）
 * - 一番新しい出現にエピックが無ければ数えない（エピックを外したタスク）
 * - 取り消し（-）は数えない
 * - 完了（x / X）は、どのノートにあっても数える
 * - aliases（以前の名前 → 今の名前。エピックのコンテキストに残した名前の変更の履歴）で、前の名前の行を今の名前にまとめる
 * - 未完了は、表示中のノート（先頭）にあるものだけ数える。carry-todos は未完了を毎日繰り越すので、
 *   表示中のノートに無い未完了は消したタスクとみなす
 */
export const epicStats = (notes: EpicNote[], aliases: ReadonlyMap<string, string> = new Map()): EpicSummary[] => {
  // 見たタスク（ID → 完了の記録、キー → 完了の記録）。完了として数えたタスクだけ記録を持ち、それより古いノートで
  // 完了の行が続く間は完了日を古い方へずらす（未完了の行が出たらそこで止める）
  const seenIds = new Map<string, DoneTrack | null>();
  const seenKeys = new Map<string, DoneTrack | null>();
  const byName = new Map<string, EpicSummary>();
  const isDone = (s: string) => s === 'x' || s === 'X';
  // 表示中のノートで使われている名前は、以前の名前と同じでも今のエピックとして扱い、付け替えない
  // （名前を変えた後に同じ名前を新しく使い始めた場合。付け替えると一覧・絞り込み・名前の変更とずれる）
  const live = new Set((notes[0]?.tasks ?? []).map((t) => t.epic).filter((e): e is string => !!e));
  notes.forEach((note, i) => {
    for (const t of note.tasks) {
      const seen = t.taskId ? seenIds : seenKeys;
      const id = t.taskId ?? t.key;
      if (seen.has(id)) {
        const tr = seen.get(id);
        if (tr && !tr.frozen) {
          if (isDone(t.status)) tr.item.doneDate = note.date;
          else tr.frozen = true;
        }
        continue;
      }
      let track: DoneTrack | null = null;
      const done = isDone(t.status);
      const epic = t.epic ? (live.has(t.epic) ? t.epic : (aliases.get(t.epic) ?? t.epic)) : null;
      if (epic && t.status !== '-' && (done || i === 0)) {
        let s = byName.get(epic);
        if (!s) {
          s = { name: epic, total: 0, done: 0, nextDue: null, completed: [] };
          byName.set(epic, s);
        }
        s.total++;
        if (done) {
          s.done++;
          track = { item: { body: t.body ?? t.key, taskId: t.taskId, due: t.due, doneDate: note.date }, frozen: false };
          s.completed.push(track.item);
        } else if (t.due && DATE_RE.test(t.due) && (s.nextDue === null || t.due < s.nextDue)) s.nextDue = t.due;
      }
      seen.set(id, track);
      // ID のある行を見たら、そのキーも見たことにする（ID の無い古い行を別のタスクとして数えない）
      if (t.taskId && !seenKeys.has(t.key)) seenKeys.set(t.key, track);
    }
  });
  for (const s of byName.values()) {
    // 完了日の新しい順（安定ソートなので、同じ日はノートの行順のまま）
    s.completed.sort((a, b) => (a.doneDate < b.doneDate ? 1 : a.doneDate > b.doneDate ? -1 : 0));
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name, 'ja'));
};
