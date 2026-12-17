import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { EpicNoteTask, EpicSummary } from './epics.ts';
import { epicMembers, epicStats } from './epics.ts';

const t = (
  key: string,
  status: string,
  epic: string | null,
  taskId: string | null = null,
  due: string | null = null,
): EpicNoteTask => ({
  key,
  status,
  epic,
  taskId,
  due,
});
/** 件数だけを比べる（完了の一覧は別のテストで見る） */
const counts = (r: EpicSummary[]) => r.map(({ completed: _, ...s }) => s);

test('epicStats: 完了は過去のノートからも数え、未完了は表示中のノートにあるものだけ。一番近い期限を出す', () => {
  const r = epicStats([
    {
      date: '2026-12-03',
      tasks: [t('a', ' ', 'DB', 'ia', '2026-12-10'), t('b', '/', 'DB', null, '2026-12-05'), t('c', ' ', null)],
    },
    { date: '2026-12-02', tasks: [t('a', ' ', 'DB', 'ia'), t('d', 'x', 'DB'), t('e', 'x', '採用')] },
    { date: '2026-12-01', tasks: [t('f', ' ', 'DB'), t('g', '-', 'DB'), t('h', 'X', 'DB', 'ih')] },
  ]);
  assert.deepEqual(counts(r), [
    { name: 'DB', total: 4, done: 2, nextDue: '2026-12-05' },
    { name: '採用', total: 1, done: 1, nextDue: null },
  ]);
});

test('epicStats: 一番新しい出現で決める（エピックを外した・変えた・完了にした）。ID を後から付けた古い行は別に数えない', () => {
  const r = epicStats([
    { date: '2026-12-03', tasks: [t('a', ' ', null, 'ia'), t('b', ' ', 'B', 'ib'), t('k', ' ', 'A', 'ik')] },
    { date: '2026-12-02', tasks: [t('a', ' ', 'A', 'ia'), t('b', ' ', 'A', 'ib'), t('c', 'x', 'A')] },
    { date: '2026-12-01', tasks: [t('c', ' ', 'A'), t('k', 'x', 'A')] },
  ]);
  // a はエピックを外した、b は A から B に変えた、c は完了、k は ID の無い完了の行が古いノートにあるが、ID 付きの行が新しいので未完了 1 件
  assert.deepEqual(counts(r), [
    { name: 'A', total: 2, done: 1, nextDue: null },
    { name: 'B', total: 1, done: 0, nextDue: null },
  ]);
});

test('epicStats: 同じ本文でも ID が違えば別のタスクとして数える', () => {
  const r = epicStats([
    { date: '2026-12-03', tasks: [t('日報', ' ', 'R', 'i3')] },
    { date: '2026-12-02', tasks: [t('日報', 'x', 'R', 'i2')] },
    { date: '2026-12-01', tasks: [t('日報', 'x', 'R', 'i1')] },
  ]);
  assert.deepEqual(counts(r), [{ name: 'R', total: 3, done: 2, nextDue: null }]);
});

test('epicStats: 完了の一覧は完了日の新しい順。完了日は完了の行として続けて現れた一番古いノートの日付', () => {
  const tb = (key: string, status: string, epic: string | null, taskId: string | null = null): EpicNoteTask => ({
    ...t(key, status, epic, taskId),
    body: `本文 ${key}`,
  });
  const r = epicStats([
    { date: '2026-12-03', tasks: [tb('a', 'x', 'E', 'ia'), tb('n', ' ', 'E')] },
    { date: '2026-12-02', tasks: [tb('a', 'x', 'E', 'ia'), tb('b', 'x', 'E')] },
    { date: '2026-12-01', tasks: [tb('a', ' ', 'E', 'ia'), tb('b', 'x', 'E'), tb('c', 'x', 'E')] },
    { date: '2026-11-30', tasks: [tb('b', ' ', 'E'), tb('c', ' ', 'E')] },
  ]);
  assert.equal(r.length, 1);
  assert.deepEqual(
    r[0].completed.map((c) => [c.body, c.doneDate]),
    [
      ['本文 a', '2026-12-02'],
      ['本文 b', '2026-12-01'],
      ['本文 c', '2026-12-01'],
    ],
  );
  assert.deepEqual(counts(r), [{ name: 'E', total: 4, done: 3, nextDue: null }]);
});

