import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  dueGroup,
  editBodyLine,
  editTagsLine,
  epicOf,
  insertIndex,
  InvalidInputError,
  newTaskLine,
  normalizeKey,
  normalizeTag,
  parseTask,
  setDueLine,
  setEpicLine,
  stripTaskId,
  taskIdOf,
  todoBlocks,
  todoRange,
  setStatusLine,
  toggleLine,
  withTaskId,
} from './todo.ts';
import { readText } from './testutil.ts';

const NOTE = await readText(new URL('../fixtures/vault/daily_note/2026-11-28.md', import.meta.url));
const LINES = NOTE.split('\n');

test('todoRange: ## Todo から次の # / ## 見出しの手前まで（### では終わらない）', () => {
  const r = todoRange(LINES)!;
  assert.deepEqual(LINES[r[0]], '## Todo');
  assert.deepEqual(LINES[r[1]], '## Habits');
});

test('todoRange: 見出しが無ければ null、行全体の一致だけを見る', () => {
  assert.deepEqual(todoRange(['# x', '## Todos', '- [ ] a']), null);
  assert.deepEqual(todoRange([' ## Todo', '- [ ] a']), null);
});

test('todoBlocks: トップレベルの - [ 行とインデント行を 1 ブロックにする', () => {
  const blocks = todoBlocks(LINES);
  assert.deepEqual(blocks.length, 8);
  assert.deepEqual(blocks[0].children, ['    - 目次だけ先に決める', '    - 図は後回し']);
  // 地の文の後のインデント行はどのブロックにも入らない
  assert.deepEqual(blocks[6].raw, '- [ ] 小見出しの下のタスク [due:: 2026-11-30]');
  assert.deepEqual(blocks[6].children, []);
  assert.deepEqual(blocks[7].raw, '- [/] 進行中のタスク');
  // Habits のチェックボックスは拾わない
  assert.deepEqual(
    blocks.some((b) => b.raw.includes('散歩')),
    false,
  );
});

test('insertIndex: リスト最終行の直後、リストが無ければ見出しの直後', () => {
  assert.deepEqual(LINES[insertIndex(LINES)! - 1], '- [/] 進行中のタスク');
  assert.deepEqual(insertIndex(['# d', '', '## Todo', '', '## Habits']), 3);
  assert.deepEqual(insertIndex(['## Todo', '- [ ] a', '    - sub', '', '## H']), 3);
  assert.deepEqual(insertIndex(['# none']), null);
});

test('normalizeKey: チェック状態・due・blockid・空白を除く', () => {
  const a = normalizeKey('- [ ] 資料を作る（定例）  [[work/tasks/資料作成]] [due:: 2026-11-27] ^e41560');
  const b = normalizeKey('- [x] 資料を作る（定例） [[work/tasks/資料作成]] [due:: 2026-12-01]');
  const c = normalizeKey('- [ ]   資料を作る（定例） [[work/tasks/資料作成]]   ');
  assert.deepEqual(a, '資料を作る（定例） [[work/tasks/資料作成]]');
  assert.deepEqual(b, a);
  assert.deepEqual(c, a);
  assert.deepEqual(normalizeKey('- [ ] a [due:: 2026-01-01] b'), 'a b');
});

test('parseTask: 期限・リンク・タグ・blockid を取り出す', () => {
  const t = parseTask(
    '- [ ] 週次レビューの準備 [[work/tasks/週次レビュー|レビュー]] #review [due:: 2026-12-03] ^abc-1',
  );
  assert.deepEqual(t.checked, false);
  assert.deepEqual(t.due, '2026-12-03');
  assert.deepEqual(t.links, ['work/tasks/週次レビュー|レビュー']);
  assert.deepEqual(t.tags, ['review']);
  assert.deepEqual(t.blockId, 'abc-1');
  assert.deepEqual(t.body, '週次レビューの準備 [[work/tasks/週次レビュー|レビュー]] #review');
  assert.deepEqual(parseTask('- [x] done').checked, true);
  assert.deepEqual(parseTask('- [/] doing').status, '/');
  assert.deepEqual(parseTask('- [/] doing').checked, false);
  assert.deepEqual(parseTask('- [X] done').checked, true);
});

