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
 * start は週の月曜、end はその週のうち期間に入っている最後の日、days は期間に入っている日数（最初と最後の週は 7 日未満になりうる）。
 * count（完了）と added（追加）は週の合計、open（未完了）は週の最後の日（今週は今日）の値（無ければ null）
 */
export const weeklyTotals = (days) => {
  const out = [];
  for (const d of days ?? []) {
    const start = weekStart(d.date);
    const last = out.at(-1);
    const open = d.open ?? null;
    if (last && last.start === start) {
      last.count += d.count;
      last.added += d.added ?? 0;
      last.open = open;
      last.end = d.date;
      last.days++;
    } else out.push({ start, end: d.date, count: d.count, added: d.added ?? 0, open, days: 1 });
  }
  return out;
};

/** 期間のまとめ。完了と追加の合計・1 日あたり（完了）・完了した日の数・完了が一番多かった日（同数なら新しい日） */
export const doneSummary = (days) => {
  const list = days ?? [];
  let total = 0;
  let added = 0;
  let active = 0;
  let best = null;
  for (const d of list) {
    total += d.count;
    added += d.added ?? 0;
    if (d.count > 0) active++;
    if (d.count > 0 && (!best || d.count >= best.count)) best = d;
  }
  return { total, added, perDay: list.length ? total / list.length : 0, activeDays: active, days: list.length, best };
};

/** 週平均（完了・追加）。7 日そろった週だけで計算する（期間の端の欠けた週を入れると下がって見えるため）。そろった週が無ければ 0 */
export const weeklyAverages = (weeks) => {
  const full = (weeks ?? []).filter((w) => w.days === 7);
  if (!full.length) return { done: 0, added: 0, weeks: 0 };
  return {
    done: full.reduce((n, w) => n + w.count, 0) / full.length,
    added: full.reduce((n, w) => n + w.added, 0) / full.length,
    weeks: full.length,
  };
};

/**
 * 未完了の折れ線の縦軸と増減。縦軸は 0 からではなく、週の値の最小〜最大を 10 単位で丸めた範囲（同じ値だけなら上に 10 足す）。
 * first / last は値のある最初と最後の週の値（まとめの「未完了 75 → 116 件」）。値のある週が無ければ null
 */
export const openTrend = (weeks) => {
  const vals = (weeks ?? []).map((w) => w.open).filter((v) => v !== null && v !== undefined);
  if (!vals.length) return null;
  const lo = Math.floor(Math.min(...vals) / 10) * 10;
  let hi = Math.ceil(Math.max(...vals) / 10) * 10;
  if (hi <= lo) hi = lo + 10;
  return { lo, hi, first: vals[0], last: vals.at(-1) };
};

/** 下の段（未完了の折れ線）の点と線の位置。x は列の中央（%）、y は縦軸の範囲の中の高さ（%）。値の無い週は null */
export const linePoints = (weeks, trend) =>
  weeks.map((w, i) =>
    w.open === null || !trend
      ? null
      : { x: ((i + 0.5) / weeks.length) * 100, y: ((w.open - trend.lo) / (trend.hi - trend.lo)) * 100, w },
  );

/** 値の無い週で線を切る（SVG の座標は viewBox 0 0 100 100。縦は上が 0） */
export const lineSegments = (points) => {
  const out = [];
  let cur = [];
  for (const p of points) {
    if (p) cur.push(`${p.x.toFixed(2)},${(100 - p.y).toFixed(2)}`);
    else if (cur.length) {
      out.push(cur.join(' '));
      cur = [];
    }
  }
  if (cur.length) out.push(cur.join(' '));
  return out;
};
