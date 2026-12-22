// public/kanban.js の型（src/todo.ts と src/kanban.test.ts から読むため）
export type ColumnId = 'todo' | 'doing' | 'waiting' | 'done';
export interface KanbanColumn {
  id: ColumnId;
  status: string;
  label: string;
}
export declare const COLUMNS: KanbanColumn[];
export declare const CANCELED: string;
export declare const isColumnStatus: (status: string) => boolean;
export declare const columnOf: (status: string) => KanbanColumn | null;
export declare const unknownMark: (status: string) => string | null;
export declare const kanbanColumns: <T extends { status: string }>(tasks: T[]) => (KanbanColumn & { tasks: T[] })[];

export interface Rect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}
export declare const columnAt: (x: number, y: number, rects: (Rect & { id: string })[], board: Rect) => string | null;

export interface GrabbedTask {
  line: number;
  raw: string;
  status: string;
  taskId: string | null;
}
export declare const findGrabbed: <T extends GrabbedTask>(grabbed: GrabbedTask, tasks: T[]) => T | null;
