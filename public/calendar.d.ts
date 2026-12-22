// public/calendar.js の型（src/calendar.test.ts から読むため）
export interface CalendarTask {
  due: string | null;
  checked: boolean;
  status: string;
}
export interface CalendarDay<T extends CalendarTask> {
  date: string;
  weekday: number;
  inMonth: boolean;
  isToday: boolean;
  holiday: string | null;
  tasks: T[];
  open: number;
  shown: T[];
  rest: number;
}
export interface Calendar<T extends CalendarTask> {
  days: CalendarDay<T>[];
  before: number;
  after: number;
  undated: T[];
}
export declare const CALENDAR_DAYS: number;
export declare const CELL_LINES: number;
export declare const monthOf: (date: string) => string;
export declare const shiftMonth: (month: string, n: number) => string;
export declare const calendarDates: (month: string) => string[];
export declare const defaultDay: (month: string, today: string) => string;
export declare const buildCalendar: <T extends CalendarTask>(tasks: T[], month: string, today: string) => Calendar<T>;
