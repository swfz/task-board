// public/order.js の型（src/order.test.ts から読むため）
export declare const isIdentity: (order: number[]) => boolean;
export declare const moveBlocksBefore: (n: number, picked: number[], before: number | null) => number[];
export declare const stepBlocks: (n: number, picked: number[], direction: 'up' | 'down') => number[];
export declare const rangeIds: (ids: string[], anchor: string | null, id: string) => string[];
export interface PickEntry {
  id: string;
  line: number;
  raw: string;
}
export declare const pickEntry: (t: PickEntry) => PickEntry;
export declare const resolvePicked: (entries: PickEntry[], tasks: PickEntry[]) => PickEntry[];
export declare const taskAfterRemove: <T extends PickEntry>(
  entry: PickEntry,
  line: number,
  before: PickEntry[],
  after: T[],
) => T | undefined;
export declare const pickedAfterRemove: (
  entries: PickEntry[],
  line: number,
  before: PickEntry[],
  after: PickEntry[],
) => PickEntry[];