test('setStatusLine: 括弧の中の 1 文字だけを変える。列に無い記号は受け付けない', () => {
  const rest = ' a [epic:: E] [due:: 2026-01-01] [id:: 7x2uwq] ^id  ';
  for (const s of [' ', '/', '>', 'x']) assert.equal(setStatusLine(`- [?]${rest}`, s), `- [${s}]${rest}`);
  for (const s of ['', '-', 'X', '?', 'xx', '\n']) assert.throws(() => setStatusLine('- [ ] a', s), InvalidInputError);
  assert.throws(() => setStatusLine('普通の行', '/'), InvalidInputError);
});

test('toggleLine: チェック状態だけを変える', () => {
  assert.deepEqual(toggleLine('- [ ] a [due:: 2026-01-01] ^id', true), '- [x] a [due:: 2026-01-01] ^id');
  assert.deepEqual(toggleLine('- [x] a', false), '- [ ] a');
  assert.throws(() => toggleLine('普通の行', true), InvalidInputError);
});

test('editBodyLine: 状態・期限・blockid を保って本文を差し替える', () => {
  assert.deepEqual(
    editBodyLine('- [x] 古い本文 [due:: 2026-11-27] ^e41560', '新しい本文 [[link]]'),
    '- [x] 新しい本文 [[link]] [due:: 2026-11-27] ^e41560',
  );
  assert.deepEqual(editBodyLine('- [ ] a', '  b  '), '- [ ] b');
  assert.throws(() => editBodyLine('- [ ] a', 'b\nc'), InvalidInputError);
  assert.throws(() => editBodyLine('- [ ] a', '   '), InvalidInputError);
});

test('setDueLine: 期限の追加・変更・削除', () => {
  assert.deepEqual(setDueLine('- [ ] a', '2026-12-01'), '- [ ] a [due:: 2026-12-01]');
  assert.deepEqual(setDueLine('- [ ] a ^blk', '2026-12-01'), '- [ ] a [due:: 2026-12-01] ^blk');
  assert.deepEqual(
    setDueLine('- [ ] a [due:: 2026-11-01] #t ^blk', '2026-12-01'),
    '- [ ] a [due:: 2026-12-01] #t ^blk',
  );
  assert.deepEqual(setDueLine('- [ ] a [due:: 2026-11-01] ^blk', null), '- [ ] a ^blk');
  assert.deepEqual(setDueLine('- [ ] a [due:: 2026-11-01] b', null), '- [ ] a b');
  assert.deepEqual(setDueLine('- [ ] a [due:: 2026-11-01]', null), '- [ ] a');
  assert.throws(() => setDueLine('- [ ] a', '12/01'), InvalidInputError);
});

test('newTaskLine: 改行と空文字は受け付けない', () => {
  assert.deepEqual(newTaskLine('新規', null), '- [ ] 新規');
  assert.deepEqual(newTaskLine('新規', '2026-12-01'), '- [ ] 新規 [due:: 2026-12-01]');
  assert.throws(() => newTaskLine('a\r\nb', null), InvalidInputError);
  assert.throws(() => newTaskLine('', null), InvalidInputError);
});

test('dueGroup: 期限切れ / 今週（7日以内）/ それ以降 / 期限なし', () => {
  const today = '2026-11-30';
  assert.deepEqual(dueGroup('2026-11-29', today), 'overdue');
  assert.deepEqual(dueGroup('2026-11-30', today), 'week');
  assert.deepEqual(dueGroup('2026-12-07', today), 'week');
  assert.deepEqual(dueGroup('2026-12-08', today), 'later');
  assert.deepEqual(dueGroup(null, today), 'none');
  assert.deepEqual(dueGroup('いつか', today), 'none');
});

