// 期限の表示（「12/05・あと3日」など）を作る純関数。
// 画面（app.js）と単体テスト（src/due.test.ts）の両方から読む。ビルドなしでブラウザから読むので素の JS にし、型は隣の due.d.ts に書く

// 形式はサーバーの DATE_RE（src/todo.ts）と同じ。形式が合っていても実在しない日付（2026-02-31 など）は日付として扱わない
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** YYYY-MM-DD を UTC の時刻（ミリ秒）にする。形式が違う・実在しない日付は null */
const toUtc = (d) => {
  const m = typeof d === 'string' ? DATE_RE.exec(d) : null;
  if (!m) return null;
  const [y, mo, day] = [+m[1], +m[2] - 1, +m[3]];
  const t = Date.UTC(y, mo, day);
  const x = new Date(t);
  return x.getUTCFullYear() === y && x.getUTCMonth() === mo && x.getUTCDate() === day ? t : null;
};

/** from から to までの日数（to が後なら正）。どちらかが日付として読めなければ NaN */
export const daysBetween = (from, to) => {
  const a = toUtc(from);
  const b = toUtc(to);
  return a === null || b === null ? NaN : Math.round((b - a) / 86400000);
};

/** 残り日数の表記。過ぎていれば「2日超過」、0 で「今日」、1 で「明日」、それ以降は「あと3日」 */
export const relativeDays = (n) => (n < 0 ? `${-n}日超過` : n === 0 ? '今日' : n === 1 ? '明日' : `あと${n}日`);

/**
 * 行の期限の表示。today はサーバーの日付（YYYY-MM-DD）。
 * - date: 今日と同じ年なら MM/DD、違う年なら YYYY/MM/DD
 * - rel: 残り日数（完了したタスクは空）
 * - text: 画面に出す全体（「12/05・あと3日」、完了なら「12/05」）
 * - title: ツールチップ用の完全な形（「2026-12-05（あと3日）」）
 * 期限が無ければ null。日付として読めない期限は、書かれたままを date に入れ、rel は空にする
 */
export const dueLabel = (due, today, checked) => {
  if (!due) return null;
  const n = daysBetween(today, due);
  if (Number.isNaN(n)) return { date: due, rel: '', text: due, title: due };
  const date = due.slice(0, 4) === today.slice(0, 4) ? `${due.slice(5, 7)}/${due.slice(8, 10)}` : due.replaceAll('-', '/');
  const rel = checked ? '' : relativeDays(n);
  return { date, rel, text: rel ? `${date}・${rel}` : date, title: rel ? `${due}（${rel}）` : due };
};
