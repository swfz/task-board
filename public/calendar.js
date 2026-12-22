// カレンダー表示（月のマス目・日付ごとの振り分け・月の移動）の計算。純関数。
// 画面（app.js）と単体テスト（src/calendar.test.ts）の両方から読む。ビルドなしでブラウザから読むので素の JS にし、型は隣の calendar.d.ts に書く。
// 日付は YYYY-MM-DD、月は YYYY-MM の文字列で扱い、計算は UTC でする（ブラウザのタイムゾーンに左右されない）
import { daysBetween } from './due.js';
import { holidayName } from './holiday.js';

const DAY_MS = 86400000;
/** 常に 6 週分を出す（月によって週の数が変わると、下の一覧が上下に動くため） */
export const CALENDAR_DAYS = 42;
/** マスに出すタスクの行数。超えたら最後の 1 行を「+N」にする */
export const CELL_LINES = 3;

export const monthOf = (date) => date.slice(0, 7);

/** n か月ずらした月 */
export const shiftMonth = (month, n) => {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
};

/** その月のマス目の日付（日曜始まり・42 日。前後の月の日を含む） */
export const calendarDates = (month) => {
  const first = Date.parse(`${month}-01T00:00:00Z`);
  const start = first - new Date(first).getUTCDay() * DAY_MS;
  return Array.from({ length: CALENDAR_DAYS }, (_, i) => new Date(start + i * DAY_MS).toISOString().slice(0, 10));
};

/** 月を移したときに選ぶ日。今日を含む月なら今日、それ以外は 1 日 */
export const defaultDay = (month, today) => (monthOf(today) === month ? today : `${month}-01`);

const isClosed = (t) => t.checked || t.status === '-';
/** 実在する日付か（2026-02-31 のような期限はマスに置けない） */
const isDate = (d) => !!d && daysBetween(d, d) === 0;

/**
 * 月のマス目にタスクを振り分ける。
 * - days: 42 日分。tasks はノートの行順。open はまだやっていないタスク（完了・取り消しを除く）の数。
 *   shown はマスに出すタスク（まだやっていないものを先に）、rest は入りきらない数
 * - before / after: マス目に入らない、前・後の期限のまだやっていないタスクの数
 * - undated: 期限が無い・日付として読めないタスク
 */
export const buildCalendar = (tasks, month, today) => {
  const dates = calendarDates(month);
  const byDate = new Map(dates.map((d) => [d, []]));
  const undated = [];
  let before = 0;
  let after = 0;
  for (const t of tasks) {
    if (!isDate(t.due)) undated.push(t);
    else if (byDate.has(t.due)) byDate.get(t.due).push(t);
    else if (isClosed(t)) continue;
    else if (t.due < dates[0]) before++;
    else after++;
  }
  const days = dates.map((date, i) => {
    const list = byDate.get(date);
    const open = list.filter((t) => !isClosed(t));
    const sorted = [...open, ...list.filter(isClosed)];
    const shown = sorted.length > CELL_LINES ? sorted.slice(0, CELL_LINES - 1) : sorted;
    return {
      date,
      weekday: i % 7,
      inMonth: monthOf(date) === month,
      isToday: date === today,
      holiday: holidayName(date),
      tasks: list,
      open: open.length,
      shown,
      rest: sorted.length - shown.length,
    };
  });
  return { days, before, after, undated };
};
