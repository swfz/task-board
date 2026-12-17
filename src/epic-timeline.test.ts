import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  axisTicks,
  barSpan,
  buildTimeline,
  dayCenter,
  dayMarks,
  dueMark,
  sortTimeline,
  taskEnd,
  taskStart,
  timelineRange,
} from '../public/epic-timeline.js';
import type { TimelineTaskInput } from '../public/epic-timeline.js';
import type { BoardState, TaskView } from './board.ts';
import { epicTimeline } from './epic-timeline.ts';
import type { EpicMembers } from './epics.ts';
import type { TaskHistory } from './history.ts';

const TODAY = '2026-12-10';
const task = (o: Partial<TimelineTaskInput>): TimelineTaskInput => ({
  done: false,
  events: [],
  log: [],
  sessions: [],
  ...o,
});

test('timelineRange: 追加日の最古〜今日。タスクが無ければ今日の 1 日だけ', () => {
  assert.deepEqual(timelineRange([], TODAY), { start: TODAY, end: TODAY, days: 1 });
  const r = timelineRange(
    [
      task({ addedDate: '2026-12-05' }),
      task({ addedDate: '2026-12-01', done: true, doneDate: '2026-12-03' }),
      task({ addedDate: null, lastDate: TODAY }),
    ],
    TODAY,
  );
  assert.deepEqual(r, { start: '2026-12-01', end: TODAY, days: 10 });
});

test('taskStart / taskEnd: 追加日が無ければ完了日 → 一番新しい出現の日。未完了は今日まで。始まりより前で終わらない', () => {
  assert.equal(taskStart(task({ addedDate: '2026-12-02' }), TODAY), '2026-12-02');
  assert.equal(
    taskStart(task({ addedDate: null, done: true, doneDate: '2026-12-04', lastDate: '2026-12-06' }), TODAY),
    '2026-12-04',
  );
  assert.equal(taskStart(task({ addedDate: null, lastDate: '2026-12-06' }), TODAY), '2026-12-06');
  assert.equal(taskStart(task({}), TODAY), TODAY);
  assert.equal(taskEnd(task({ addedDate: '2026-12-02' }), TODAY), TODAY);
  assert.equal(taskEnd(task({ addedDate: '2026-12-02', done: true, doneDate: '2026-12-04' }), TODAY), '2026-12-04');
  // 完了日が追加日より前（ありえないデータ）でも、帯の幅は負にしない
  assert.equal(taskEnd(task({ addedDate: '2026-12-05', done: true, doneDate: '2026-12-04' }), TODAY), '2026-12-05');
});

test('barSpan / dayCenter: 日付を範囲に対する % にする。1 日の範囲でも 0 除算しない。範囲の外は端に寄せる', () => {
  const r = { start: '2026-12-01', end: TODAY, days: 10 };
  assert.deepEqual(barSpan(r, '2026-12-01', TODAY), { left: 0, width: 100 });
  assert.deepEqual(barSpan(r, '2026-12-03', '2026-12-04'), { left: 20, width: 20 });
  assert.equal(dayCenter(r, '2026-12-01'), 5);
  assert.equal(dayCenter(r, '2026-11-01'), 5);
  assert.equal(dayCenter(r, '2027-01-01'), 95);
  const one = { start: TODAY, end: TODAY, days: 1 };
  assert.deepEqual(barSpan(one, TODAY, TODAY), { left: 0, width: 100 });
  assert.equal(dayCenter(one, TODAY), 50);
});

test('dayMarks: 同じ日の自動イベント・作業ログ・セッションを 1 つにまとめる。作業があれば強調。added と日付でないものは印にしない', () => {
  const r = { start: '2026-12-01', end: TODAY, days: 10 };
  const marks = dayMarks(
    task({
      events: [
        { date: '2026-12-01', type: 'added' },
        { date: '2026-12-02', type: 'due_changed', from: null, to: '2026-12-08' },
        { date: '2026-12-04', type: 'status_changed', from: ' ', to: '/' },
        { date: '2026-12-04', type: 'children_changed', added: ['a'], removed: ['b'] },
      ],
      log: [
        { date: '2026-12-04', text: '調査した' },
        { date: '12/5', text: '形が違う' },
      ],
      sessions: [{ id: '0f8e2c1a-0000-0000-0000-000000000000', date: '2026-12-06', note: '' }],
    }),
    r,
  );
  assert.deepEqual(
    marks.map((m) => [m.date, m.work, m.lines]),
    [
      ['2026-12-02', false, ['期限 なし → 2026-12-08']],
      ['2026-12-04', true, ['作業ログ: 調査した', '状態 [ ] → [/]', 'サブ項目 追加: a / 削除: b']],
      ['2026-12-06', true, ['セッション: 0f8e2c1a']],
    ],
  );
  assert.equal(marks[1].left, 35);
  assert.equal(marks[1].title, '2026-12-04\n作業ログ: 調査した\n状態 [ ] → [/]\nサブ項目 追加: a / 削除: b');
});

