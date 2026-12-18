import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ADDED_MAX_MISSES, doneStats } from './stats.ts';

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
  assert.deepEqual(s.days[0], { date: '2026-11-19', count: 0, added: 0, open: null });
  assert.deepEqual(
    s.days.slice(-3).map((d) => [d.date, d.count]),
    [
      ['2026-11-30', 1],
      ['2026-12-01', 1],
      ['2026-12-02', 2],
    ],
  );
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
  assert.equal(
    s.days.reduce((n, d) => n + d.count, 0),
    3,
  );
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
  assert.deepEqual(
    s.days.slice(-3).map((d) => d.count),
    [1, 0, 1],
  );
});

test('doneStats: 取り消し（-）は完了に数えない', () => {
  assert.equal(doneStats([{ date: TODAY, tasks: [t('a', '-')] }], TODAY).today, 0);
});

// 追加・未完了
const pick = (s: ReturnType<typeof doneStats>, key: 'added' | 'open', dates: string[]) =>
  dates.map((date) => s.days.find((d) => d.date === date)?.[key]);

test('doneStats 追加: 初めて現れた日に数え、繰り越された行は数えない。状態は問わない（初めから完了・取り消しも数える）', () => {
  const s = doneStats(
    [
      { date: '2026-11-30', tasks: [t('a', ' '), t('b', ' ')] },
      { date: '2026-12-01', tasks: [t('a', ' '), t('b', 'x'), t('c', '-'), t('d', 'x')] },
      { date: '2026-12-02', tasks: [t('a', '/'), t('e', ' ')] },
    ],
    TODAY,
  );
  assert.deepEqual(pick(s, 'added', ['2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02']), [0, 2, 2, 1]);
});

test('doneStats 追加: ID で見分ける（文言を直しても同じタスク。同じ本文でも ID が違えば別。ID を後から付けた行は同じタスク）', () => {
  const s = doneStats(
    [
      { date: '2026-11-27', tasks: [t('a', ' '), t('日報', 'x', 'aaaaaa')] },
      // a に ID を付けた。日報は毎日別の ID
      { date: '2026-11-30', tasks: [t('a', ' ', 'k7m2qx'), t('日報', 'x', 'bbbbbb')] },
      // a の文言を直した（ID は同じ）。新しい b は別のタスク
      { date: '2026-12-01', tasks: [t('a2', ' ', 'k7m2qx'), t('b', ' ')] },
      { date: '2026-12-02', tasks: [t('a2', ' ', 'k7m2qx'), t('b', ' ')] },
    ],
    TODAY,
  );
  assert.deepEqual(pick(s, 'added', ['2026-11-27', '2026-11-30', '2026-12-01', '2026-12-02']), [2, 1, 1, 0]);
});

test('doneStats 追加: ID の無い同じ本文は 1 つのタスク。中身のあるノートで 7 件続けて無ければ、次に現れたものは別のタスク', () => {
  const notes = [{ date: '2026-11-02', tasks: [t('週次レビュー', 'x'), t('other', ' ')] }];
  // other だけのノートを ADDED_MAX_MISSES 件はさむ（土日の空のノートは数えない）
  for (let i = 0; i < ADDED_MAX_MISSES; i++) {
    notes.push({ date: `2026-11-${String(3 + i).padStart(2, '0')}`, tasks: [t('other', ' ')] });
    notes.push({ date: `2026-11-${String(10 + i).padStart(2, '0')}`, tasks: [] });
  }
  notes.push({ date: '2026-11-20', tasks: [t('週次レビュー', ' '), t('other', ' ')] });
  // 中身のあるノートを 6 件だけ空けて再び現れたら同じタスク。間の空のノート（土日）は 7 件の数に入れない
  for (let i = 0; i < ADDED_MAX_MISSES - 1; i++) notes.push({ date: `2026-11-${21 + i}`, tasks: [t('other', ' ')] });
  for (const date of ['2026-11-27', '2026-11-28', '2026-11-29']) notes.push({ date, tasks: [] });
  notes.push({ date: '2026-11-30', tasks: [t('週次レビュー', ' '), t('other', ' ')] });
  const s = doneStats(notes, TODAY, 31);
  assert.deepEqual(pick(s, 'added', ['2026-11-02', '2026-11-20', '2026-11-30']), [2, 1, 0]);
});

test('doneStats 追加: 期間の前からあるタスクは期間の初日の追加に数えない（遡りのノートで覚える）', () => {
  const s = doneStats(
    [
      { date: '2026-11-10', tasks: [t('old', ' '), t('old2', ' ', 'zzzzzz')] },
      { date: '2026-11-19', tasks: [t('old', ' '), t('old2', ' ', 'zzzzzz'), t('new', ' ')] },
    ],
    TODAY,
  );
  // 期間は 11-19 から。old / old2 は 11-10 から、new は 11-19 に初めて現れた
  assert.equal(s.days[0].date, '2026-11-19');
  assert.equal(s.days[0].added, 1);
  assert.equal(
    s.days.reduce((n, d) => n + d.added, 0),
    1,
  );
});

test('doneStats 未完了: 完了・取り消しを除いた行の数。空のノートとノートの無い日は前の値を引き継ぐ。前が無ければ null', () => {
  const s = doneStats(
    [
      { date: '2026-11-15', tasks: [t('a', ' '), t('b', ' '), t('c', 'x')] },
      { date: '2026-11-20', tasks: [t('a', ' '), t('b', '/'), t('c', '-'), t('d', 'x'), t('e', ' ')] },
      // 土日の空のノート
      { date: '2026-11-21', tasks: [] },
      { date: '2026-11-24', tasks: [t('a', 'x'), t('b', 'X')] },
    ],
    TODAY,
  );
  // 期間の初日（11-19）は、期間の前の 11-15 の値（2）を引き継ぐ
  assert.deepEqual(
    pick(s, 'open', ['2026-11-19', '2026-11-20', '2026-11-21', '2026-11-22', '2026-11-23', '2026-11-24', '2026-12-02']),
    [2, 3, 3, 3, 3, 0, 0],
  );
  // 期間の前にノートが無ければ、最初の中身のあるノートまでは null
  const n = doneStats([{ date: '2026-11-30', tasks: [t('a', ' ')] }], TODAY);
  assert.deepEqual(pick(n, 'open', ['2026-11-29', '2026-11-30', '2026-12-01']), [null, 1, 1]);
});

test('doneStats 追加: ID を消した行は、直前の ID 付きの行と本文が同じなら同じタスク', () => {
  const s = doneStats(
    [
      { date: '2026-11-30', tasks: [t('a', ' ', 'k7m2qx')] },
      { date: '2026-12-01', tasks: [t('a', ' ')] },
      { date: '2026-12-02', tasks: [t('a', ' ')] },
    ],
    TODAY,
  );
  assert.deepEqual(pick(s, 'added', ['2026-11-30', '2026-12-01', '2026-12-02']), [1, 0, 0]);
});