// ---- 行の ID（[id:: ]） ----

const WITH_ID_CASES: { line: string; expected: string; emptyField?: boolean }[] = JSON.parse(
  await readText(new URL('../fixtures/id/with-id-cases.json', import.meta.url)),
);

test('parseTask: [id:: ] を taskId として取り出し、本文の表示からは除く', () => {
  const t = parseTask('- [ ] 請求書を見る #todo [due:: 2026-12-01] [id:: k7m2qx] ^blk01');
  assert.equal(t.taskId, 'k7m2qx');
  assert.equal(t.body, '請求書を見る #todo');
  assert.equal(t.due, '2026-12-01');
  assert.equal(t.blockId, 'blk01');
  assert.equal(parseTask('- [ ] ID なし').taskId, null);
  assert.equal(parseTask('- [ ] 空の ID [id:: ]').taskId, null);
  // 空の欄は飛ばし、空でない最初の値
  assert.equal(taskIdOf('- [ ] a [id:: ] [id:: b8n3wy]'), 'b8n3wy');
  assert.equal(taskIdOf('- [ ] a [id::   b8n3wy  ]'), 'b8n3wy');
});

test('normalizeKey: ID の有無・位置でキーが変わらない', () => {
  for (const { line, expected } of WITH_ID_CASES) {
    assert.equal(normalizeKey(expected), normalizeKey(line), line);
  }
  assert.equal(normalizeKey('- [ ] a [id:: x] [due:: 2026-12-01]'), normalizeKey('- [ ] a [due:: 2026-12-01]'));
});

test('withTaskId / stripTaskId: 位置は本文・due の後ろ、^blockid の前。ID 以外は 1 文字も変えない', () => {
  for (const { line, expected, emptyField } of WITH_ID_CASES) {
    const out = withTaskId(line, 'k7m2qx');
    assert.equal(out, expected, line);
    // 空の [id:: ] に値を入れた行は、ID を外すと欄ごと消える（それ以外は元に戻る）
    if (!emptyField) assert.equal(stripTaskId(out), line, line);
    // 何度付けても 1 つだけ
    assert.equal(withTaskId(out, 'zzzzzz'), out, line);
  }
  // すでに ID があれば変えない
  assert.equal(withTaskId('- [ ] a [id:: b8n3wy]', 'k7m2qx'), '- [ ] a [id:: b8n3wy]');
});

test('editBodyLine: ID を保つ。ID が無ければ newId を付ける。本文に [id:: を含めたら 400', () => {
  const line = '- [/] 古い本文 [due:: 2026-12-01] [id:: k7m2qx] ^blk01';
  assert.equal(editBodyLine(line, '新しい本文'), '- [/] 新しい本文 [due:: 2026-12-01] [id:: k7m2qx] ^blk01');
  // 既存の ID があれば newId は使わない
  assert.equal(editBodyLine(line, '新しい本文', 'zzzzzz'), '- [/] 新しい本文 [due:: 2026-12-01] [id:: k7m2qx] ^blk01');
  assert.equal(editBodyLine('- [ ] a ^b1', 'b', 'b8n3wy'), '- [ ] b [id:: b8n3wy] ^b1');
  assert.equal(editBodyLine('- [ ] a', 'b'), '- [ ] b');
  assert.throws(() => editBodyLine(line, 'x [id:: abcdef]'), InvalidInputError);
});

test('setDueLine: ID を保つ。期限を足すときは [id:: ] の手前。ID が無ければ newId を付ける', () => {
  const line = '- [ ] a [id:: k7m2qx] ^blk01';
  assert.equal(setDueLine(line, '2026-12-01'), '- [ ] a [due:: 2026-12-01] [id:: k7m2qx] ^blk01');
  assert.equal(
    setDueLine('- [ ] a [due:: 2026-11-01] [id:: k7m2qx]', '2026-12-01'),
    '- [ ] a [due:: 2026-12-01] [id:: k7m2qx]',
  );
  assert.equal(setDueLine('- [ ] a [due:: 2026-11-01] [id:: k7m2qx]', null), '- [ ] a [id:: k7m2qx]');
  assert.equal(setDueLine('- [ ] a ^blk01', '2026-12-01', 'b8n3wy'), '- [ ] a [due:: 2026-12-01] [id:: b8n3wy] ^blk01');
  assert.equal(setDueLine('- [ ] a [due:: 2026-11-01]', null, 'b8n3wy'), '- [ ] a [id:: b8n3wy]');
  // 既存の ID があれば newId は使わない
  assert.equal(setDueLine(line, null, 'zzzzzz'), line);
});

