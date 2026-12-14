// 期限の表示（「2026-12-05」「あと3日」など）を作る純関数。
// 画面（app.js）と単体テスト（src/due.test.ts）の両方から読む。ビルドなしでブラウザから読むので素の JS にし、型は隣の due.d.ts に書く
import { isJapaneseHoliday } from './holiday.js';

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
 * - date: 期限の日付（YYYY-MM-DD のまま。年の違いで形を変えない）
 * - rel: 残り日数（完了したタスクは空）
 * - text: 全体を 1 行で表した形（「2026-12-05・あと3日」、完了なら「2026-12-05」）
 * - title: ツールチップ用の完全な形（「2026-12-05（あと3日）」）
 * 期限が無ければ null。日付として読めない期限は、書かれたままを date に入れ、rel は空にする
 */
export const dueLabel = (due, today, checked) => {
  if (!due) return null;
  const n = daysBetween(today, due);
  if (Number.isNaN(n)) return { date: due, rel: '', text: due, title: due };
  const date = due;
  const rel = checked ? '' : relativeDays(n);
  return { date, rel, text: rel ? `${date}・${rel}` : date, title: rel ? `${due}（${rel}）` : due };
};

/**
 * 「明日」の区分が今日から何日後までか。次の営業日（土日でも日本の祝日・振替休日・国民の休日でもない日。翌営業日）までにする。
 * 金曜は 3（土・日・月）、土曜は 2（日・月）、それ以外は 1 が基本で、間に祝日があればその分のびる
 * （連休前の金曜 2026-05-01 は 5/7 まで 6、海の日の前の金曜 2026-07-17 は 7/21 まで 4）。年末年始は祝日でないので見ない。
 * today が日付として読めなければ 1
 */
export const tomorrowSpan = (today) => {
  const t = toUtc(today);
  if (t === null) return 1;
  // 祝日の並びは長くても 1 週間に収まる（ゴールデンウィークで土日を合わせて 5〜6 日）ので、2 週間先までで打ち切る
  for (let n = 1; n <= 14; n++) {
    const d = new Date(t + n * 86400000);
    const w = d.getUTCDay();
    if (w !== 0 && w !== 6 && !isJapaneseHoliday(d.toISOString().slice(0, 10))) return n;
  }
  return 1;
};

/** 期限が「明日」の区分（翌営業日まで）に入るか */
const isTomorrow = (due, today) => {
  const n = daysBetween(today, due);
  return n >= 1 && n <= tomorrowSpan(today);
};

/** 期限が今日か「明日」（翌営業日まで）か（行・詳細・件数をオレンジにする区切り） */
export const isNearDue = (due, today) => daysBetween(today, due) === 0 || isTomorrow(due, today);

export const DUE_FILTERS = ['overdue', 'today', 'tomorrow', 'week', 'none'];

/** タスクが件数の区分（DUE_FILTERS のどれか）に入るか。件数のクリックでの絞り込みと dueSummary で同じ判定を使う */
export const matchesDueFilter = (t, filter, today) => {
  if (t.checked || t.status === '-') return false;
  switch (filter) {
    case 'overdue':
      return t.group === 'overdue';
    case 'week':
      return t.group === 'week';
    case 'today':
      return t.group === 'week' && daysBetween(today, t.due) === 0;
    case 'tomorrow':
      // 翌営業日まで（金曜なら土・日・月。祝日もとばす）。週末や祝日をはさむと次の営業日の期限が「明日」に入らないため
      return t.group === 'week' && isTomorrow(t.due, today);
    case 'none':
      // 期限が無い（YYYY-MM-DD の形でない期限も含む。期限別の「期限なし」と同じ区分）
      return t.group === 'none';
    default:
      return false;
  }
};

/** 選んだ区分（複数）のどれかに入るか。件数を複数押したときの絞り込み（OR）。空なら false */
export const matchesAnyDueFilter = (t, filters, today) => filters.some((f) => matchesDueFilter(t, f, today));

/** 区分の選択を切り替える（入っていれば外し、無ければ足す）。並びは DUE_FILTERS の順にそろえる */
export const toggleDueFilter = (filters, f) => DUE_FILTERS.filter((x) => (x === f) !== filters.includes(x));

/**
 * 一覧の上に出す件数。まだやっていないタスク（完了 x / X と取り消し - を除く）のうち、
 * - overdue: 期限を過ぎたもの
 * - today: 期限が今日のもの
 * - tomorrow: 期限が明日のもの（翌営業日まで。金曜なら土・日・月、祝日もとばす。tomorrowSpan）
 * - week: 期限が今日〜7 日後のもの（今日を含む）
 * - none: 期限が無いもの（期限別の「期限なし」と同じ）
 * 超過と 7 日以内は、サーバーが付けた group（dueGroup。期限別の「期限切れ」「今週」・行の色と同じ）で数え、区切りを二重に持たない
 */
export const dueSummary = (tasks, today) => {
  const s = { overdue: 0, today: 0, tomorrow: 0, week: 0, none: 0 };
  for (const t of tasks ?? []) for (const f of DUE_FILTERS) if (matchesDueFilter(t, f, today)) s[f]++;
  return s;
};

/**
 * 一覧の上の「未完了 N」。まだやっていないタスク（完了 x / X と取り消し - を除く）の総数。
 * dueSummary と同じ母集団（期限の区分に関係なく全部）。完了の長期の推移の「未完了」（src/stats.ts）とも同じ数え方
 */
export const openCount = (tasks) => {
  let n = 0;
  for (const t of tasks ?? []) if (!t.checked && t.status !== '-') n++;
  return n;
};

/** 追加日で絞り込むときの選択肢。days は「今日から何日前までに追加されたものを出すか」（0 は今日だけ）。null は絞り込まない */
export const ADDED_WITHIN_OPTIONS = [
  { days: null, label: '追加日: すべて' },
  { days: 0, label: '追加日: 今日' },
  { days: 1, label: '追加日: 1日前まで' },
  { days: 2, label: '追加日: 2日前まで' },
  { days: 3, label: '追加日: 3日前まで' },
  { days: 7, label: '追加日: 7日前まで' },
];

/**
 * 追加日（YYYY-MM-DD）が今日から days 日前までに入るか。days が null なら常に true（絞り込まない）。
 * 追加日が分からないもの・遡る上限で打ち切ったもの（truncated。本当の追加日はもっと前かもしれない）は入れない
 */
export const addedWithin = (added, today, days) => {
  if (days === null) return true;
  if (!added || added.truncated) return false;
  const n = daysBetween(added.addedDate, today);
  return Number.isFinite(n) && n >= 0 && n <= days;
};

/**
 * 今日追加したタスクの数（一覧の上の「今日追加」。完了したものも含め、追加日の「今日」の絞り込みで出る行と同じ数）。
 * added は行の id → { addedDate, truncated }。まだ届いていなければ null を返す。
 * added に無い行（取り直す前に追加したばかりの行）は、絞り込みと同じく今日の追加として数える
 */
export const addedTodayCount = (tasks, added, today) => {
  if (!tasks || !added || !today) return null;
  let n = 0;
  for (const t of tasks) if (addedWithin(added[t.id] ?? { addedDate: today }, today, 0)) n++;
  return n;
};
