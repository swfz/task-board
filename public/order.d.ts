// public/order.js の型（src/order.test.ts から読むため）
export declare const isIdentity: (order: number[]) => boolean;
export declare const moveBlocksBefore: (n: number, picked: number[], before: number | null) => number[];
export declare const stepBlocks: (n: number, picked: number[], direction: 'up' | 'down') => number[];
export declare const rangeIds: (ids: string[], anchor: string | null, id: string) => string[];
