import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EVENT_TITLE, eventText, mergeState, mergeTimeline, sameJson, statusLabel, wikiText } from '../public/state.js';

interface State {
  tasks: { id: string; text: string }[];
  contexts: Record<string, { id: string; body: string }>;
  orphans: { id: string }[];
  duplicateIds: string[];
  done: { days: { date: string; count: number }[] };
  epicContexts?: { id: string; name: string }[];
  version: number;
}

const state = (over: Partial<State> = {}): State => ({
  tasks: [
    { id: 'a', text: 'タスクA' },
    { id: 'b', text: 'タスクB' },
  ],
  contexts: { c1: { id: 'c1', body: '本文1' }, c2: { id: 'c2', body: '本文2' } },
  orphans: [{ id: 'o1' }],
  duplicateIds: ['dup'],
  done: { days: [{ date: '2026-12-01', count: 1 }] },
  epicContexts: [
    { id: 'e1', name: 'エピック1' },
    { id: 'e2', name: 'エピック2' },
  ],
  version: 1,
  ...over,
});

test('wikiText: [[target|alias]] は alias、[[path/target]] は末尾の名前にする', () => {
  assert.equal(wikiText('[[foo/bar|表示名]] と [[foo/baz]]'), '表示名 と baz');
  assert.equal(wikiText('リンク無し'), 'リンク無し');
});

test('sameJson: 同じ参照・同じ内容は true、内容が違えば false', () => {
  const o = { a: 1 };
  assert.equal(sameJson(o, o), true);
  assert.equal(sameJson({ a: 1 }, { a: 1 }), true);
  assert.equal(sameJson({ a: 1 }, { a: 2 }), false);
});

test('mergeState: prev が null / undefined なら next をそのまま返す', () => {
  const next = state();
  assert.equal(mergeState(null, next), next);
  assert.equal(mergeState(undefined, next), next);
});

test('mergeState: 内容が同じものは前の参照のまま', () => {
  const prev = state();
  const next = state();
  const merged = mergeState(prev, next);
  assert.equal(merged.tasks[0], prev.tasks[0]);
  assert.equal(merged.tasks[1], prev.tasks[1]);
  assert.equal(merged.contexts.c1, prev.contexts.c1);
  assert.equal(merged.contexts.c2, prev.contexts.c2);
  assert.equal(merged.orphans, prev.orphans);
  assert.equal(merged.duplicateIds, prev.duplicateIds);
  assert.equal(merged.done, prev.done);
  assert.equal(merged.epicContexts![0], prev.epicContexts![0]);
  assert.equal(merged.epicContexts![1], prev.epicContexts![1]);
});

test('mergeState: 変わったものだけ新しい参照になり、他の項目は next の値を使う', () => {
  const prev = state();
  const next = state({
    tasks: [
      { id: 'a', text: 'タスクA' },
      { id: 'b', text: 'タスクB（変更）' },
      { id: 'c', text: '新しいタスク' },
    ],
    contexts: {
      c1: { id: 'c1', body: '本文1' },
      c2: { id: 'c2', body: '本文2（変更）' },
      c3: { id: 'c3', body: '新規' },
    },
    orphans: [],
    duplicateIds: [],
    done: { days: [] },
    epicContexts: [
      { id: 'e1', name: 'エピック1（変更）' },
      { id: 'e2', name: 'エピック2' },
    ],
    version: 2,
  });
  const merged = mergeState(prev, next);
  assert.equal(merged.tasks[0], prev.tasks[0]);
  assert.equal(merged.tasks[1], next.tasks[1]);
  assert.equal(merged.tasks[2], next.tasks[2]);
  assert.equal(merged.contexts.c1, prev.contexts.c1);
  assert.equal(merged.contexts.c2, next.contexts.c2);
  assert.equal(merged.contexts.c3, next.contexts.c3);
  assert.equal(merged.orphans, next.orphans);
  assert.equal(merged.duplicateIds, next.duplicateIds);
  assert.equal(merged.done, next.done);
  assert.equal(merged.epicContexts![0], next.epicContexts![0]);
  assert.equal(merged.epicContexts![1], prev.epicContexts![1]);
  assert.equal(merged.version, 2);
});

test('mergeState: next に無いタスク・コンテキストは落ちる', () => {
  const prev = state();
  const next = state({ tasks: [{ id: 'a', text: 'タスクA' }], contexts: {} });
  const merged = mergeState(prev, next);
  assert.deepEqual(merged.tasks, [prev.tasks[0]]);
  assert.deepEqual(merged.contexts, {});
});

test('mergeState: epicContexts が無い state は空配列になる', () => {
  const { epicContexts: _p, ...prevRest } = state();
  const { epicContexts: _n, ...nextRest } = state();
  const prev: State = prevRest;
  const next: State = nextRest;
  assert.deepEqual(mergeState(prev, next).epicContexts, []);
  // prev だけに無い場合も next の要素を使う
  const withEpics = state();
  const merged = mergeState(prev, withEpics);
  assert.equal(merged.epicContexts![0], withEpics.epicContexts![0]);
});