test('dueMark: 期限切れ（未完了で今日より前）・遅れた完了・今日より先（右端に寄せる）を見分ける', () => {
  const r = { start: '2026-12-01', end: TODAY, days: 10 };
  assert.equal(dueMark(task({ due: null }), r, TODAY), null);
  assert.equal(dueMark(task({ due: '来週' }), r, TODAY), null);
  assert.deepEqual(dueMark(task({ due: '2026-12-05' }), r, TODAY), {
    date: '2026-12-05',
    left: 45,
    overdue: true,
    late: false,
    beyond: false,
  });
  assert.deepEqual(dueMark(task({ due: '2026-12-05', done: true, doneDate: '2026-12-07' }), r, TODAY), {
    date: '2026-12-05',
    left: 45,
    overdue: false,
    late: true,
    beyond: false,
  });
  assert.deepEqual(dueMark(task({ due: '2026-12-20' }), r, TODAY), {
    date: '2026-12-20',
    left: 100,
    overdue: false,
    late: false,
    beyond: true,
  });
});

test('sortTimeline: 追加日の古い順。同じなら完了が先、完了どうしは完了日の古い順、それも同じなら元の順', () => {
  const xs = [
    task({ key: 'open-1201', addedDate: '2026-12-01' }),
    task({ key: 'done-1201-b', addedDate: '2026-12-01', done: true, doneDate: '2026-12-05' }),
    task({ key: 'done-1201-a', addedDate: '2026-12-01', done: true, doneDate: '2026-12-03' }),
    task({ key: 'open-1130', addedDate: '2026-11-30' }),
    task({ key: 'open-1201-2', addedDate: '2026-12-01' }),
  ];
  assert.deepEqual(
    sortTimeline(xs, TODAY).map((t) => t.key),
    ['open-1130', 'done-1201-a', 'done-1201-b', 'open-1201', 'open-1201-2'],
  );
});

test('axisTicks / buildTimeline: 両端と中ほどの目盛り。応答が無ければ null', () => {
  assert.deepEqual(
    axisTicks({ start: TODAY, end: TODAY, days: 1 }).map((t) => t.date),
    [TODAY],
  );
  assert.deepEqual(
    axisTicks({ start: '2026-12-01', end: TODAY, days: 10 }).map((t) => [t.date, t.align]),
    [
      ['2026-12-01', 'start'],
      ['2026-12-05', 'center'],
      [TODAY, 'end'],
    ],
  );
  assert.equal(buildTimeline(null), null);
  assert.equal(buildTimeline({ noteDate: null, tasks: [] }), null);
  const v = buildTimeline({
    noteDate: TODAY,
    tasks: [
      task({ key: 'b', addedDate: '2026-12-06', due: '2026-12-08' }),
      task({ key: 'a', addedDate: '2026-12-01', done: true, doneDate: '2026-12-02' }),
    ],
  })!;
  assert.deepEqual(v.range, { start: '2026-12-01', end: TODAY, days: 10 });
  assert.deepEqual(
    v.rows.map((r) => [r.task.key, r.start, r.end, r.bar]),
    [
      ['a', '2026-12-01', '2026-12-02', { left: 0, width: 20 }],
      ['b', '2026-12-06', TODAY, { left: 50, width: 50 }],
    ],
  );
  assert.equal(v.rows[1].due?.overdue, true);
});

// ---- サーバー側（src/epic-timeline.ts） ----

const row = (o: Partial<TaskView>): TaskView => ({
  id: `${o.key}\u00000`,
  line: 0,
  raw: '',
  status: ' ',
  checked: false,
  body: o.key ?? '',
  key: '',
  due: null,
  group: 'none',
  taskId: null,
  epic: null,
  duplicateId: false,
  blockId: null,
  links: [],
  tags: [],
  children: [],
  contextId: null,
  ...o,
});

