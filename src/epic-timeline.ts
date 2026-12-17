// エピックのタイムライン（GET /api/epic/timeline?name=）。エピックの各タスクの追加日・完了日・変化のあった日と、
// コンテキストの作業ログ・紐づけたセッションの日付をまとめて返す（画面はタスクごとに /api/task/history を叩かない）。
// 対象タスクは進み具合（epicStats）と同じ集合（epicMembers）。server.ts は import した時点でサーバーを起動するので、テストから呼べるようにここへ切り出している。

import type { BoardState, TaskView } from './board.ts';
import type { EpicMembers } from './epics.ts';
import type { HistoryEvent, HistoryService } from './history.ts';
import { mapLimit } from './pool.ts';

/** 遡りを同時に動かす数（ノートは readNote のキャッシュを共有するので、多くしても速くならない） */
const HISTORY_CONCURRENCY = 4;

/** タイムラインに出す自動イベント（added は帯の始まりなので印にしない） */
export type TimelineEvent = Exclude<HistoryEvent, { type: 'added' }>;

export interface EpicTimelineTask {
  /** 表示中のノートの行の id（TaskView.id）。表示中のノートに無い（過去のノートの完了）なら null */
  rowId: string | null;
  taskId: string | null;
  key: string;
  body: string;
  status: string;
  done: boolean;
  due: string | null;
  /** 作業の時系列で遡って見つかった最も古いノートの日付。見つからなければ null */
  addedDate: string | null;
  /** 完了日（完了の行として続けて現れた一番古いノートの日付）。未完了なら null */
  doneDate: string | null;
  /** 一番新しい出現のノートの日付（遡りの起点。未完了は表示中のノート） */
  lastDate: string;
  /** 遡りを上限で打ち切った（さらに古いノートが残っている） */
  truncated: boolean;
  /** 自動イベント（状態・期限・サブ項目の変化）。古い順 */
  events: TimelineEvent[];
  /** コンテキストの作業ログ（記録順） */
  log: { date: string; text: string }[];
  /** コンテキストに紐づけたセッション（記録順） */
  sessions: { id: string; date: string; note: string }[];
}

export interface EpicTimeline {
  name: string;
  /** 表示中のノートの日付（横軸の右端） */
  noteDate: string;
  /** 未完了（表示中のノートの行順）→ 完了（完了日の新しい順）。画面が追加日の順に並べ直す */
  tasks: EpicTimelineTask[];
}

export interface EpicTimelineDeps {
  state: BoardState;
  history: Pick<HistoryService, 'get'>;
  members: ReadonlyMap<string, EpicMembers>;
}

type Ctx = BoardState['contexts'][string];

const logOf = (c: Ctx | null | undefined) => (c?.log ?? []).map((l) => ({ date: l.date, text: l.text }));
const sessionsOf = (c: Ctx | null | undefined) =>
  (c?.sessions ?? []).map((s) => ({ id: s.id, date: s.date, note: s.note }));

export const epicTimeline = async (deps: EpicTimelineDeps, name: string): Promise<EpicTimeline> => {
  const { state } = deps;
  const noteDate = state.note?.date ?? '';
  const m = deps.members.get(name);
  if (!state.note || !m) return { name, noteDate, tasks: [] };
  const ctxs = Object.values(state.contexts);
  // 表示中のノートに無いタスク（過去のノートの完了）は、照合で紐付いていないので ID を記録したコンテキストを読む（/api/task?id= と同じ）
  const ctxByTaskId = (taskId: string | null): Ctx | null =>
    taskId ? (ctxs.find((c) => c.taskId === taskId && c.status !== 'deleted') ?? null) : null;
  const ctxOfRow = (row: TaskView | undefined): Ctx | null =>
    row?.contextId ? (state.contexts[row.contextId] ?? null) : null;
  // 表示中のノートの行（行番号で突き合わせ、ずれていれば ID → キーの順で探す）
  const rowOf = (t: { line?: number | null; taskId: string | null; key: string }): TaskView | undefined =>
    state.tasks.find((r) => t.line != null && r.line === t.line && r.key === t.key) ??
    (t.taskId ? state.tasks.find((r) => r.taskId === t.taskId) : state.tasks.find((r) => r.key === t.key && !r.taskId));

  const items = [
    ...m.open.map((t) => ({ t, done: false as const })),
    ...[...m.completed]
      .sort((a, b) => (a.doneDate < b.doneDate ? 1 : a.doneDate > b.doneDate ? -1 : 0))
      .map((t) => ({ t, done: true as const })),
  ];
  const tasks = await mapLimit(items, HISTORY_CONCURRENCY, async (it): Promise<EpicTimelineTask> => {
    if (!it.done) {
      const t = it.t;
      const row = rowOf(t);
      const ctx = ctxOfRow(row) ?? ctxByTaskId(t.taskId);
      const h = await deps.history.get(t.key, noteDate, t.taskId);
      return {
        rowId: row?.id ?? null,
        taskId: t.taskId,
        key: t.key,
        body: t.body,
        status: t.status,
        done: false,
        due: t.due,
        addedDate: h.addedDate,
        doneDate: null,
        lastDate: noteDate,
        truncated: h.truncated,
        events: h.events.filter((e): e is TimelineEvent => e.type !== 'added'),
        log: logOf(ctx),
        sessions: sessionsOf(ctx),
      };
    }
    const t = it.t;
    // 完了は一番新しい出現のノートから遡る（表示中のノートから遡ると、見つからないノートが続いて途中で止まり、届かないことがある）
    const h = await deps.history.get(t.key, t.lastDate, t.taskId);
    const row = t.lastDate === noteDate ? rowOf({ taskId: t.taskId, key: t.key }) : undefined;
    const ctx = ctxByTaskId(t.taskId) ?? ctxOfRow(row);
    return {
      rowId: null,
      taskId: t.taskId,
      key: t.key,
      body: t.body,
      status: 'x',
      done: true,
      due: t.due,
      addedDate: h.addedDate,
      doneDate: t.doneDate,
      lastDate: t.lastDate,
      truncated: h.truncated,
      events: h.events.filter((e): e is TimelineEvent => e.type !== 'added'),
      log: logOf(ctx),
      sessions: sessionsOf(ctx),
    };
  });
  return { name, noteDate, tasks };
};
