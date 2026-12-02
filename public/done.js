// 完了の推移（一覧の上の棒グラフを押して開く長期の表示）の集計。純関数。
// 画面（app.js）と単体テスト（src/done.test.ts）の両方から読む。ビルドなしでブラウザから読むので素の JS にし、型は隣の done.d.ts に書く

const DAY_MS = 86400000;
const toUtc = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));
const fromUtc = (t) => new Date(t).toISOString().slice(0, 10);

/** その日を含む週の月曜（YYYY-MM-DD） */
export const weekStart = (date) => {
  const t = toUtc(date);
  const dow = (new Date(t).getUTCDay() + 6) % 7; // 月曜 0 〜 日曜 6
  return fromUtc(t - dow * DAY_MS);
};

/**
 * 日ごとの件数（古い順）を月曜始まりの週にまとめる。
 * start は週の月曜、end はその週のうち期間に入っている最後の日、days は期間に入っている日数（最初と最後の週は 7 日未満になりうる）
 */
export const weeklyTotals = (days) => {
  const out = [];
  for (const d of days ?? []) {
    const start = weekStart(d.date);
    const last = out.at(-1);
    if (last && last.start === start) {
      last.count += d.count;
      last.end = d.date;
      last.days++;
    } else out.push({ start, end: d.date, count: d.count, days: 1 });
  }
  return out;
};

/** 期間のまとめ。合計・1 日あたり・完了した日の数・一番多かった日（同数なら新しい日） */
export const doneSummary = (days) => {
  const list = days ?? [];
  let total = 0;
  let active = 0;
  let best = null;
  for (const d of list) {
    total += d.count;
    if (d.count > 0) active++;
    if (d.count > 0 && (!best || d.count >= best.count)) best = d;
  }
  return { total, perDay: list.length ? total / list.length : 0, activeDays: active, days: list.length, best };
};
