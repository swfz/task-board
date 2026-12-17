// エピックの詳細のタイムライン（1 タスク 1 行の横帯）の計算。純関数。
// 画面（app.js）と単体テスト（src/epic-timeline.test.ts）の両方から読む。ビルドなしでブラウザから読むので素の JS にし、型は隣の epic-timeline.d.ts に書く。
// 横軸は日付で、範囲は対象タスクの追加日の最古〜表示中のノートの日付。位置は範囲に対する %（幅に比例して描くので、狭い画面でも崩れない）

const DAY_MS = 86400000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const toUtc = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

/** YYYY-MM-DD の形か */
export const isDate = (s) => typeof s === 'string' && DATE_RE.test(s);

/** a から b までの日数（b が後なら正） */
export const dayDiff = (a, b) => Math.round((toUtc(b) - toUtc(a)) / DAY_MS);

// biome-ignore lint/complexity/useMathMinMax: YYYY-MM-DD の文字列比較なので Math.min/max は使えない（数値化すると NaN）
const minDate = (a, b) => (a <= b ? a : b);
// biome-ignore lint/complexity/useMathMinMax: YYYY-MM-DD の文字列比較なので Math.min/max は使えない（数値化すると NaN）
const maxDate = (a, b) => (a >= b ? a : b);

/** 帯の始まり。追加日が分からなければ完了日、それも無ければ一番新しい出現の日（どれも無ければ today） */
export const taskStart = (t, today) => {
  const d = isDate(t.addedDate)
    ? t.addedDate
    : isDate(t.doneDate)
      ? t.doneDate
      : isDate(t.lastDate)
        ? t.lastDate
        : today;
  return minDate(d, today);
};

/** 帯の終わり。完了は完了日、未完了は today。始まりより前にはしない */
export const taskEnd = (t, today) => {
  const end = t.done ? (isDate(t.doneDate) ? minDate(t.doneDate, today) : today) : today;
  return maxDate(end, taskStart(t, today));
};

/** 横軸の範囲。start は追加日の最古、end は today（タスクが無ければ today の 1 日だけ）。days は両端を含む日数 */
export const timelineRange = (tasks, today) => {
  let start = today;
  for (const t of tasks ?? []) start = minDate(start, taskStart(t, today));
  return { start, end: today, days: dayDiff(start, today) + 1 };
};

/** 範囲の中の何日目か（範囲の外は端に寄せる） */
const dayIndex = (range, date) => clamp(dayDiff(range.start, date), 0, range.days - 1);

/** その日の枠の中央の位置（%） */
export const dayCenter = (range, date) => ((dayIndex(range, date) + 0.5) / range.days) * 100;

/** from 〜 to（両端を含む）の帯の位置と幅（%） */
export const barSpan = (range, from, to) => {
  const a = dayIndex(range, from);
  const b = Math.max(a, dayIndex(range, to));
  return { left: (a / range.days) * 100, width: ((b - a + 1) / range.days) * 100 };
};

const statusLabel = (s) => `[${s}]`;

/** 自動イベントの 1 行の説明 */
export const eventText = (e) => {
  if (e.type === 'status_changed') return `状態 ${statusLabel(e.from)} → ${statusLabel(e.to)}`;
  if (e.type === 'due_changed') return `期限 ${e.from ?? 'なし'} → ${e.to ?? 'なし'}`;
  if (e.type === 'children_changed') {
    const parts = [];
    if (e.added?.length) parts.push(`追加: ${e.added.join('、')}`);
    if (e.removed?.length) parts.push(`削除: ${e.removed.join('、')}`);
    return `サブ項目 ${parts.join(' / ')}`;
  }
  return e.type;
};

const AUTO_TYPES = new Set(['status_changed', 'due_changed', 'children_changed']);

/**
 * 帯の上の印。同じ日のもの（自動イベント・作業ログ・セッション）は 1 つにまとめる。
 * work は「作業」（作業ログ・セッション）があるか（あれば強調色。自動イベントだけなら灰色）。
 * lines はホバーに出す内容（作業 → 自動の順）。範囲の外の日付（手で入れた作業ログなど）は位置だけ端に寄せる。日付の形でないものは捨てる。
 * 日付の古い順
 */
