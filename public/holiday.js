// 日本の国民の祝日（祝日法の祝日・振替休日・国民の休日）を判定する純関数。
// 「明日」の区分（due.js の tomorrowSpan）で翌営業日を求めるのに使う。ネットワークやデータファイルを読まず、毎年の規則から計算する。
// 2020 年以降を正しく扱う（2020・2021 年の東京オリンピックによる海の日・スポーツの日・山の日の移動も入れている）。
// 春分・秋分の日は 1980〜2099 年で使える近似式で求める（これまでに官報で公示された日とは一致する）。
// 年末年始（12/29〜1/3 の 1/1 以外）は祝日ではないので含めない。2019 年以前（天皇誕生日 12/23、即位の日など）は扱わない

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY = 86400000;

/** YYYY-MM-DD を UTC の時刻（ミリ秒）にする。形式が違う・実在しない日付は null（due.js の toUtc と同じ） */
const toUtc = (d) => {
  const m = typeof d === 'string' ? DATE_RE.exec(d) : null;
  if (!m) return null;
  const [y, mo, day] = [+m[1], +m[2] - 1, +m[3]];
  const t = Date.UTC(y, mo, day);
  const x = new Date(t);
  return x.getUTCFullYear() === y && x.getUTCMonth() === mo && x.getUTCDate() === day ? t : null;
};

/** 日付で固定の祝日（月-日）。天皇誕生日は 2020 年以降の 2/23 */
const FIXED = {
  '01-01': '元日',
  '02-11': '建国記念の日',
  '02-23': '天皇誕生日',
  '04-29': '昭和の日',
  '05-03': '憲法記念日',
  '05-04': 'みどりの日',
  '05-05': 'こどもの日',
  '08-11': '山の日',
  '11-03': '文化の日',
  '11-23': '勤労感謝の日',
};

/** 第 n 月曜日の祝日（ハッピーマンデー）。月は 1 始まり */
const HAPPY_MONDAY = [
  { month: 1, nth: 2, name: '成人の日' },
  { month: 7, nth: 3, name: '海の日' },
  { month: 9, nth: 3, name: '敬老の日' },
  { month: 10, nth: 2, name: 'スポーツの日' },
];

/** 東京オリンピックで動いた年。この年は海の日・スポーツの日・山の日を通常の日の代わりにここの日にする */
const OLYMPIC = {
  2020: { '07-23': '海の日', '07-24': 'スポーツの日', '08-10': '山の日' },
  2021: { '07-22': '海の日', '07-23': 'スポーツの日', '08-08': '山の日' },
};
const OLYMPIC_MOVED = new Set(['海の日', 'スポーツの日', '山の日']);

/** 春分の日・秋分の日（3 月・9 月の日）。1980〜2099 年の近似式 */
const equinox = (y, base) => Math.floor(base + 0.242194 * (y - 1980) - Math.floor((y - 1980) / 4));

/** UTC の時刻の日が、祝日法の「国民の祝日」そのもの（振替休日・国民の休日を除く）ならその名前。違えば null */
const baseHolidayAt = (t) => {
  const x = new Date(t);
  const y = x.getUTCFullYear();
  const month = x.getUTCMonth() + 1;
  const date = x.getUTCDate();
  const md = `${String(month).padStart(2, '0')}-${String(date).padStart(2, '0')}`;
  const olympic = OLYMPIC[y];
  if (olympic?.[md]) return olympic[md];
  const fixed = FIXED[md];
  if (fixed && !(olympic && OLYMPIC_MOVED.has(fixed))) return fixed;
  if (x.getUTCDay() === 1) {
    const nth = Math.ceil(date / 7);
    const hm = HAPPY_MONDAY.find((h) => h.month === month && h.nth === nth);
    if (hm && !(olympic && OLYMPIC_MOVED.has(hm.name))) return hm.name;
  }
  if (month === 3 && date === equinox(y, 20.8431)) return '春分の日';
  if (month === 9 && date === equinox(y, 23.2488)) return '秋分の日';
  return null;
};

/** UTC の時刻の日の祝日名。祝日・振替休日・国民の休日でなければ null */
const holidayAt = (t) => {
  const base = baseHolidayAt(t);
  if (base) return base;
  // 振替休日: 日曜の祝日から続く祝日の並びの、すぐ次の祝日でない日
  for (let p = t - DAY; baseHolidayAt(p); p -= DAY) {
    if (new Date(p).getUTCDay() === 0) return '振替休日';
  }
  // 国民の休日: 前日と翌日がどちらも国民の祝日の日（日曜はもともと休みなので除く）
  if (new Date(t).getUTCDay() !== 0 && baseHolidayAt(t - DAY) && baseHolidayAt(t + DAY)) return '国民の休日';
  return null;
};

/** YYYY-MM-DD の日の祝日名（「元日」「振替休日」「国民の休日」など）。祝日でない・日付として読めなければ null */
export const holidayName = (date) => {
  const t = toUtc(date);
  return t === null ? null : holidayAt(t);
};

/** YYYY-MM-DD の日が日本の祝日（振替休日・国民の休日を含む）か。日付として読めなければ false */
export const isJapaneseHoliday = (date) => holidayName(date) !== null;
