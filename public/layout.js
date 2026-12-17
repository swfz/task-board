// 一覧と詳細ペインの幅の計算。純関数。
// 画面（app.js）と単体テスト（src/layout.test.ts）の両方から読む。ビルドなしでブラウザから読むので素の JS にし、型は隣の layout.d.ts に書く

export const LIST_MIN = 360;
export const DETAIL_MIN = 360;
/** 一覧と詳細ペインの間の列（仕切りを置く）の幅と、.main の左右の padding */
export const GUTTER = 16;
export const MAIN_PAD = 16;

/**
 * 一覧の幅。mainW は .main の clientWidth（padding 込み）。ウィンドウを狭めて最大を超えたら、表示では最大に収める
 * （保存した値はそのまま。広げ直せば戻る）
 */
export const listBounds = (mainW) => {
  const inner = Math.max(0, mainW - MAIN_PAD * 2 - GUTTER);
  return { min: LIST_MIN, max: Math.max(LIST_MIN, inner - DETAIL_MIN), def: Math.max(LIST_MIN, inner / 2.1) };
};
export const clampListWidth = (w, b) => Math.round(Math.min(Math.max(w, b.min), b.max));