export const dayMarks = (task, range) => {
  const byDate = new Map();
  const add = (date, work, text) => {
    if (!isDate(date)) return;
    let m = byDate.get(date);
    if (!m) {
      m = { date, work: false, workLines: [], autoLines: [] };
      byDate.set(date, m);
    }
    if (work) {
      m.work = true;
      m.workLines.push(text);
    } else m.autoLines.push(text);
  };
  for (const e of task.events ?? []) if (AUTO_TYPES.has(e.type)) add(e.date, false, eventText(e));
  for (const l of task.log ?? []) add(l.date, true, `作業ログ: ${l.text}`);
  for (const s of task.sessions ?? []) add(s.date, true, `セッション: ${s.note || s.id.slice(0, 8)}`);
  return [...byDate.values()]
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
    .map((m) => {
      const lines = [...m.workLines, ...m.autoLines];
      return {
        date: m.date,
        work: m.work,
        left: dayCenter(range, m.date),
        lines,
        title: `${m.date}\n${lines.join('\n')}`,
      };
    });
};

/**
 * 期限の印。期限が YYYY-MM-DD でなければ null。
 * overdue: 未完了で期限が today より前 / late: 完了日が期限より後 / beyond: 期限が範囲の右端（today）より後（右端に寄せて出す）
 */
export const dueMark = (task, range, today) => {
  if (!isDate(task.due)) return null;
  const beyond = task.due > range.end;
  return {
    date: task.due,
    left: beyond ? 100 : dayCenter(range, task.due),
    overdue: !task.done && task.due < today,
    late: !!task.done && isDate(task.doneDate) && task.doneDate > task.due,
    beyond,
  };
};

/** 並び: 帯の始まり（追加日）の古い順。同じなら完了が先、完了どうしは完了日の古い順。それも同じなら元の順 */
export const sortTimeline = (tasks, today) =>
  (tasks ?? [])
    .map((t, i) => ({ t, i, start: taskStart(t, today) }))
    .sort(
      (a, b) =>
        (a.start < b.start ? -1 : a.start > b.start ? 1 : 0) ||
        (a.t.done === b.t.done ? 0 : a.t.done ? -1 : 1) ||
        (a.t.done && b.t.done ? (a.t.doneDate < b.t.doneDate ? -1 : a.t.doneDate > b.t.doneDate ? 1 : 0) : 0) ||
        a.i - b.i,
    )
    .map((x) => x.t);

/** 軸の目盛り（範囲の両端と中ほど。同じ日は 1 つにまとめる）。align は文字の寄せ方（端の文字をはみ出させない） */
export const axisTicks = (range) => {
  const at = (n) => {
    const t = toUtc(range.start) + n * DAY_MS;
    return new Date(t).toISOString().slice(0, 10);
  };
  const out = [{ date: range.start, left: 0, align: 'start' }];
  if (range.days >= 3) {
    const mid = Math.floor((range.days - 1) / 2);
    out.push({ date: at(mid), left: dayCenter(range, at(mid)), align: 'center' });
  }
  if (range.days >= 2) out.push({ date: range.end, left: 100, align: 'end' });
  return out;
};

/**
 * /api/epic/timeline の応答から、描く行をまとめて作る。data が無ければ null。
 * 行: { task, start, end, bar: { left, width }, marks, due }
 */
export const buildTimeline = (data) => {
  if (!data || !isDate(data.noteDate)) return null;
  const today = data.noteDate;
  const range = timelineRange(data.tasks, today);
  const rows = sortTimeline(data.tasks, today).map((t) => {
    const start = taskStart(t, today);
    const end = taskEnd(t, today);
    return {
      task: t,
      start,
      end,
      bar: barSpan(range, start, end),
      marks: dayMarks(t, range),
      due: dueMark(t, range, today),
    };
  });
  return { range, ticks: axisTicks(range), rows };
};