test('newTaskLine: id を due の後ろに付ける。本文に [id:: を含めたら 400', () => {
  assert.equal(newTaskLine('a', '2026-12-01', 'k7m2qx'), '- [ ] a [due:: 2026-12-01] [id:: k7m2qx]');
  assert.equal(newTaskLine('a', null, 'k7m2qx'), '- [ ] a [id:: k7m2qx]');
  assert.throws(() => newTaskLine('a [id:: k7m2qx]', null), InvalidInputError);
});

test('newTaskLine: epic は本文・タグの後ろ（due・id の手前）に付ける。空なら付けず、使えない名前は受け付けない', () => {
  assert.equal(
    newTaskLine('a #t', '2026-12-01', 'k7m2qx', ' DB  移行 '),
    '- [ ] a #t [epic:: DB 移行] [due:: 2026-12-01] [id:: k7m2qx]',
  );
  assert.equal(newTaskLine('a', null, undefined, 'X'), '- [ ] a [epic:: X]');
  assert.equal(newTaskLine('a', null, 'k7m2qx', ' '), '- [ ] a [id:: k7m2qx]');
  assert.throws(() => newTaskLine('a', null, undefined, 'x]y'), InvalidInputError);
  assert.throws(() => newTaskLine('a [epic:: X]', null, undefined, 'X'), InvalidInputError);
});

test('editTagsLine: 追加は本文の末尾（[due:: ]・[id:: ]・^blockid の前）に入れる', () => {
  assert.equal(editTagsLine('- [ ] a', ['t'], []), '- [ ] a #t');
  assert.equal(editTagsLine('- [ ] a   ', ['t'], []), '- [ ] a #t');
  assert.equal(
    editTagsLine('- [/] a [[x]] [due:: 2026-12-01] [id:: k7m2qx] ^blk01', ['t'], []),
    '- [/] a [[x]] #t [due:: 2026-12-01] [id:: k7m2qx] ^blk01',
  );
  assert.equal(editTagsLine('- [ ] a [id:: k7m2qx]', ['t'], []), '- [ ] a #t [id:: k7m2qx]');
  assert.equal(editTagsLine('- [ ] a ^blk01', ['t'], []), '- [ ] a #t ^blk01');
  // 既存のタグの後ろに続けて足す。複数は指定順
  assert.equal(editTagsLine('- [ ] a #x [due:: 2026-12-01]', ['y', 'z'], []), '- [ ] a #x #y #z [due:: 2026-12-01]');
  // 空の [id:: ] の置き場がある行: タグはその前、newId は置き場に入れる
  assert.equal(editTagsLine('- [ ] a [id:: ]', ['t'], [], 'b8n3wy'), '- [ ] a #t [id:: b8n3wy]');
  // 先頭の # は省いてよい
  assert.equal(editTagsLine('- [ ] a', ['#t'], []), '- [ ] a #t');
});

