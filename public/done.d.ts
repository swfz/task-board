// public/done.js の型（src/done.test.ts から読むため）
export interface DoneDay {
  date: string;
  count: number;
  added?: number;
  open?: number | null;
}
export interface DoneWeek {
  start: string;
  end: string;
  count: number;
  added: number;
  open: number | null;
  days: number;
}
export declare const weekStart: (date: string) => string;
export declare const weeklyTotals: (days: DoneDay[] | null | undefined) => DoneWeek[];
export declare const doneSummary: (days: DoneDay[] | null | undefined) => {
  total: number;
  added: number;
  perDay: number;
  activeDays: number;
  days: number;
  best: DoneDay | null;
};
export declare const weeklyAverages: (weeks: DoneWeek[] | null | undefined) => {
  done: number;
  added: number;
  weeks: number;
};
export declare const openTrend: (
  weeks: DoneWeek[] | null | undefined,
) => { lo: number; hi: number; first: number; last: number } | null;
export interface LinePoint {
  x: number;
  y: number;
  w: DoneWeek;
}
export declare const linePoints: (
  weeks: DoneWeek[],
  trend: { lo: number; hi: number } | null | undefined,
) => (LinePoint | null)[];
export declare const lineSegments: (points: ({ x: number; y: number } | null)[]) => string[];
