import assert from 'node:assert/strict';
import { test } from 'node:test';
import { doneSummary, weekStart, weeklyTotals } from '../public/done.js';

test('weekStart: 月曜始まり（年またぎも）', () => {
  assert.equal(weekStart('2026-12-02'), '2026-11-30'); // 水曜
  assert.equal(weekStart('2026-11-30'), '2026-11-30'); // 月曜
  assert.equal(weekStart('2026-12-06'), '2026-11-30'); // 日曜
  assert.equal(weekStart('2027-01-01'), '2026-12-28');
});

test('weeklyTotals: 月曜始まりの週にまとめ、端の週は期間に入る日数だけ', () => {
  const days = ['2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02'].map((date, i) => ({ date, count: i }));
  assert.deepEqual(weeklyTotals(days), [
    { start: '2026-11-23', end: '2026-11-29', count: 0 + 1 + 2, days: 3 },
    { start: '2026-11-30', end: '2026-12-02', count: 3 + 4 + 5, days: 3 },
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
  assert.deepEqual(s, { total: 8, perDay: 2, activeDays: 3, days: 4, best: { date: '2026-12-02', count: 3 } });
  assert.deepEqual(doneSummary([]), { total: 0, perDay: 0, activeDays: 0, days: 0, best: null });
});
