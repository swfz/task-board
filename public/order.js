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

// ---- 複数選択の引き直し ----
// タスクの id は「照合キー + 同じキーの中の通し番号」なので、同じ本文の行が複数あると、前の行の削除や外部の書き換えで
// 同じ id が別の行を指すことがある。そこで複数選択は { id, line, raw }（id・行番号・行の全文）で持ち、一覧が変わるたびに引き直す

/** タスクから複数選択の 1 件を作る */
export const pickEntry = (t) => ({ id: t.id, line: t.line, raw: t.raw });

/** find で引けたタスクを複数選択の形に直す。引けないものは外し、2 件が同じタスクに当たったら 1 件にまとめる */
const collect = (entries, find) => {
  const seen = new Set();
  const out = [];
  for (const e of entries) {
    const t = find(e);
    if (!t || seen.has(t.id)) continue;
    seen.add(t.id);
    out.push(pickEntry(t));
  }
  return out;
};

/**
 * 一覧（tasks）が外部の書き換え（ポーリング）などで変わった後の複数選択。何が変わったか分からないので、確かなものだけ残す。
 * 1. 同じ id のタスクが同じ行にある（完了・期限の書き換えでは id も行も変わらない）
 * 2. 同じ全文のタスクが一覧に 1 つだけある（前に行が増減して行番号・id がずれた）
 * 同じ全文の行が複数あって 1 に当たらないもの（どれを指すか決められない）は外す。
 * 何も変わらなければ同じ配列を返す（再描画させない）
 */
export const resolvePicked = (entries, tasks) => {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const rawCount = new Map();
  for (const t of tasks) rawCount.set(t.raw, (rawCount.get(t.raw) ?? 0) + 1);
  const out = collect(entries, (e) => {
    const same = byId.get(e.id);
    if (same && same.line === e.line) return same;
    return rawCount.get(e.raw) === 1 ? tasks.find((x) => x.raw === e.raw) : undefined;
  });
  const unchanged =
    out.length === entries.length &&
    out.every((e, i) => e.id === entries[i].id && e.line === entries[i].line && e.raw === entries[i].raw);
  return unchanged ? entries : out;
};

/**
 * line 行目のタスクを 1 件消した後に、消す前の一覧（before）の entry が、消した後の一覧（after）のどのタスクに当たるか。
 * 消したタスク自身と引けないものは undefined。
 * 消したブロックの行数（サブ項目の間の空行を含むかはサーバーの blockSpan で決まる）は画面から正しく求められないので、
 * 行番号ではなく一覧の中の位置で引く: 削除は並びを変えないので、消したタスクより後ろは 1 つ前へ詰まる。
 * 引いた先は全文が同じことを確かめる（同じ本文の行どうしで番号がずれた id もこれで追える）。
 * 消した後の一覧の件数が 1 件減っていなければ（外部の書き換えと重なった）位置では引かず、resolvePicked と同じ確かなものだけにする
 */
export const taskAfterRemove = (entry, line, before, after) => {
  if (entry.line === line) return undefined;
  const del = before.findIndex((t) => t.line === line);
  if (del < 0 || after.length !== before.length - 1) {
    const [e] = resolvePicked([entry], after);
    return e ? after.find((t) => t.id === e.id) : undefined;
  }
  const i = before.findIndex((t) => t.line === entry.line && t.raw === entry.raw);
  if (i < 0) return undefined;
  const t = after[i > del ? i - 1 : i];
  return t && t.raw === entry.raw ? t : undefined;
};

/** line 行目のタスクを消した後の複数選択。消したタスクは外し、残りは taskAfterRemove で付け替える。引けないものは外す */
export const pickedAfterRemove = (entries, line, before, after) =>
  collect(entries, (e) => taskAfterRemove(e, line, before, after));
