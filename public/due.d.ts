// public/due.js の型（src/due.test.ts から読むため）
export interface DueLabel {
  date: string;
  rel: string;
  text: string;
  title: string;
}
export declare const daysBetween: (from: string, to: string) => number;
export declare const relativeDays: (n: number) => string;
export declare const dueLabel: (due: string | null, today: string, checked: boolean) => DueLabel | null;
export declare const tomorrowSpan: (today: string) => number;
export declare const isNearDue: (due: string | null, today: string) => boolean;
export interface DueSummary {
  overdue: number;
  today: number;
  tomorrow: number;
  week: number;
  none: number;
}
export type DueFilter = 'overdue' | 'today' | 'tomorrow' | 'week' | 'none';
export declare const DUE_FILTERS: DueFilter[];
export declare const matchesDueFilter: (
  t: { due: string | null; group: string; checked: boolean; status: string },
  filter: DueFilter | null,
  today: string,
) => boolean;
export declare const matchesAnyDueFilter: (
  t: { due: string | null; group: string; checked: boolean; status: string },
  filters: DueFilter[],
  today: string,
) => boolean;
export declare const toggleDueFilter: (filters: DueFilter[], f: DueFilter) => DueFilter[];
export declare const dueSummary: (
  tasks: { due: string | null; group: string; checked: boolean; status: string }[] | null | undefined,
  today: string,
) => DueSummary;
export declare const openCount: (tasks: { checked: boolean; status: string }[] | null | undefined) => number;
export declare const ADDED_WITHIN_OPTIONS: { days: number | null; label: string }[];
export declare const addedWithin: (
  added: { addedDate: string; truncated?: boolean } | null | undefined,
  today: string,
  days: number | null,
) => boolean;
export declare const addedTodayCount: (
  tasks: { id: string }[] | null | undefined,
  added: Record<string, { addedDate: string; truncated?: boolean }> | null | undefined,
  today: string | null | undefined,
) => number | null;
