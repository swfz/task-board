import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  addedTodayCount,
  addedWithin,
  daysBetween,
  dueLabel,
  dueSummary,
  openCount,
  isNearDue,
  tomorrowSpan,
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
  const t = (due: string | null, status = ' ') => ({
    due,
    group: dueGroup(due, TODAY),
    status,
    checked: status === 'x' || status === 'X',
  });
  const pick = (f: 'overdue' | 'today' | 'tomorrow' | 'week') =>
    ['2026-11-30', '2026-12-02', '2026-12-03', '2026-12-09', '2026-12-10'].filter((d) =>
      matchesDueFilter(t(d), f, TODAY),
    );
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
  assert.deepEqual(
    days.filter((d) => matchesAnyDueFilter(t(d), ['today', 'tomorrow'], TODAY)),
    ['2026-12-02', '2026-12-03'],
  );
  assert.deepEqual(
    days.filter((d) => matchesAnyDueFilter(t(d), ['overdue', 'today'], TODAY)),
    ['2026-11-30', '2026-12-02'],
  );
  assert.deepEqual(
    days.filter((d) => matchesAnyDueFilter(t(d), [], TODAY)),
    [],
  );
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
  const t = (due: string | null, status = ' ') => ({
    due,
    group: dueGroup(due, TODAY),
    status,
    checked: status === 'x' || status === 'X',
  });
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

test('tomorrowSpan / 明日の区分: 翌営業日まで（金曜は土・日・月、土曜は日・月、日曜は月）', () => {
  // 2026-12-04 は金曜（前後に祝日なし）
  assert.equal(tomorrowSpan('2026-12-02'), 1); // 水
  assert.equal(tomorrowSpan('2026-12-04'), 3); // 金
  assert.equal(tomorrowSpan('2026-12-05'), 2); // 土
  assert.equal(tomorrowSpan('2026-12-06'), 1); // 日
  assert.equal(tomorrowSpan('2026-02-31'), 1);
  const FRI = '2026-12-04';
  const t = (due: string) => ({ due, group: dueGroup(due, FRI), status: ' ', checked: false });
  const days = ['2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08'];
  assert.deepEqual(
    days.filter((d) => matchesDueFilter(t(d), 'tomorrow', FRI)),
    ['2026-12-05', '2026-12-06', '2026-12-07'],
  );
  assert.deepEqual(
    days.filter((d) => isNearDue(d, FRI)),
    ['2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07'],
  );
  assert.deepEqual(dueSummary(days.map(t), FRI), { overdue: 0, today: 1, tomorrow: 3, week: 5, none: 0 });
});

test('tomorrowSpan / 明日の区分: 祝日もとばして翌営業日まで', () => {
  assert.equal(tomorrowSpan('2026-05-01'), 6); // 金。土・日・5/4〜5/6（祝日・振替休日）をとばして 5/7（木）まで
  assert.equal(tomorrowSpan('2026-07-17'), 4); // 金。7/20（海の日）をとばして 7/21（火）まで
  assert.equal(tomorrowSpan('2026-09-18'), 6); // 金。9/21〜9/23（敬老の日・国民の休日・秋分の日）をとばして 9/24（木）まで
  assert.equal(tomorrowSpan('2026-02-10'), 2); // 火。2/11（建国記念の日）をとばして 2/12（木）まで
  assert.equal(tomorrowSpan('2026-12-30'), 1); // 水。年末年始は祝日でないので 12/31 まで
  const FRI = '2026-07-17';
  const t = (due: string) => ({ due, group: dueGroup(due, FRI), status: ' ', checked: false });
  const days = ['2026-07-17', '2026-07-20', '2026-07-21', '2026-07-22'];
  assert.deepEqual(
    days.filter((d) => matchesDueFilter(t(d), 'tomorrow', FRI)),
    ['2026-07-20', '2026-07-21'],
  );
  assert.deepEqual(
    days.filter((d) => isNearDue(d, FRI)),
    ['2026-07-17', '2026-07-20', '2026-07-21'],
  );
});

test('openCount: 完了・取り消しを除いた全タスクの数（期限の区分に関係なく。dueSummary と同じ母集団）', () => {
  const t = (status: string, due: string | null = null) => ({
    due,
    group: dueGroup(due, TODAY),
    status,
    checked: status === 'x' || status === 'X',
  });
  assert.equal(openCount([t(' '), t('/', '2026-11-01'), t('x'), t('X'), t('-'), t(' ', '2027-03-01'), t('>')]), 4);
  assert.equal(openCount([]), 0);
  assert.equal(openCount(null), 0);
});

test('addedWithin: 今日から days 日前までに追加されたものだけ。分からないもの・打ち切ったものは入れない', () => {
  const a = (addedDate: string, truncated = false) => ({ addedDate, truncated });
  const T = '2026-12-11';
  assert.equal(addedWithin(a('2026-12-11'), T, 0), true);
  assert.equal(addedWithin(a('2026-12-10'), T, 0), false);
  assert.equal(addedWithin(a('2026-12-09'), T, 2), true);
  assert.equal(addedWithin(a('2026-12-08'), T, 2), false);
  assert.equal(addedWithin(a('2026-12-12'), T, 2), false); // 未来の日付は入れない
  assert.equal(addedWithin(a('2026-12-11', true), T, 7), false);
  assert.equal(addedWithin(null, T, 7), false);
  assert.equal(addedWithin(undefined, T, null), true);
  assert.equal(addedWithin(a('2020-01-01', true), T, null), true);
});

test('addedTodayCount: 今日追加した行を完了も含めて数える。追加日に無い行は今日の追加として数え、届く前は null', () => {
  const T = '2026-12-11';
  const tasks = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }, { id: 'e' }];
  const added = {
    a: { addedDate: '2026-12-11' },
    b: { addedDate: '2026-12-10' },
    c: { addedDate: '2026-12-11', truncated: true },
    d: { addedDate: '2026-12-11' },
  };
  assert.equal(addedTodayCount(tasks, added, T), 3); // a・d と、追加日に無い e
  assert.equal(addedTodayCount(tasks, null, T), null);
  assert.equal(addedTodayCount(null, added, T), null);
  assert.equal(addedTodayCount([], added, T), 0);
});
