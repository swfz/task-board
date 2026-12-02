// 完了の実績（日ごとに何件のタスクを完了にしたか）。一覧の上の件数の行に出す
import { shiftDate } from './todo.ts';

export interface DoneDay {
  date: string;
  count: number;
}

export interface DoneStats {
  /** 古い順。今日を含む直近 DONE_DAYS 日 */
  days: DoneDay[];
  /** 今日完了にした件数 */
  today: number;
  /** 今日を含む直近 7 日の件数 */
  week: number;
}

/** グラフに出す日数 */
export const DONE_DAYS = 14;
/** グラフより前に遡って読む日数。期間の頭の日に、それ以前に完了済みの行を「その日の完了」と数えないため */
export const DONE_LOOKBACK_DAYS = 14;

export interface NoteTasks {
  date: string;
  tasks: { status: string; key: string; taskId: string | null }[];
}

/**
 * ノートを古い順にたどり、タスクが初めて完了（x / X）の状態で現れた日を「完了した日」として数える。
 * 同じタスクは行の ID で見分ける。ID の無い行は照合キー（本文）で見分ける。
 * - ID のある行: 同じ ID を見ていれば数えない。ID が無いまま同じキーで完了していた行があれば、ID を後から付けたものとみなして数えない
 *   （そのキーはその ID に引き継いだので、以後の別 ID の同じ本文（毎日の「日報」など）は別のタスクとして数える）
 * - ID の無い行: ID の無いまま同じキーで完了していた行があれば数えない（ID の無い同じ本文の繰り返しは 1 回しか数えられない）
 * 完了したタスクは carry-todos で繰り越されないので、ふつうは完了にした日のノートにだけ完了の行がある
 */
export const doneStats = (notes: NoteTasks[], today: string, days = DONE_DAYS): DoneStats => {
  const from = shiftDate(today, -(days - 1));
  const counts = new Map<string, number>();
  const seenIds = new Set<string>();
  // ID の無い行で完了を見たキー
  const seenBareKeys = new Set<string>();
  for (const note of [...notes].sort((a, b) => a.date.localeCompare(b.date))) {
    if (note.date > today) continue;
    for (const t of note.tasks) {
      if (t.status !== 'x' && t.status !== 'X') continue;
      if (t.taskId) {
        if (seenIds.has(t.taskId)) continue;
        seenIds.add(t.taskId);
        if (seenBareKeys.delete(t.key)) continue;
      } else {
        if (seenBareKeys.has(t.key)) continue;
        seenBareKeys.add(t.key);
      }
      if (note.date >= from) counts.set(note.date, (counts.get(note.date) ?? 0) + 1);
    }
  }
  const list: DoneDay[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const date = shiftDate(today, -i);
    list.push({ date, count: counts.get(date) ?? 0 });
  }
  return {
    days: list,
    today: counts.get(today) ?? 0,
    week: list.slice(-7).reduce((n, d) => n + d.count, 0),
  };
};
