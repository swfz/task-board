// カンバンの列と、チェックボックスの記号の対応。純関数と表だけ。
// 画面（app.js / state.js）・サーバー（src/todo.ts の入力検証）・単体テスト（src/kanban.test.ts）が同じ表を読む。
// ビルドなしでブラウザから読むので素の JS にし、型は隣の kanban.d.ts に書く

/** 列（表示順）。status は `- [ ]` の括弧の中の 1 文字。画面と API（/api/task/status）から設定できるのはこの 4 種だけ */
export const COLUMNS = [
  { id: 'todo', status: ' ', label: '未着手' },
  { id: 'doing', status: '/', label: '進行中' },
  { id: 'waiting', status: '>', label: '返事待ち' },
  { id: 'done', status: 'x', label: '完了' },
];

/** 取り消し。列には出さない */
export const CANCELED = '-';

export const isColumnStatus = (status) => COLUMNS.some((c) => c.status === status);

/** 記号に対応する列。`X` は完了。取り消しは null。知らない記号は、消えて見えないように未着手に入れる */
export const columnOf = (status) => {
  if (status === CANCELED) return null;
  const s = status === 'X' ? 'x' : status;
  return COLUMNS.find((c) => c.status === s) ?? COLUMNS[0];
};

/** カードに出す元の記号。列の記号と違うもの（未着手に入れた知らない記号）だけ。無ければ null */
export const unknownMark = (status) =>
  status === CANCELED || status === 'X' || isColumnStatus(status) ? null : `[${status}]`;

/** タスクを列に分ける（空の列も返す。列の中は渡された順） */
export const kanbanColumns = (tasks) => {
  const by = new Map(COLUMNS.map((c) => [c.id, []]));
  for (const t of tasks) {
    const c = columnOf(t.status);
    if (c) by.get(c.id).push(t);
  }
  return COLUMNS.map((c) => ({ ...c, tasks: by.get(c.id) }));
};

/**
 * 落とす先の列の id。rects は画面に出ている列の矩形、board は横スクロールする領域の矩形（隠れている列には落とさない）。
 * 列の間の隙間・領域の外は null
 */
export const columnAt = (x, y, rects, board) => {
  const inside = (r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  if (!inside(board)) return null;
  return rects.find(inside)?.id ?? null;
};

/**
 * 掴んだカードを、離した時点の一覧で引き直す。掴んだ行だと言い切れなければ null（呼び出し側で取り消す）。
 * tasks[].id は「照合キー + 通し番号」で、前に同じ本文の行が増減すると別の行を指すので使わない
 * - 行の ID があれば ID で引く。同じ ID が複数行にある・ドラッグ中に外で状態が変わったときは null
 * - ID が無ければ、行番号と全文が同じ行。無ければ、同じ全文の行が 1 つだけのときに限りその行
 */
export const findGrabbed = (grabbed, tasks) => {
  if (grabbed.taskId) {
    const same = tasks.filter((t) => t.taskId === grabbed.taskId);
    return same.length === 1 && same[0].status === grabbed.status ? same[0] : null;
  }
  const same = tasks.filter((t) => t.raw === grabbed.raw);
  return same.find((t) => t.line === grabbed.line) ?? (same.length === 1 ? same[0] : null);
};
