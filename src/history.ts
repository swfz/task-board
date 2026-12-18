// タスクの履歴（追加日と変化のあった日）を、デイリーノートを過去へ遡って組み立てる。
// 照合: タスクに ID（`[id:: ]`）があれば、各ノートで同じ ID のブロックを探す。ID が見つからないノートでは、
// その時点までに見えていた本文のキー（直近に見つかったブロックのキー）で本文の一致に切り替える。
// ID の無いタスクは本文の正規化キーの一致だけで追う（文言を直した日より前は追えない）。
// 計算は詳細ペインでタスクを選んだとき（get）と、一覧の追加日を取るとき（addedDates。状態の version が進んだときだけ）に行い、
// ポーリングや一覧の再構築からは呼ばない。

import type { NoteFile, Vault } from './vault.ts';
import type { TodoBlock } from './todo.ts';
import { parseTask, todoBlocks } from './todo.ts';

/** キーが見つからないノートがこの件数続いたら遡るのをやめる（休日や Todo の無い日を挟んでも途切れないように） */
export const MAX_MISSES = 7;
/** 遡るノートの上限 */
export const MAX_NOTES = 400;
const CACHE_MAX = 200;

export interface Snapshot {
  status: string;
  due: string | null;
  /** サブ項目の本文（前後の空白と先頭の `- ` を除いたもの） */
  children: string[];
}

export type HistoryEvent =
  | { date: string; type: 'added'; status: string; due: string | null }
  | { date: string; type: 'due_changed'; from: string | null; to: string | null }
  | { date: string; type: 'children_changed'; added: string[]; removed: string[] }
  | { date: string; type: 'status_changed'; from: string; to: string };

export interface TaskHistory {
  key: string;
  /** 行の ID で遡ったときの ID。本文の一致だけで遡ったときは null */
  taskId: string | null;
  /** 遡り始めたノート（表示中のノート）の日付 */
  noteDate: string;
  /** 遡って見つかった最も古いノートの日付。1 件も見つからなければ null */
  addedDate: string | null;
  /** 上限（MAX_NOTES 件）で打ち切り、さらに古いノートが残っている */
  truncated: boolean;
  /** 読んだノートの件数 */
  scanned: number;
  /** キーが見つかったノートの件数 */
  found: number;
  /** 古い順 */
  events: HistoryEvent[];
}

const childText = (line: string): string => line.trim().replace(/^- /, '');

export const snapshotOf = (b: TodoBlock): Snapshot => {
  const t = parseTask(b.raw);
  return { status: t.status, due: t.due, children: b.children.map(childText) };
};

/** a にあって b に無いもの（多重集合の差。並びは a の順） */
const multisetMinus = (a: string[], b: string[]): string[] => {
  const left = new Map<string, number>();
  for (const x of b) left.set(x, (left.get(x) ?? 0) + 1);
  const out: string[] = [];
  for (const x of a) {
    const n = left.get(x) ?? 0;
    if (n > 0) left.set(x, n - 1);
    else out.push(x);
  }
  return out;
};

export interface ScanEntry {
  date: string;
  snap: Snapshot | null;
}

/**
 * 新しい順に並んだ走査結果から、古い順のイベント列を作る。
 * 隣り合う「見つかったノート」どうしを比べる（間の見つからないノートは飛ばし、イベントにはしない）
 */
export const buildEvents = (newestFirst: ScanEntry[]): HistoryEvent[] => {
  const entries = [...newestFirst].reverse();
  const events: HistoryEvent[] = [];
  let prev: Snapshot | null = null;
  for (const { date, snap } of entries) {
    if (!snap) continue;
    if (!prev) {
      events.push({ date, type: 'added', status: snap.status, due: snap.due });
    } else {
      if (prev.status !== snap.status)
        events.push({ date, type: 'status_changed', from: prev.status, to: snap.status });
      if (prev.due !== snap.due) events.push({ date, type: 'due_changed', from: prev.due, to: snap.due });
      const added = multisetMinus(snap.children, prev.children);
      const removed = multisetMinus(prev.children, snap.children);
      if (added.length || removed.length) events.push({ date, type: 'children_changed', added, removed });
    }
    prev = snap;
  }
  return events;
};

export interface ScanResult {
  entries: ScanEntry[];
  truncated: boolean;
  /** 走査を止めた時点で、まだ遡れるノートが残っていたか（キャッシュの検証用） */
  hasMore: boolean;
}

/**
 * dates（新しい順）を先頭から読み、キーのブロックを探す。
 * 見つからないノートが maxMisses 件続いたら止め、maxNotes 件読んだら打ち切る
 */
/**
 * find がこれを返したノートは「Todo が 1 件も無いノート」（休日など）。見つからなかった扱いにするが、
 * タスクが消えた証拠ではないので、連続で見つからない件数（maxMisses）には数えない
 */
