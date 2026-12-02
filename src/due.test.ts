import assert from 'node:assert/strict';
import { test } from 'node:test';
import { daysBetween, dueLabel, relativeDays } from '../public/due.js';

const TODAY = '2026-12-02';

test('dueLabel: 期限を過ぎていれば「N日超過」', () => {
  assert.deepEqual(dueLabel('2026-11-30', TODAY, false), {
    date: '2026-11-30',
    rel: '2日超過',
    text: '2026-11-30・2日超過',
    title: '2026-11-30（2日超過）',
  });
});

test('dueLabel: 今日・明日', () => {
  assert.equal(dueLabel('2026-12-02', TODAY, false)?.text, '2026-12-02・今日');
  assert.equal(dueLabel('2026-12-03', TODAY, false)?.text, '2026-12-03・明日');
});

test('dueLabel: 2 日後以降は「あとN日」。日付は YYYY-MM-DD', () => {
  assert.deepEqual(dueLabel('2026-12-05', TODAY, false), {
    date: '2026-12-05',
    rel: 'あと3日',
    text: '2026-12-05・あと3日',
    title: '2026-12-05（あと3日）',
  });
  assert.equal(dueLabel('2026-12-14', TODAY, false)?.text, '2026-12-14・あと12日');
});

test('dueLabel: 年が今日と違っても同じ形（年またぎの日数も数える）', () => {
  assert.equal(dueLabel('2027-01-05', TODAY, false)?.text, '2027-01-05・あと34日');
  assert.equal(dueLabel('2025-12-30', TODAY, false)?.text, '2025-12-30・337日超過');
  assert.equal(dueLabel('2027-01-01', '2026-12-31', false)?.text, '2027-01-01・明日');
});

test('dueLabel: 完了したタスクは日付だけ', () => {
  assert.deepEqual(dueLabel('2026-12-05', TODAY, true), {
    date: '2026-12-05',
    rel: '',
    text: '2026-12-05',
    title: '2026-12-05',
  });
  assert.equal(dueLabel('2026-11-30', TODAY, true)?.text, '2026-11-30');
});

test('dueLabel: 期限なしは null', () => {
  assert.equal(dueLabel(null, TODAY, false), null);
  assert.equal(dueLabel('', TODAY, false), null);
});

test('dueLabel: 日付として読めない期限は書かれたまま出し、残り日数を出さない', () => {
  for (const due of ['2026-02-31', '2026-13-01', '来週', '2026/12/05']) {
    assert.deepEqual(dueLabel(due, TODAY, false), { date: due, rel: '', text: due, title: due });
  }
});

test('daysBetween / relativeDays', () => {
  assert.equal(daysBetween('2026-12-02', '2027-12-02'), 365);
  assert.equal(daysBetween('2026-03-01', '2026-02-28'), -1);
  assert.ok(Number.isNaN(daysBetween('2026-02-30', '2026-03-01')));
  assert.equal(relativeDays(-1), '1日超過');
  assert.equal(relativeDays(0), '今日');
  assert.equal(relativeDays(1), '明日');
  assert.equal(relativeDays(2), 'あと2日');
});
