// public/done.js の型（src/done.test.ts から読むため）
export interface DoneDay {
  date: string;
  count: number;
}
export interface DoneWeek {
  start: string;
  end: string;
  count: number;
  days: number;
}
export declare const weekStart: (date: string) => string;
export declare const weeklyTotals: (days: DoneDay[] | null | undefined) => DoneWeek[];
export declare const doneSummary: (days: DoneDay[] | null | undefined) => {
  total: number;
  perDay: number;
  activeDays: number;
  days: number;
  best: DoneDay | null;
};