test('editTagsLine: 同じタグがすでにあれば足さない（期限の後ろにあっても）', () => {
  const line = '- [ ] a #t [due:: 2026-12-01]';
  assert.equal(editTagsLine(line, ['t'], []), line);
  assert.equal(editTagsLine('- [ ] a [due:: 2026-12-01] #t', ['t'], []), '- [ ] a [due:: 2026-12-01] #t');
  // 同じ入力に 2 回あっても 1 つだけ
  assert.equal(editTagsLine('- [ ] a', ['t', 't'], []), '- [ ] a #t');
  // 前方一致の別タグ（#tt）があっても #t は足す
  assert.equal(editTagsLine('- [ ] a #tt', ['t'], []), '- [ ] a #tt #t');
  // 変更が無ければ newId があっても ID は付けない
  assert.equal(editTagsLine(line, ['t'], [], 'b8n3wy'), line);
  // 大文字小文字だけが違うタグは同じものとして足さない（Obsidian と同じ）
  assert.equal(editTagsLine('- [ ] a #Work', ['work'], []), '- [ ] a #Work');
});

test('editTagsLine: 全角スペースで区切られたタグを外しても空白が 1 つになる', () => {
  assert.equal(editTagsLine('- [ ] a　#t　b', [], ['t']), '- [ ] a b');
});

test('editTagsLine: 削除はその #タグ だけを消し、前後の空白を 1 つにする', () => {
  assert.equal(editTagsLine('- [ ] a #t b', [], ['t']), '- [ ] a b');
  assert.equal(editTagsLine('- [ ] #t a', [], ['t']), '- [ ] a');
  assert.equal(editTagsLine('- [ ] a #t', [], ['t']), '- [ ] a');
  assert.equal(editTagsLine('- [ ] a  #t  b', [], ['t']), '- [ ] a b');
  assert.equal(
    editTagsLine('- [x] a #t [due:: 2026-12-01] [id:: k7m2qx] ^blk01', [], ['t']),
    '- [x] a [due:: 2026-12-01] [id:: k7m2qx] ^blk01',
  );
  // 前方一致の別タグには触らない。同じタグが 2 つあれば両方消す
  assert.equal(editTagsLine('- [ ] a #home #homework #home', [], ['home']), '- [ ] a #homework');
  // 無いタグを外しても変わらない
  assert.equal(editTagsLine('- [ ] a #x', [], ['t']), '- [ ] a #x');
  // 外して足す
  assert.equal(editTagsLine('- [ ] a #x [due:: 2026-12-01]', ['y'], ['x']), '- [ ] a #y [due:: 2026-12-01]');
});

test('editTagsLine: リンクの中の # には触らない', () => {
  assert.equal(editTagsLine('- [ ] a [[note#t]] #t', [], ['t']), '- [ ] a [[note#t]]');
  assert.equal(editTagsLine('- [ ] a [[x #t]]', [], ['t']), '- [ ] a [[x #t]]');
  // リンクの中にしか無いので、タグとしては無い → 足す
  assert.equal(editTagsLine('- [ ] a [[x #t]]', ['t'], []), '- [ ] a [[x #t]] #t');
});

test('editTagsLine / normalizeTag: 不正なタグ・本文が空になる削除・チェックボックス以外は InvalidInputError', () => {
  for (const bad of ['', '#', 'a b', 'a#b', 'a[b', 'a]b', '##a', 'a\nb', 'a\tb']) {
    assert.throws(() => normalizeTag(bad), InvalidInputError, bad);
    assert.throws(() => editTagsLine('- [ ] a', [bad], []), InvalidInputError, bad);
    assert.throws(() => editTagsLine('- [ ] a', [], [bad]), InvalidInputError, bad);
  }
  assert.equal(normalizeTag(' #日本語/sub-1 '), '日本語/sub-1');
  assert.throws(() => editTagsLine('- [ ] #t', [], ['t']), InvalidInputError);
  assert.throws(() => editTagsLine('- [ ] #t [due:: 2026-12-01]', [], ['t']), InvalidInputError);
  assert.throws(() => editTagsLine('ただの行', ['t'], []), InvalidInputError);
});

