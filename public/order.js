// 並べ替えの order（order[k] は新しい k 番目に置く元の添字）と、複数選択の範囲を求める純関数。
// 画面（app.js）と単体テスト（src/order.test.ts）の両方から読む。ビルドなしでブラウザから読むので素の JS にし、型は隣の order.d.ts に書く

/** 恒等な並び（並びが変わらない）か */
export const isIdentity = (order) => order.every((v, i) => v === i);

/**
 * picked（選んだブロックの元の添字）を、元の相対順のまま 1 塊にして before 番目の前（null なら末尾）へ動かした並び。
 * 離れていたブロックも、動かした後は連続した塊になる。before が選んだブロックなら、それより後ろの最初の選んでいないブロックの前に置く
 */
export const moveBlocksBefore = (n, picked, before) => {
  const sel = new Set(picked);
  const all = [...Array(n).keys()];
  const group = all.filter((i) => sel.has(i));
  const rest = all.filter((i) => !sel.has(i));
  // 挿入位置は「before より前にある選んでいないブロックの件数」（before が選んだブロックでも求まる）
  const at = before === null ? rest.length : rest.filter((i) => i < before).length;
  rest.splice(at, 0, ...group);
  return rest;
};

/**
 * picked の各ブロックを、選んでいない隣のブロックと入れ替えて 1 つずつ動かした並び（VS Code の複数行移動と同じ）。
 * 連続した選択は 1 塊のまま動き、端に達した塊は止まる。全体が動けなければ恒等な並びを返す
 */
export const stepBlocks = (n, picked, direction) => {
  const sel = new Set(picked);
  const order = [...Array(n).keys()];
  const swap = (a, b) => ([order[a], order[b]] = [order[b], order[a]]);
  if (direction === 'up') {
    for (let k = 1; k < n; k++) if (sel.has(order[k]) && !sel.has(order[k - 1])) swap(k, k - 1);
  } else {
    for (let k = n - 2; k >= 0; k--) if (sel.has(order[k]) && !sel.has(order[k + 1])) swap(k, k + 1);
  }
  return order;
};

/** ids（表示順）の中で、anchor から id までの範囲（両端を含む、表示順）。anchor が一覧に無ければ id だけ */
export const rangeIds = (ids, anchor, id) => {
  const a = ids.indexOf(anchor);
  const b = ids.indexOf(id);
  if (b < 0) return [];
  if (a < 0) return [id];
  return ids.slice(Math.min(a, b), Math.max(a, b) + 1);
};
