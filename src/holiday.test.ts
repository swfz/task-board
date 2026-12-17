import assert from 'node:assert/strict';
import { test } from 'node:test';
import { holidayName, isJapaneseHoliday } from '../public/holiday.js';

/** その年の祝日（YYYY-MM-DD）を 1/1 から 12/31 まで 1 日ずつ判定して集める */
const holidaysOf = (year: number) => {
  const out: string[] = [];
  for (let t = Date.UTC(year, 0, 1); t < Date.UTC(year + 1, 0, 1); t += 86400000) {
    const d = new Date(t).toISOString().slice(0, 10);
    if (isJapaneseHoliday(d)) out.push(d);
  }
  return out;
};

test('isJapaneseHoliday: 2026 年の祝日（内閣府の一覧と同じ。5/6 は振替休日、9/22 は国民の休日）', () => {
  assert.deepEqual(holidaysOf(2026), [
    '2026-01-01',
    '2026-01-12',
    '2026-02-11',
    '2026-02-23',
    '2026-03-20',
    '2026-04-29',
    '2026-05-03',
    '2026-05-04',
    '2026-05-05',
    '2026-05-06',
    '2026-07-20',
    '2026-08-11',
    '2026-09-21',
    '2026-09-22',
    '2026-09-23',
    '2026-10-12',
    '2026-11-03',
    '2026-11-23',
  ]);
});

test('isJapaneseHoliday: 2027 年の祝日（3/22 は春分の日が日曜の振替休日）', () => {
  assert.deepEqual(holidaysOf(2027), [
    '2027-01-01',
    '2027-01-11',
    '2027-02-11',
    '2027-02-23',
    '2027-03-21',
    '2027-03-22',
    '2027-04-29',
    '2027-05-03',
    '2027-05-04',
    '2027-05-05',
    '2027-07-19',
    '2027-08-11',
    '2027-09-20',
    '2027-09-23',
    '2027-10-11',
    '2027-11-03',
    '2027-11-23',
  ]);
});

test('isJapaneseHoliday: 東京オリンピックで動いた 2020・2021 年の海の日・スポーツの日・山の日', () => {
  assert.deepEqual(
    holidaysOf(2020).filter((d) => d >= '2020-07-01' && d <= '2020-10-31'),
    ['2020-07-23', '2020-07-24', '2020-08-10', '2020-09-21', '2020-09-22'],
  );
  // 2021 年は山の日（8/8）が日曜で 8/9 が振替休日
  assert.deepEqual(
    holidaysOf(2021).filter((d) => d >= '2021-07-01' && d <= '2021-10-31'),
    ['2021-07-22', '2021-07-23', '2021-08-08', '2021-08-09', '2021-09-20', '2021-09-23'],
  );
});

test('holidayName: 祝日名・振替休日・国民の休日', () => {
  assert.equal(holidayName('2026-01-01'), '元日');
  assert.equal(holidayName('2026-03-20'), '春分の日');
  assert.equal(holidayName('2026-05-06'), '振替休日');
  assert.equal(holidayName('2026-07-20'), '海の日');
  assert.equal(holidayName('2026-09-21'), '敬老の日');
  assert.equal(holidayName('2026-09-22'), '国民の休日');
  assert.equal(holidayName('2026-09-23'), '秋分の日');
  assert.equal(holidayName('2026-10-12'), 'スポーツの日');
  assert.equal(holidayName('2026-12-04'), null);
});

test('isJapaneseHoliday: 祝日でない日・年末年始・読めない日付は false', () => {
  for (const d of [
    '2026-12-04',
    '2026-12-29',
    '2026-12-31',
    '2027-01-02',
    '2027-01-03',
    '2026-05-07',
    '2026-07-21',
    '2026-09-24',
  ]) {
    assert.equal(isJapaneseHoliday(d), false, d);
  }
  // 祝日でない土日も false（土日かどうかは呼び出し側で見る）
  assert.equal(isJapaneseHoliday('2026-12-05'), false);
  assert.equal(isJapaneseHoliday('2026-12-06'), false);
  assert.equal(isJapaneseHoliday('2026-02-31'), false);
  assert.equal(isJapaneseHoliday('2026/01/01'), false);
});