test('epicStats: 以前の名前（aliases）の行は今の名前のエピックとして数える', () => {
  const r = epicStats(
    [
      { date: '2026-12-03', tasks: [t('a', ' ', '新', null, '2026-12-09'), t('b', ' ', '別')] },
      { date: '2026-12-02', tasks: [t('c', 'x', '旧'), t('d', 'x', '新')] },
    ],
    new Map([['旧', '新']]),
  );
  assert.deepEqual(counts(r), [
    { name: '新', total: 3, done: 2, nextDue: '2026-12-09' },
    { name: '別', total: 1, done: 0, nextDue: null },
  ]);
  assert.deepEqual(r[0].completed.map((c) => c.body).sort(), ['c', 'd']);
});

test('epicStats: 表示中のノートで使われている名前は、以前の名前でも付け替えない（名前を変えた後に同じ名前を使い始めた）', () => {
  const r = epicStats(
    [
      { date: '2026-12-03', tasks: [t('a', ' ', 'DB移行'), t('n', ' ', 'DB')] },
      { date: '2026-12-02', tasks: [t('c', 'x', 'DB')] },
    ],
    new Map([['DB', 'DB移行']]),
  );
  assert.deepEqual(
    counts(r)
      .map((e) => [e.name, e.total, e.done])
      .sort(),
    [
      ['DB', 2, 1],
      ['DB移行', 1, 0],
    ],
  );
});

test('epicMembers: 対象タスクの件数は epicStats の total・done と一致する（aliases・表示中の名前・ID の後付け・重複）', () => {
  const notes = [
    {
      date: '2026-12-03',
      tasks: [
        { ...t('a', ' ', '新', 'ia'), line: 1 },
        { ...t('a', ' ', '新'), line: 2 }, // ID 付きの行と同じキーの ID の無い行（同じタスクとみなして数えない）
        { ...t('b', '/', 'DB'), line: 3 }, // 表示中のノートで使っている以前の名前は付け替えない
        { ...t('d', 'x', '新', 'id'), line: 4 },
        { ...t('z', '-', '新'), line: 5 },
      ],
    },
    { date: '2026-12-02', tasks: [t('c', 'x', '旧'), t('d', 'x', '新', 'id'), t('e', 'x', 'DB')] },
    { date: '2026-12-01', tasks: [t('c', 'x', '旧'), t('d', ' ', '新', 'id'), t('f', 'x', '新'), t('a', 'x', '新')] },
  ];
  const aliases = new Map([
    ['旧', '新'],
    ['DB', '新'],
  ]);
  const members = epicMembers(notes, aliases);
  const stats = epicStats(notes, aliases);
  for (const s of stats) {
    const m = members.get(s.name)!;
    assert.equal(m.open.length + m.completed.length, s.total, s.name);
    assert.equal(m.completed.length, s.done, s.name);
  }
  const m = members.get('新')!;
  assert.deepEqual(
    m.open.map((o) => [o.key, o.taskId, o.line]),
    [['a', 'ia', 1]],
  );
  // 完了には照合キーと一番新しい出現の日（遡りの起点）を持たせる。完了日は続けて完了だった一番古い日
  assert.deepEqual(m.completed.map((c) => [c.key, c.taskId, c.doneDate, c.lastDate]).sort(), [
    ['c', null, '2026-12-01', '2026-12-02'],
    ['d', 'id', '2026-12-02', '2026-12-03'],
    ['f', null, '2026-12-01', '2026-12-01'],
  ]);
  assert.deepEqual(
    members.get('DB')!.open.map((o) => o.key),
    ['b'],
  );
  assert.deepEqual(
    members.get('DB')!.completed.map((o) => o.key),
    ['e'],
  );
});
