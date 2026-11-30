// コンテキストとタスクの照合（行の ID の一致 → 本文の一致の順）と、未紐付けの再紐付け候補を出すための類似度。

import type { ContextStatus, TaskContext } from './context.ts';

export interface MatchTarget {
  key: string;
  checked: boolean;
  /** 行の `[id:: ]`。無ければ null / undefined */
  taskId?: string | null;
}

/** 照合で分かった、コンテキストの task / taskId の書き換え */
export interface Binding {
  id: string;
  /** ID で紐付き、本文（キー）が変わっていたときの今のキー */
  task?: string;
  /** 本文の一致で紐付いた行の ID（コンテキストに記録する） */
  taskId?: string;
}

export interface ReconcileResult {
  /** タスクの添字 → コンテキスト */
  linked: Map<number, TaskContext>;
  /** status を変える必要があるもの（変わるものだけ） */
  changes: { id: string; status: ContextStatus }[];
  /** task / taskId を書き換える必要があるもの（変わるものだけ） */
  bindings: Binding[];
  orphans: TaskContext[];
  /** 2 行以上に書かれている ID（先頭の行だけを ID で紐付ける） */
  duplicateIds: string[];
}

/** 過去のノートで完了した行のキーと ID */
export interface PastDone {
  keys: Set<string>;
  ids: Set<string>;
}

const EMPTY_PAST: PastDone = { keys: new Set(), ids: new Set() };

/**
 * 照合ルール
 * 1. コンテキストの taskId と行の ID が一致すれば紐付ける。本文が変わっていれば task を今のキーに更新する
 *    （同じ ID の行が複数あるときは先頭の行だけ）
 * 2. ID で紐付かなかったものは本文の一致（同じキーの先頭の行）。行に ID があれば taskId を記録する
 *    （ただし重複 ID の 2 行目以降の ID は記録しない。記録すると次の照合で先頭の行へ付け替わってしまう）
 * - 1 つのタスクに紐付くコンテキストは 1 つ（ID の一致を優先し、同じ段階の中では作成順で先のもの）
 * - 紐付いたら、タスクが完了なら done、未完了なら active
 * - 紐付かず、すでに done / deleted（Web から削除したタスク）のものはそのまま（一覧には出さない）
 * - 紐付かず、過去のノートに同じキーか同じ ID の完了行があれば done、無ければ orphan
 */
export const reconcile = (
  tasks: MatchTarget[],
  contexts: TaskContext[],
  pastDone: PastDone | Set<string> = EMPTY_PAST,
): ReconcileResult => {
  const past = pastDone instanceof Set ? { keys: pastDone, ids: new Set<string>() } : pastDone;
  const firstByKey = new Map<string, number>();
  const firstById = new Map<string, number>();
  const dupIds = new Set<string>();
  tasks.forEach((t, i) => {
    if (!firstByKey.has(t.key)) firstByKey.set(t.key, i);
    if (t.taskId) {
      if (firstById.has(t.taskId)) dupIds.add(t.taskId);
      else firstById.set(t.taskId, i);
    }
  });
  const linked = new Map<number, TaskContext>();
  const linkedCtx = new Map<string, number>();
  const bindings = new Map<string, Binding>();

  // 1. ID の一致
  for (const c of contexts) {
    if (!c.taskId) continue;
    const idx = firstById.get(c.taskId);
    if (idx === undefined || linked.has(idx)) continue;
    linked.set(idx, c);
    linkedCtx.set(c.id, idx);
    if (tasks[idx].key !== c.task) bindings.set(c.id, { id: c.id, task: tasks[idx].key });
  }
  // 2. 本文の一致
  for (const c of contexts) {
    if (linkedCtx.has(c.id)) continue;
    const idx = firstByKey.get(c.task);
    if (idx === undefined || linked.has(idx)) continue;
    linked.set(idx, c);
    linkedCtx.set(c.id, idx);
    const tid = tasks[idx].taskId;
    if (tid && firstById.get(tid) === idx && c.taskId !== tid) bindings.set(c.id, { id: c.id, taskId: tid });
  }

  const changes: { id: string; status: ContextStatus }[] = [];
  const orphans: TaskContext[] = [];
  for (const c of contexts) {
    const idx = linkedCtx.get(c.id);
    let status: ContextStatus;
    if (idx !== undefined) {
      status = tasks[idx].checked ? 'done' : 'active';
    } else if (c.status === 'deleted') {
      status = 'deleted';
    } else if (c.status === 'done' || past.keys.has(c.task) || (!!c.taskId && past.ids.has(c.taskId))) {
      status = 'done';
    } else {
      status = 'orphan';
    }
    if (status !== c.status) changes.push({ id: c.id, status });
    if (status === 'orphan') orphans.push({ ...c, status });
  }
  return { linked, changes, bindings: [...bindings.values()], orphans, duplicateIds: [...dupIds] };
};

const bigrams = (s: string): Set<string> => {
  const t = s.toLowerCase().replace(/\s+/g, ' ');
  const out = new Set<string>();
  if (t.length === 1) out.add(t);
  for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2));
  return out;
};

/** 文字 bigram の Jaccard 係数（0〜1） */
export const similarity = (a: string, b: string): number => {
  const x = bigrams(a);
  const y = bigrams(b);
  if (x.size === 0 && y.size === 0) return 1;
  let inter = 0;
  for (const g of x) if (y.has(g)) inter++;
  return inter / (x.size + y.size - inter);
};

/** 類似度の高い順に上位 n 件のタスク添字 */
export const topCandidates = (key: string, tasks: { key: string }[], n = 3): { index: number; score: number }[] =>
  tasks
    .map((t, index) => ({ index, score: similarity(key, t.key) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, n);

/**
 * 本文を編集した行に紐付いていたコンテキストの ID。
 * 画面の状態で行が見つかればその紐付けだけを使う（同じキーの 2 行目を編集して、先頭行のコンテキストを奪わない）。
 * 行が見つからないときだけ、キーが一致するコンテキストを探す
 */
export const contextToFollow = (
  tasks: { line: number; raw: string; contextId: string | null }[] | undefined,
  line: number,
  raw: string,
  contexts: { id: string; task: string }[],
  oldKey: string,
): string | null => {
  const view = tasks?.find((t) => t.line === line && t.raw === raw);
  if (view) return view.contextId;
  return contexts.find((c) => c.task === oldKey)?.id ?? null;
};
