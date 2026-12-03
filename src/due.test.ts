import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  daysBetween,
  dueLabel,
  dueSummary,
  isNearDue,
  matchesAnyDueFilter,
  matchesDueFilter,
  relativeDays,
  toggleDueFilter,
} from '../public/due.js';
import { dueGroup } from './todo.ts';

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

test('matchesDueFilter: 件数と同じ区分で絞り込む', () => {
  const t = (due: string | null, status = ' ') => ({ due, group: dueGroup(due, TODAY), status, checked: status === 'x' || status === 'X' });
  const pick = (f: 'overdue' | 'today' | 'tomorrow' | 'week') =>
    ['2026-11-30', '2026-12-02', '2026-12-03', '2026-12-09', '2026-12-10'].filter((d) => matchesDueFilter(t(d), f, TODAY));
  assert.deepEqual(pick('overdue'), ['2026-11-30']);
  assert.deepEqual(pick('today'), ['2026-12-02']);
  assert.deepEqual(pick('tomorrow'), ['2026-12-03']);
  assert.deepEqual(pick('week'), ['2026-12-02', '2026-12-03', '2026-12-09']);
  assert.equal(matchesDueFilter(t('2026-12-02', 'x'), 'today', TODAY), false);
  assert.equal(matchesDueFilter(t('2026-11-30', '-'), 'overdue', TODAY), false);
  assert.equal(matchesDueFilter(t('2026-12-02'), null, TODAY), false);
});

test('matchesAnyDueFilter / toggleDueFilter: 複数の区分はどれかに入れば残す（OR）。切り替えは DUE_FILTERS の順', () => {
  const t = (due: string | null) => ({ due, group: dueGroup(due, TODAY), status: ' ', checked: false });
  const days = ['2026-11-30', '2026-12-02', '2026-12-03', '2026-12-09', '2026-12-10'];
  assert.deepEqual(days.filter((d) => matchesAnyDueFilter(t(d), ['today', 'tomorrow'], TODAY)), ['2026-12-02', '2026-12-03']);
  assert.deepEqual(days.filter((d) => matchesAnyDueFilter(t(d), ['overdue', 'today'], TODAY)), ['2026-11-30', '2026-12-02']);
  assert.deepEqual(days.filter((d) => matchesAnyDueFilter(t(d), [], TODAY)), []);
  assert.deepEqual(
    [...days, null].filter((d) => matchesAnyDueFilter(t(d), ['today', 'none'], TODAY)),
    ['2026-12-02', null],
  );
  assert.deepEqual(toggleDueFilter(['overdue'], 'none'), ['overdue', 'none']);
  assert.deepEqual(toggleDueFilter([], 'tomorrow'), ['tomorrow']);
  assert.deepEqual(toggleDueFilter(['tomorrow'], 'today'), ['today', 'tomorrow']);
  assert.deepEqual(toggleDueFilter(['today', 'tomorrow'], 'today'), ['tomorrow']);
  assert.deepEqual(toggleDueFilter(['tomorrow'], 'tomorrow'), []);
});

test('isNearDue: 今日と明日だけ', () => {
  assert.equal(isNearDue('2026-12-01', TODAY), false);
  assert.equal(isNearDue('2026-12-02', TODAY), true);
  assert.equal(isNearDue('2026-12-03', TODAY), true);
  assert.equal(isNearDue('2026-12-04', TODAY), false);
  assert.equal(isNearDue(null, TODAY), false);
  assert.equal(isNearDue('2026-02-31', TODAY), false);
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

test('dueSummary: 超過・今日・明日・7 日以内（今日・明日を含む）・期限なしを数え、完了・取り消しは数えない', () => {
  // group はサーバーの dueGroup（src/todo.ts）で付ける
  const t = (due: string | null, status = ' ') => ({ due, group: dueGroup(due, TODAY), status, checked: status === 'x' || status === 'X' });
  assert.deepEqual(
    dueSummary(
      [
        t('2026-11-30'),
        t('2026-12-01', '/'),
        t('2026-12-02'),
        t('2026-12-02', 'x'),
        t('2026-12-03'),
        t('2026-12-09'),
        t('2026-12-10'),
        t('2026-11-01', '-'),
        t(null),
        t(null, 'x'),
        t('来週'),
      ],
      TODAY,
    ),
    { overdue: 2, today: 1, tomorrow: 1, week: 3, none: 2 },
  );
  // 実在しない日付も、行の色と同じくサーバーの group で数える
  assert.deepEqual(dueSummary([t('2026-02-31')], TODAY), { overdue: 1, today: 0, tomorrow: 0, week: 0, none: 0 });
  assert.deepEqual(dueSummary([], TODAY), { overdue: 0, today: 0, tomorrow: 0, week: 0, none: 0 });
  assert.deepEqual(dueSummary(null, TODAY), { overdue: 0, today: 0, tomorrow: 0, week: 0, none: 0 });
});