const ctx = (
  id: string,
  o: { taskId?: string; status?: 'active' | 'deleted'; log?: { date: string; text: string }[] },
) => ({
  id,
  task: '',
  ...(o.taskId ? { taskId: o.taskId } : {}),
  status: o.status ?? 'active',
  updated: '',
  body: '',
  log: (o.log ?? []).map((l, i) => ({ id: `l${i}`, created: '', ...l })),
  sessions: [{ id: '0f8e2c1a-0000-0000-0000-000000000000', cwd: '/x', note: 'メモ', date: '2026-12-09', created: '' }],
});

test('epicTimeline: 未完了は表示中のノートから、完了は一番新しい出現のノートから遡る。作業ログ・セッションを添える', async () => {
  const state = {
    note: { date: TODAY, obsidianUrl: '' },
    tasks: [row({ key: 'open', line: 3, taskId: 'op0001', contextId: 'c1', epic: 'E' })],
    contexts: {
      c1: ctx('c1', { taskId: 'op0001', log: [{ date: '2026-12-08', text: '進めた' }] }),
      c2: ctx('c2', { taskId: 'dn0001', log: [{ date: '2026-12-02', text: '片付けた' }] }),
      c3: ctx('c3', { taskId: 'dn0002', status: 'deleted', log: [{ date: '2026-12-02', text: '消したもの' }] }),
    },
  } as unknown as BoardState;
  const members = new Map<string, EpicMembers>([
    [
      'E',
      {
        name: 'E',
        open: [{ body: 'open', taskId: 'op0001', key: 'open', status: ' ', due: '2026-12-09', line: 3 }],
        completed: [
          { body: '完了 2', taskId: 'dn0002', key: 'done2', due: null, doneDate: '2026-12-04', lastDate: '2026-12-04' },
          { body: '完了 1', taskId: 'dn0001', key: 'done1', due: null, doneDate: '2026-12-02', lastDate: '2026-12-03' },
          { body: 'ID なし', taskId: null, key: 'noid', due: null, doneDate: '2026-12-05', lastDate: '2026-12-06' },
        ],
        nextDue: '2026-12-09',
      },
    ],
  ]);
  const calls: [string, string, string | null][] = [];
  const history = {
    get: async (key: string, noteDate: string, taskId: string | null = null): Promise<TaskHistory> => {
      calls.push([key, noteDate, taskId]);
      return {
        key,
        taskId,
        noteDate,
        addedDate: '2026-12-01',
        truncated: false,
        scanned: 1,
        found: 1,
        events: [
          { date: '2026-12-01', type: 'added', status: ' ', due: null },
          { date: noteDate, type: 'status_changed', from: ' ', to: 'x' },
        ],
      };
    },
  };
  const r = await epicTimeline({ state, history, members }, 'E');
  assert.equal(r.noteDate, TODAY);
  assert.deepEqual(calls.sort(), [
    ['done1', '2026-12-03', 'dn0001'],
    ['done2', '2026-12-04', 'dn0002'],
    ['noid', '2026-12-06', null],
    ['open', TODAY, 'op0001'],
  ]);
  // 未完了 → 完了（完了日の新しい順）
  assert.deepEqual(
    r.tasks.map((t) => [t.key, t.rowId, t.done, t.doneDate, t.lastDate]),
    [
      ['open', 'open\u00000', false, null, TODAY],
      ['noid', null, true, '2026-12-05', '2026-12-06'],
      ['done2', null, true, '2026-12-04', '2026-12-04'],
      ['done1', null, true, '2026-12-02', '2026-12-03'],
    ],
  );
  // added は印にしないので除く
  assert.ok(r.tasks.every((t) => t.events.every((e) => (e.type as string) !== 'added')));
  assert.deepEqual(r.tasks[0].log, [{ date: '2026-12-08', text: '進めた' }]);
  assert.deepEqual(r.tasks[0].sessions, [
    { id: '0f8e2c1a-0000-0000-0000-000000000000', date: '2026-12-09', note: 'メモ' },
  ]);
  // 過去の完了は ID を記録したコンテキストを読む（削除済みは読まない）。ID の無い完了はコンテキストを引けない
  assert.deepEqual(r.tasks[3].log, [{ date: '2026-12-02', text: '片付けた' }]);
  assert.deepEqual(r.tasks[2].log, []);
  assert.deepEqual(r.tasks[1].log, []);

  // 無いエピックは空
  assert.deepEqual((await epicTimeline({ state, history, members }, '無い')).tasks, []);
});