test('statusLabel: 既知の記号は日本語、未知の記号は [c]', () => {
  assert.equal(statusLabel(' '), '未着手');
  assert.equal(statusLabel('/'), '進行中');
  assert.equal(statusLabel('>'), '返事待ち');
  assert.equal(statusLabel('x'), '完了');
  assert.equal(statusLabel('X'), '完了');
  assert.equal(statusLabel('-'), '取り消し');
  assert.equal(statusLabel('?'), '[?]');
});

test('eventText: added は状態と期限（あれば）', () => {
  assert.equal(eventText({ date: '2026-12-01', type: 'added', status: ' ', due: null }), 'Todo に追加（未着手）');
  assert.equal(
    eventText({ date: '2026-12-01', type: 'added', status: '/', due: '2026-12-05' }),
    'Todo に追加（進行中、期限 2026-12-05）',
  );
});

test('eventText: due_changed は設定・削除・変更で文言が変わる', () => {
  assert.equal(
    eventText({ date: '2026-12-01', type: 'due_changed', from: null, to: '2026-12-05' }),
    '期限を設定: 2026-12-05',
  );
  assert.equal(
    eventText({ date: '2026-12-01', type: 'due_changed', from: '2026-12-05', to: null }),
    '期限を削除（2026-12-05）',
  );
  assert.equal(
    eventText({ date: '2026-12-01', type: 'due_changed', from: '2026-12-05', to: '2026-12-08' }),
    '期限を変更: 2026-12-05 → 2026-12-08',
  );
});

test('eventText: status_changed は前後の状態', () => {
  assert.equal(eventText({ date: '2026-12-01', type: 'status_changed', from: ' ', to: 'x' }), '状態: 未着手 → 完了');
});

test('eventText: children_changed は追加・削除を行ごとに出し、wiki リンクを表示名にする', () => {
  assert.equal(
    eventText({ date: '2026-12-01', type: 'children_changed', added: ['[[a/b|子1]]', '子2'], removed: ['[[x/y]]'] }),
    '＋ 子1\n＋ 子2\n－ y',
  );
});

test('eventText: 未知の type は type をそのまま返す', () => {
  assert.equal(eventText({ type: 'gap' }), 'gap');
});

test('EVENT_TITLE: 既知の 4 種類だけを持つ', () => {
  assert.deepEqual(Object.keys(EVENT_TITLE).sort(), ['added', 'children_changed', 'due_changed', 'status_changed']);
});

test('mergeTimeline: 日付の降順に並べる', () => {
  const items = mergeTimeline(
    {
      events: [
        { date: '2026-12-01', type: 'added', status: ' ', due: null },
        { date: '2026-12-03', type: 'status_changed', from: ' ', to: '/' },
      ],
    },
    [{ id: 'l1', date: '2026-12-02', text: '作業' }],
  );
  assert.deepEqual(
    items.map((i) => [i.kind, i.date]),
    [
      ['auto', '2026-12-03'],
      ['log', '2026-12-02'],
      ['auto', '2026-12-01'],
    ],
  );
});

test('mergeTimeline: 同じ日は作業ログを先に、同じ種類の中では後に書いたものを先に出す', () => {
  const items = mergeTimeline(
    {
      events: [
        { date: '2026-12-01', type: 'added', status: ' ', due: null },
        { date: '2026-12-01', type: 'due_changed', from: null, to: '2026-12-05' },
      ],
    },
    [
      { id: 'l1', date: '2026-12-01', text: '1つめ' },
      { id: 'l2', date: '2026-12-01', text: '2つめ' },
    ],
  );
  assert.deepEqual(
    items.map((i) => (i.kind === 'log' ? i.entry.id : i.event.type)),
    ['l2', 'l1', 'due_changed', 'added'],
  );
});

test('mergeTimeline: 未知の種別のイベントを落とす（order は落とす前の位置のまま）', () => {
  const items = mergeTimeline(
    {
      events: [
        { date: '2026-12-01', type: 'gap' },
        { date: '2026-12-02', type: 'added', status: ' ', due: null },
      ],
    },
    [],
  );
  assert.equal(items.length, 1);
  assert.equal(items[0].kind, 'auto');
  assert.equal(items[0].order, 0);
});

test('mergeTimeline: history / log が null なら空、片方だけでも並ぶ', () => {
  assert.deepEqual(mergeTimeline(null, null), []);
  assert.deepEqual(mergeTimeline(undefined, undefined), []);
  assert.deepEqual(
    mergeTimeline(null, [{ id: 'l1', date: '2026-12-01', text: '作業' }]).map((i) => i.kind),
    ['log'],
  );
  assert.deepEqual(
    mergeTimeline({ events: [{ date: '2026-12-01', type: 'added', status: ' ', due: null }] }, null).map((i) => i.kind),
    ['auto'],
  );
});
