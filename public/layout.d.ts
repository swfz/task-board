// public/layout.js の型（src/layout.test.ts から読むため）
export declare const LIST_MIN: number;
export declare const DETAIL_MIN: number;
export declare const GUTTER: number;
export declare const MAIN_PAD: number;
export interface ListBounds {
  min: number;
  max: number;
  def: number;
}
export declare const listBounds: (mainW: number) => ListBounds;
export declare const clampListWidth: (w: number, b: ListBounds) => number;
