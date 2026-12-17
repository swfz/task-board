import assert from 'node:assert/strict';
import { test } from 'node:test';
import { doneSummary, openTrend, weekStart, weeklyAverages, weeklyTotals } from '../public/done.js';

test('weekStart: 月曜始まり（年またぎも）', () => {
  assert.equal(weekStart('2026-12-02'), '2026-11-30'); // 水曜
  assert.equal(weekStart('2026-11-30'), '2026-11-30'); // 月曜
  assert.equal(weekStart('2026-12-06'), '2026-11-30'); // 日曜
  assert.equal(weekStart('2027-01-01'), '2026-12-28');
});

test('weeklyTotals: 月曜始まりの週にまとめ、端の週は期間に入る日数だけ', () => {
  const days = ['2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02'].map((date, i) => ({
    date,
    count: i,
    added: i * 2,
    open: i === 0 ? null : 10 + i,
  }));
  assert.deepEqual(weeklyTotals(days), [
    { start: '2026-11-23', end: '2026-11-29', count: 0 + 1 + 2, added: 0 + 2 + 4, open: 12, days: 3 },
    { start: '2026-11-30', end: '2026-12-02', count: 3 + 4 + 5, added: 6 + 8 + 10, open: 15, days: 3 },
  ]);
  assert.deepEqual(weeklyTotals([]), []);
  assert.deepEqual(weeklyTotals(null), []);
});

test('doneSummary: 合計・1 日あたり・完了した日・一番多い日（同数なら新しい日）', () => {
  const s = doneSummary([
    { date: '2026-11-30', count: 3 },
    { date: '2026-12-01', count: 0 },
    { date: '2026-12-02', count: 3 },
    { date: '2026-12-03', count: 2 },
  ]);
  assert.deepEqual(s, {
    total: 8,
    added: 0,
    perDay: 2,
    activeDays: 3,
    days: 4,
    best: { date: '2026-12-02', count: 3 },
  });
  assert.deepEqual(doneSummary([]), { total: 0, added: 0, perDay: 0, activeDays: 0, days: 0, best: null });
  assert.equal(
    doneSummary([
      { date: '2026-12-01', count: 1, added: 4, open: 3 },
      { date: '2026-12-02', count: 0, added: 2, open: 5 },
    ]).added,
    6,
  );
});

test('weeklyAverages: 7 日そろった週だけで完了・追加の週平均を出す', () => {
  const w = (days: number, count: number, added: number) => ({ start: '', end: '', days, count, added, open: null });
  assert.deepEqual(weeklyAverages([w(3, 9, 9), w(7, 10, 14), w(7, 12, 16), w(2, 1, 1)]), {
    done: 11,
    added: 15,
    weeks: 2,
  });
  assert.deepEqual(weeklyAverages([w(3, 9, 9)]), { done: 0, added: 0, weeks: 0 });
  assert.deepEqual(weeklyAverages(null), { done: 0, added: 0, weeks: 0 });
});

test('openTrend: 縦軸は最小〜最大を 10 単位で丸め、値のある最初と最後の週を返す', () => {
  const w = (open: number | null) => ({ start: '', end: '', days: 7, count: 0, added: 0, open });
  assert.deepEqual(openTrend([w(null), w(75), w(98), w(116)]), { lo: 70, hi: 120, first: 75, last: 116 });
  // 同じ値だけ（10 の倍数も）なら上に 10 足して幅を取る
  assert.deepEqual(openTrend([w(80), w(80)]), { lo: 80, hi: 90, first: 80, last: 80 });
  assert.deepEqual(openTrend([w(0)]), { lo: 0, hi: 10, first: 0, last: 0 });
  assert.equal(openTrend([w(null)]), null);
  assert.equal(openTrend([]), null);
});