test('editTagsLine: タグを変えると照合キーが変わる。ID が無ければ newId を付け、あれば保つ', () => {
  const a = editTagsLine('- [ ] a ^blk01', ['t'], [], 'b8n3wy');
  assert.equal(a, '- [ ] a #t [id:: b8n3wy] ^blk01');
  assert.equal(normalizeKey(a), 'a #t');
  assert.deepEqual(parseTask(a).tags, ['t']);
  assert.equal(editTagsLine('- [ ] a [id:: k7m2qx]', ['t'], [], 'zzzzzz'), '- [ ] a #t [id:: k7m2qx]');
});

// ---- エピック（[epic:: 名前]） ----

test('parseTask / normalizeKey: [epic:: ] をエピックとして取り出し、本文の表示と照合キーからは除く', () => {
  const t = parseTask('- [ ] 移行手順書を書く #db [epic:: DB移行] [due:: 2026-12-10] [id:: a1b2c3] ^blk');
  assert.equal(t.epic, 'DB移行');
  assert.equal(t.body, '移行手順書を書く #db');
  assert.deepEqual(t.tags, ['db']);
  assert.equal(t.key, normalizeKey('- [ ] 移行手順書を書く #db [due:: 2026-12-10]'));
  assert.equal(parseTask('- [ ] a').epic, null);
  assert.equal(epicOf('- [ ] a [epic:: ] [epic::  B  ]'), 'B');
});

test('setEpicLine: 本文・タグの後ろ（期限・ID・blockid の手前）に足し、既存はその位置で置き換え、空なら外す', () => {
  assert.equal(setEpicLine('- [ ] a #t', 'X'), '- [ ] a #t [epic:: X]');
  assert.equal(
    setEpicLine('- [ ] a [due:: 2026-12-01] [id:: k] ^b', 'X'),
    '- [ ] a [epic:: X] [due:: 2026-12-01] [id:: k] ^b',
  );
  assert.equal(setEpicLine('- [x] a ^b', ' 新  規 '), '- [x] a [epic:: 新 規] ^b');
  assert.equal(setEpicLine('- [ ] a [epic:: X] [due:: 2026-12-01]', 'Y'), '- [ ] a [epic:: Y] [due:: 2026-12-01]');
  assert.equal(setEpicLine('- [ ] a [epic:: X] [epic:: Z]', 'Y'), '- [ ] a [epic:: Y]');
  assert.equal(setEpicLine('- [ ] a [epic:: X] [due:: 2026-12-01]', null), '- [ ] a [due:: 2026-12-01]');
  assert.equal(setEpicLine('- [ ] a [epic:: X]', '  '), '- [ ] a');
  // 変更が無ければ元の行のまま（ID も付けない）
  assert.equal(setEpicLine('- [ ] a [epic:: X]', 'X', 'n1'), '- [ ] a [epic:: X]');
  assert.equal(setEpicLine('- [ ] a', null, 'n1'), '- [ ] a');
  // 変更があり ID が無ければ newId を付ける
  assert.equal(setEpicLine('- [ ] a', 'X', 'n1'), '- [ ] a [epic:: X] [id:: n1]');
  assert.throws(() => setEpicLine('- [ ] a', 'a]b'), InvalidInputError);
  assert.throws(() => setEpicLine('本文', 'X'), InvalidInputError);
});

test('エピックがあっても、期限・タグ・本文の編集はエピックを保つ', () => {
  assert.equal(setDueLine('- [ ] a [epic:: X]', '2026-12-01'), '- [ ] a [epic:: X] [due:: 2026-12-01]');
  assert.equal(
    editTagsLine('- [ ] a [epic:: X] [due:: 2026-12-01]', ['t'], []),
    '- [ ] a #t [epic:: X] [due:: 2026-12-01]',
  );
  assert.equal(editTagsLine('- [ ] a #t [epic:: X]', [], ['t']), '- [ ] a [epic:: X]');
  assert.equal(
    editBodyLine('- [ ] a [epic:: X] [due:: 2026-12-01] [id:: k]', 'b'),
    '- [ ] b [epic:: X] [due:: 2026-12-01] [id:: k]',
  );
  assert.throws(() => editBodyLine('- [ ] a', 'b [epic:: X]'), InvalidInputError);
});