export const NO_TODO = Symbol('no-todo');

export const scan = async (
  datesNewestFirst: string[],
  find: (date: string) => Promise<Snapshot | null | typeof NO_TODO>,
  maxMisses = MAX_MISSES,
  maxNotes = MAX_NOTES,
): Promise<ScanResult> => {
  const entries: ScanEntry[] = [];
  let misses = 0;
  for (const date of datesNewestFirst) {
    if (entries.length >= maxNotes) return { entries, truncated: true, hasMore: true };
    const found = await find(date);
    if (found === NO_TODO) {
      entries.push({ date, snap: null });
      continue;
    }
    entries.push({ date, snap: found });
    misses = found ? 0 : misses + 1;
    if (misses >= maxMisses) return { entries, truncated: false, hasMore: entries.length < datesNewestFirst.length };
  }
  return { entries, truncated: false, hasMore: false };
};

export const summarize = (key: string, noteDate: string, r: ScanResult, taskId: string | null = null): TaskHistory => {
  const hits = r.entries.filter((e) => e.snap);
  return {
    key,
    taskId,
    noteDate,
    addedDate: hits.length ? hits[hits.length - 1].date : null,
    truncated: r.truncated,
    scanned: r.entries.length,
    found: hits.length,
    events: buildEvents(r.entries),
  };
};

interface CacheEntry {
  noteDate: string;
  /** 読んだノートの日付と mtime（見つからなかったノートも含む） */
  deps: { date: string; mtime: number }[];
  hasMore: boolean;
  result: TaskHistory;
}

interface NoteIndex {
  /** ID → その ID の先頭のブロック */
  byId: Map<string, TodoBlock>;
  /** キー → 同じキーのブロック（行順） */
  byKey: Map<string, { block: TodoBlock; taskId: string | null }[]>;
}

/**
 * ノートの中でタスクのブロックを探す。
 * - taskId があれば、まず同じ ID の先頭のブロック
 * - 無ければ keys（新しく見えた順に後ろへ積んだもの）を後ろから順に、同じキーの先頭のブロック。
 *   taskId があるときは別の ID を持つ行を別のタスクとして飛ばす（taskId が無いタスクは従来どおり ID を見ない）
 */
export const findBlock = (index: NoteIndex, taskId: string | null, keys: string[]): TodoBlock | null => {
  if (taskId) {
    const b = index.byId.get(taskId);
    if (b) return b;
  }
  for (let i = keys.length - 1; i >= 0; i--) {
    const hit = index.byKey.get(keys[i])?.find((x) => !taskId || x.taskId === null || x.taskId === taskId);
    if (hit) return hit.block;
  }
  return null;
};

export const indexNote = (blocks: TodoBlock[]): NoteIndex => {
  const byId = new Map<string, TodoBlock>();
  const byKey = new Map<string, { block: TodoBlock; taskId: string | null }[]>();
  for (const b of blocks) {
    const t = parseTask(b.raw);
    if (t.taskId && !byId.has(t.taskId)) byId.set(t.taskId, b);
    byKey.set(t.key, [...(byKey.get(t.key) ?? []), { block: b, taskId: t.taskId }]);
  }
  return { byId, byKey };
};

/**
 * 遡り始めるノートの日付と ID（無ければキー）ごとに結果を持ち、関係するノートの mtime が変わるまで使い回す。
 * 起点の日付は通常は表示中のノートの日付だが、エピックのタイムラインでは過去のノートの完了タスクを最後に現れたノートから遡る。
 * 起点ごとに分けて持つので、同じタスクを違う起点で引いても互いに潰し合わない
 */
export class HistoryService {
  private cache = new Map<string, CacheEntry>();
  /** ノートごとのブロックの索引。readNote が同じオブジェクトを返す間（mtime が同じ間）だけ有効 */
  private blockIndex = new WeakMap<NoteFile, NoteIndex>();
  readonly vault: Vault;
  readonly maxMisses: number;
  readonly maxNotes: number;

  constructor(vault: Vault, maxMisses = MAX_MISSES, maxNotes = MAX_NOTES) {
    this.vault = vault;
    this.maxMisses = maxMisses;
    this.maxNotes = maxNotes;
  }

  private index(note: NoteFile): NoteIndex {
    let m = this.blockIndex.get(note);
    if (!m) {
      m = indexNote(todoBlocks(note.lines));
      this.blockIndex.set(note, m);
    }
    return m;
  }

  private async candidates(noteDate: string): Promise<string[]> {
    return (await this.vault.listDates()).filter((d) => d <= noteDate).reverse();
  }

