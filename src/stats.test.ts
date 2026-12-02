import assert from 'node:assert/strict';
import { test } from 'node:test';
import { doneStats } from './stats.ts';

const TODAY = '2026-12-02';
const t = (key: string, status: string, taskId: string | null = null) => ({ key, status, taskId });

test('doneStats: 初めて完了で現れた日に数え、直近 14 日を古い順に返す', () => {
  const s = doneStats(
    [
      { date: '2026-11-30', tasks: [t('a', ' '), t('b', 'x')] },
      { date: '2026-12-01', tasks: [t('a', 'x'), t('c', '/')] },
      { date: '2026-12-02', tasks: [t('c', 'x'), t('d', 'X'), t('e', ' ')] },
    ],
    TODAY,
  );
  assert.equal(s.days.length, 14);
  assert.deepEqual(s.days[0], { date: '2026-11-19', count: 0 });
  assert.deepEqual(s.days.slice(-3), [
    { date: '2026-11-30', count: 1 },
    { date: '2026-12-01', count: 1 },
    { date: '2026-12-02', count: 2 },
  ]);
  assert.equal(s.today, 2);
  assert.equal(s.week, 4);
});

test('doneStats: 完了の行が次のノートにも残っていても、二重に数えない（ID が後から付いても同じ）', () => {
  const s = doneStats(
    [
      { date: '2026-12-01', tasks: [t('a', 'x'), t('b', 'x')] },
      { date: '2026-12-02', tasks: [t('a', 'x', 'k7m2qx'), t('b', 'x')] },
    ],
    TODAY,
  );
  assert.equal(s.today, 0);
  assert.equal(s.week, 2);
});

test('doneStats: 期間より前に完了したものは数えず、7 日より前は week に入れない。未来のノートは無視する', () => {
  const s = doneStats(
    [
      { date: '2026-11-10', tasks: [t('old', 'x')] },
      { date: '2026-11-20', tasks: [t('old', 'x'), t('p', 'x')] },
      { date: '2026-11-25', tasks: [t('q', 'x')] },
      { date: '2026-11-26', tasks: [t('r', 'x')] },
      { date: '2026-12-05', tasks: [t('f', 'x')] },
    ],
    TODAY,
  );
  assert.equal(s.days.reduce((n, d) => n + d.count, 0), 3);
  assert.equal(s.days.find((d) => d.date === '2026-11-20')?.count, 1);
  assert.equal(s.week, 1);
  assert.equal(s.today, 0);
});

test('doneStats: 同じ本文でも ID が違えば別のタスクとして数える（毎日の「日報」など）', () => {
  const s = doneStats(
    [
      { date: '2026-11-30', tasks: [t('日報', 'x', 'aaaaaa')] },
      { date: '2026-12-01', tasks: [t('日報', 'x', 'bbbbbb')] },
      { date: '2026-12-02', tasks: [t('日報', 'x', 'cccccc'), t('日報', 'x', 'dddddd')] },
    ],
    TODAY,
  );
  assert.equal(s.today, 2);
  assert.equal(s.week, 4);
});

test('doneStats: ID の無い完了の後に同じ本文が ID 付きで出たら同じタスク。その後の別 ID は別に数える', () => {
  const s = doneStats(
    [
      { date: '2026-11-30', tasks: [t('日報', 'x')] },
      { date: '2026-12-01', tasks: [t('日報', 'x', 'aaaaaa')] },
      { date: '2026-12-02', tasks: [t('日報', 'x', 'bbbbbb')] },
    ],
    TODAY,
  );
  assert.deepEqual(s.days.slice(-3).map((d) => d.count), [1, 0, 1]);
});

test('doneStats: 取り消し（-）は完了に数えない', () => {
  assert.equal(doneStats([{ date: TODAY, tasks: [t('a', '-')] }], TODAY).today, 0);
});
