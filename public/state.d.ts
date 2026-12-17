// public/state.js の型（src/state.test.ts から読むため）
export declare const wikiText: (s: string) => string;
export declare const sameJson: (a: unknown, b: unknown) => boolean;

/** mergeState が見る state の形（ポーリングの /api/state の応答） */
export interface MergeableState {
  tasks: { id: string }[];
  contexts: Record<string, unknown>;
  orphans: unknown;
  duplicateIds: unknown;
  done: unknown;
  epicContexts?: { id: string }[];
}
export declare const mergeState: <T extends MergeableState>(prev: T | null | undefined, next: T) => T;

export declare const STATUS_LABEL: Record<string, string>;
export declare const statusLabel: (c: string) => string;

export type TimelineEvent =
  | { date: string; type: 'added'; status: string; due: string | null }
  | { date: string; type: 'due_changed'; from: string | null; to: string | null }
  | { date: string; type: 'children_changed'; added: string[]; removed: string[] }
  | { date: string; type: 'status_changed'; from: string; to: string };
/** 未知の type はそのまま type を返す */
export declare const eventText: (e: TimelineEvent | { type: string }) => string;
export declare const EVENT_TITLE: Record<TimelineEvent['type'], string>;

export interface TimelineLogEntry {
  id: string;
  date: string;
  text: string;
}
export type TimelineItem =
  | { kind: 'auto'; date: string; order: number; event: TimelineEvent }
  | { kind: 'log'; date: string; order: number; entry: TimelineLogEntry };
export declare const mergeTimeline: (
  history: { events: ({ date: string; type: string } | TimelineEvent)[] } | null | undefined,
  log: TimelineLogEntry[] | null | undefined,
) => TimelineItem[];
