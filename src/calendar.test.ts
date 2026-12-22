import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildCalendar, calendarDates, defaultDay, monthOf, shiftMonth } from '../public/calendar.js';

const TODAY = '2026-12-22';
const task = (id: string, due: string | null, status = ' ') => ({ id, due, status, checked: /x/i.test(status) });

test('月の移動は年をまたぐ', () => {
  assert.equal(monthOf(TODAY), '2026-12');
  assert.equal(shiftMonth('2026-12', 1), '2027-01');
  assert.equal(shiftMonth('2026-01', -1), '2025-12');
  assert.equal(shiftMonth('2026-12', 0), '2026-12');
});

test('マス目は日曜始まりで、どの月も 42 日', () => {
  const dec = calendarDates('2026-12');
  assert.equal(dec[0], '2026-11-29');
  assert.equal(dec[41], '2027-01-09');
  // 1 日が日曜で 28 日しかない月（4 週で収まる）でも 6 週
  const feb = calendarDates('2026-02');
  assert.equal(feb[0], '2026-02-01');
  assert.equal(feb.length, 42);
  assert.equal(new Set(feb).size, 42);
});

test('月を移したときに選ぶ日は、今日を含む月なら今日、それ以外は 1 日', () => {
  assert.equal(defaultDay('2026-12', TODAY), TODAY);
  assert.equal(defaultDay('2027-01', TODAY), '2027-01-01');
});

test('期限の日に振り分け、前後の月の日のマスにも出す', () => {
  const c = buildCalendar([task('a', TODAY), task('b', '2026-11-30'), task('c', '2027-01-01')], '2026-12', TODAY);
  const at = (d: string) => c.days.find((x) => x.date === d);
  assert.deepEqual(
    at(TODAY)?.tasks.map((t) => t.id),
    ['a'],
  );
  assert.equal(at(TODAY)?.isToday, true);
  assert.equal(at(TODAY)?.weekday, 2);
  assert.equal(at('2026-11-30')?.inMonth, false);
  assert.equal(at('2026-11-30')?.open, 1);
  assert.equal(at('2027-01-01')?.holiday, '元日');
  assert.equal(at('2027-01-01')?.tasks.length, 1);
  assert.equal(c.before + c.after, 0);
});

test('マス目の外の件数は、完了と取り消しを数えない', () => {
  const c = buildCalendar(
    [
      task('a', '2026-11-28'),
      task('b', '2026-10-01', '/'),
      task('c', '2026-10-01', 'x'),
      task('d', '2026-10-01', '-'),
      task('e', '2027-01-10'),
      task('f', '2027-02-01', 'X'),
    ],
    '2026-12',
    TODAY,
  );
  assert.equal(c.before, 2);
  assert.equal(c.after, 1);
});

test('期限が無い・実在しない・形式の違う期限は undated に入れる', () => {
  const c = buildCalendar([task('a', null), task('b', '2026-02-31'), task('c', '来週')], '2026-12', TODAY);
  assert.deepEqual(
    c.undated.map((t) => t.id),
    ['a', 'b', 'c'],
  );
});

test('マスには未完了を先に 3 件まで出し、超えたら 2 件と残りの数にする', () => {
  const three = [task('a', TODAY, 'x'), task('b', TODAY), task('c', TODAY, '-')];
  const day = (ts: ReturnType<typeof task>[]) =>
    buildCalendar(ts, '2026-12', TODAY).days.find((x) => x.date === TODAY)!;
  const d3 = day(three);
  assert.deepEqual(
    d3.shown.map((t) => t.id),
    ['b', 'a', 'c'],
  );
  assert.equal(d3.rest, 0);
  assert.equal(d3.open, 1);
  // 下の一覧に使う tasks はノートの行順のまま
  assert.deepEqual(
    d3.tasks.map((t) => t.id),
    ['a', 'b', 'c'],
  );
  const d4 = day([...three, task('d', TODAY)]);
  assert.deepEqual(
    d4.shown.map((t) => t.id),
    ['b', 'd'],
  );
  assert.equal(d4.rest, 2);
});
