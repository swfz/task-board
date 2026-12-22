import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  COLUMNS,
  columnAt,
  columnOf,
  findGrabbed,
  isColumnStatus,
  kanbanColumns,
  unknownMark,
} from '../public/kanban.js';
import { statusLabel } from '../public/state.js';

test('columnOf: 4 種の記号は対応する列、X は完了、取り消しは無し、知らない記号は未着手', () => {
  assert.deepEqual(
    [' ', '/', '>', 'x', 'X', '-', '?'].map((s) => columnOf(s)?.id ?? null),
    ['todo', 'doing', 'waiting', 'done', 'done', null, 'todo'],
  );
});

test('isColumnStatus / unknownMark: 設定できるのは 4 種だけ。元の記号を出すのは知らない記号だけ', () => {
  assert.deepEqual([' ', '/', '>', 'x'].map(isColumnStatus), [true, true, true, true]);
  assert.deepEqual(['X', '-', '?', '', 'xx'].map(isColumnStatus), [false, false, false, false, false]);
  assert.deepEqual([' ', 'x', 'X', '-'].map(unknownMark), [null, null, null, null]);
  assert.equal(unknownMark('?'), '[?]');
});

test('kanbanColumns: 空の列も返し、列の中は渡された順。取り消しは出さない', () => {
  const tasks = ['>', ' ', '-', '?', 'X', ' '].map((status, n) => ({ status, n }));
  assert.deepEqual(
    kanbanColumns(tasks).map((c) => [c.id, c.tasks.map((t) => t.n)]),
    [
      ['todo', [1, 3, 5]],
      ['doing', []],
      ['waiting', [0]],
      ['done', [4]],
    ],
  );
});

test('columnAt: 見えている列の上だけ。隙間・領域の外（横スクロールで隠れた列）は null', () => {
  const rects = [
    { id: 'a', left: 0, right: 100, top: 0, bottom: 50 },
    { id: 'b', left: 110, right: 210, top: 0, bottom: 50 },
  ];
  const board = { left: 0, right: 150, top: 0, bottom: 50 };
  assert.equal(columnAt(50, 10, rects, board), 'a');
  assert.equal(columnAt(120, 10, rects, board), 'b');
  assert.equal(columnAt(105, 10, rects, board), null);
  assert.equal(columnAt(180, 10, rects, board), null);
  assert.equal(columnAt(50, 60, rects, board), null);
});

test('時系列の状態の名前は列の名前と同じ', () => {
  for (const c of COLUMNS) assert.equal(statusLabel(c.status), c.label);
});

const row = (line: number, raw: string, taskId: string | null = null) => ({
  line,
  raw,
  taskId,
  status: raw.slice(3, 4),
});

test('findGrabbed: ID の無い行は、前に同じ本文の行が増減しても別の行を返さない', () => {
  const a = row(2, '- [ ] 日報 [due:: 2026-12-22]');
  const b = row(3, '- [ ] 日報 [due:: 2026-12-29]');
  const moved = row(3, a.raw);
  assert.equal(findGrabbed(a, [row(2, '- [ ] 日報 [due:: 2026-12-15]'), moved, row(4, b.raw)]), moved);
  assert.equal(findGrabbed(a, [row(2, b.raw)]), null);
});

test('findGrabbed: 同じ全文の行が複数あれば、行番号も同じときだけ', () => {
  const same = [row(2, '- [ ] 日報'), row(3, '- [ ] 日報')];
  assert.equal(findGrabbed(same[1], same), same[1]);
  assert.equal(findGrabbed(row(9, '- [ ] 日報'), same), null);
});

test('findGrabbed: ID のある行は本文や位置が変わっても追う。ID の重複・状態の変化・消えた行は null', () => {
  const g = row(2, '- [/] 資料 [id:: abc234]', 'abc234');
  const edited = row(5, '- [/] 資料を直す [id:: abc234]', 'abc234');
  assert.equal(findGrabbed(g, [edited]), edited);
  assert.equal(findGrabbed(g, [g, edited]), null);
  assert.equal(findGrabbed(g, [row(2, '- [x] 資料 [id:: abc234]', 'abc234')]), null);
  assert.equal(findGrabbed(g, []), null);
});
