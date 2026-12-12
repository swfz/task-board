// public/epic-timeline.js の型（src/epic-timeline.test.ts から読むため）
export interface TimelineEventInput {
  date: string;
  type: string;
  from?: string | null;
  to?: string | null;
  added?: string[];
  removed?: string[];
}
export interface TimelineTaskInput {
  rowId?: string | null;
  taskId?: string | null;
  key?: string;
  body?: string;
  done: boolean;
  due?: string | null;
  addedDate?: string | null;
  doneDate?: string | null;
  lastDate?: string | null;
  truncated?: boolean;
  events?: TimelineEventInput[];
  log?: { date: string; text: string }[];
  sessions?: { id: string; date: string; note: string }[];
}
export interface TimelineRange {
  start: string;
  end: string;
  days: number;
}
export interface DayMark {
  date: string;
  work: boolean;
  left: number;
  lines: string[];
  title: string;
}
export interface DueMark {
  date: string;
  left: number;
  overdue: boolean;
  late: boolean;
  beyond: boolean;
}
export interface AxisTick {
  date: string;
  left: number;
  align: 'start' | 'center' | 'end';
}
export interface TimelineRow<T extends TimelineTaskInput = TimelineTaskInput> {
  task: T;
  start: string;
  end: string;
  bar: { left: number; width: number };
  marks: DayMark[];
  due: DueMark | null;
}
export declare const isDate: (s: unknown) => s is string;
export declare const dayDiff: (a: string, b: string) => number;
export declare const taskStart: (t: TimelineTaskInput, today: string) => string;
export declare const taskEnd: (t: TimelineTaskInput, today: string) => string;
export declare const timelineRange: (tasks: TimelineTaskInput[] | null | undefined, today: string) => TimelineRange;
export declare const dayCenter: (range: TimelineRange, date: string) => number;
export declare const barSpan: (range: TimelineRange, from: string, to: string) => { left: number; width: number };
export declare const eventText: (e: TimelineEventInput) => string;
export declare const dayMarks: (task: TimelineTaskInput, range: TimelineRange) => DayMark[];
export declare const dueMark: (task: TimelineTaskInput, range: TimelineRange, today: string) => DueMark | null;
export declare const sortTimeline: <T extends TimelineTaskInput>(tasks: T[] | null | undefined, today: string) => T[];
export declare const axisTicks: (range: TimelineRange) => AxisTick[];
export declare const buildTimeline: <T extends TimelineTaskInput>(
  data: { noteDate: string | null; tasks: T[] } | null | undefined,
) => { range: TimelineRange; ticks: AxisTick[]; rows: TimelineRow<T>[] } | null;