  private async isFresh(c: CacheEntry, noteDate: string, dates: string[]): Promise<boolean> {
    if (c.noteDate !== noteDate) return false;
    // 読んだ範囲の日付の並びと、その先にノートが残っているかが同じであること
    if (dates.length < c.deps.length || c.deps.some((d, i) => dates[i] !== d.date)) return false;
    if (dates.length > c.deps.length !== c.hasMore) return false;
    for (const d of c.deps) {
      if ((await this.vault.noteMtime(d.date)) !== d.mtime) return false;
    }
    return true;
  }

  /**
   * 一覧の各行の追加日（行の id → 追加日）。get と同じ遡り方（ID → 見えていた本文のキー、Todo の無いノートは連続の件数に数えない、
   * maxMisses・maxNotes）で、全行を 1 回の遡りでまとめて求める。ノートは 1 件ずつ 1 回だけ読む（行ごとに遡り直さない）。
   * 全行が止まったら読むのをやめる。見つからなければ addedDate は null
   */
  async addedDates(
    tasks: { id: string; key: string; taskId: string | null }[],
    noteDate: string,
  ): Promise<Record<string, { addedDate: string | null; truncated: boolean }>> {
    const dates = await this.candidates(noteDate);
    const st = tasks.map((t) => ({
      t,
      keys: [t.key],
      misses: 0,
      read: 0,
      oldest: null as string | null,
      truncated: false,
      done: false,
    }));
    for (const date of dates) {
      const live = st.filter((s) => !s.done);
      if (live.length === 0) break;
      const index = this.index(await this.vault.readNote(date));
      const noTodo = index.byKey.size === 0;
      for (const s of live) {
        if (s.read >= this.maxNotes) {
          s.truncated = true;
          s.done = true;
          continue;
        }
        s.read++;
        if (noTodo) continue;
        const b = findBlock(index, s.t.taskId, s.keys);
        if (b) {
          s.misses = 0;
          s.oldest = date;
          const k = parseTask(b.raw).key;
          if (s.keys[s.keys.length - 1] !== k) s.keys.push(k);
        } else if (++s.misses >= this.maxMisses) {
          s.done = true;
        }
      }
    }
    const out: Record<string, { addedDate: string | null; truncated: boolean }> = {};
    for (const s of st) out[s.t.id] = { addedDate: s.oldest, truncated: s.truncated };
    return out;
  }

  /**
   * 表示中のノートより前のノートを新しい順に読み、同じ ID の行（先頭のブロック）を探す。最初に見つかったもの（最も新しい）を返す。
   * どこで消えたか分からないので、見つからないノートが続いても止めない（読むのは maxNotes 件まで）。無ければ null
   */
  async findById(taskId: string, noteDate: string): Promise<{ date: string; block: TodoBlock } | null> {
    const dates = (await this.candidates(noteDate)).filter((d) => d < noteDate).slice(0, this.maxNotes);
    for (const date of dates) {
      const block = this.index(await this.vault.readNote(date)).byId.get(taskId);
      if (block) return { date, block };
    }
    return null;
  }

  /**
   * noteDate（遡り始めるノートの日付。その日以前のノートを新しい順に読む）から遡る。
   * taskId があれば ID で遡り、ID が見つからないノートでは本文の一致に切り替える。無ければ key の一致だけ
   */
  async get(key: string, noteDate: string, taskId: string | null = null): Promise<TaskHistory> {
    const cacheKey = `${noteDate}\u0000${taskId ? `id:${taskId}` : `key:${key}`}`;
    const dates = await this.candidates(noteDate);
    const hit = this.cache.get(cacheKey);
    if (hit && hit.result.key === key && (await this.isFresh(hit, noteDate, dates))) return hit.result;

    const deps: CacheEntry['deps'] = [];
    // その時点までに見えていた本文のキー（新しく見えたものを後ろへ）
    const keys = [key];
    const r = await scan(
      dates,
      async (date) => {
        const note = await this.vault.readNote(date);
        deps.push({ date, mtime: note.mtime });
        const index = this.index(note);
        if (index.byKey.size === 0) return NO_TODO;
        const b = findBlock(index, taskId, keys);
        if (!b) return null;
        const k = parseTask(b.raw).key;
        if (keys[keys.length - 1] !== k) keys.push(k);
        return snapshotOf(b);
      },
      this.maxMisses,
      this.maxNotes,
    );
    const result = summarize(key, noteDate, r, taskId);
    // 内容が同じなら前の結果の参照を返す
    const same = hit && JSON.stringify(hit.result) === JSON.stringify(result) ? hit.result : result;
    this.cache.delete(cacheKey);
    this.cache.set(cacheKey, { noteDate, deps, hasMore: r.hasMore, result: same });
    if (this.cache.size > CACHE_MAX) this.cache.delete(this.cache.keys().next().value!);
    return same;
  }
}
