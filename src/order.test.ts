import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  isIdentity,
  moveBlocksBefore,
  pickedAfterRemove,
  pickEntry,
  rangeIds,
  resolvePicked,
  stepBlocks,
  taskAfterRemove,
} from '../public/order.js';
import { reorderLines } from './vault.ts';

test('moveBlocksBefore: 1 件なら従来の「i 番目を j 番目の前へ」と同じ', () => {
  assert.deepEqual(moveBlocksBefore(4, [3], 1), [0, 3, 1, 2]);
  assert.deepEqual(moveBlocksBefore(4, [0], null), [1, 2, 3, 0]);
  assert.deepEqual(moveBlocksBefore(4, [0], 2), [1, 0, 2, 3]);
});

test('moveBlocksBefore: 離れた選択を元の相対順のまま 1 塊にして移す', () => {
  assert.deepEqual(moveBlocksBefore(6, [4, 1], 0), [1, 4, 0, 2, 3, 5]);
  assert.deepEqual(moveBlocksBefore(6, [1, 4], null), [0, 2, 3, 5, 1, 4]);
  assert.deepEqual(moveBlocksBefore(6, [0, 2, 5], 4), [1, 3, 0, 2, 5, 4]);
});

test('moveBlocksBefore: 選んだ行の前に落とすと、それより後ろの最初の選んでいない行の前に置く', () => {
  // 1 と 3 を選んで 3 の前 → 4 の前と同じ（離れていた塊が詰まる）
  assert.deepEqual(moveBlocksBefore(5, [1, 3], 3), [0, 2, 1, 3, 4]);
  // 連続した塊を自分の前・直後の前に落としても並びは変わらない
  assert.ok(isIdentity(moveBlocksBefore(5, [1, 2], 1)));
  assert.ok(isIdentity(moveBlocksBefore(5, [1, 2], 2)));
  assert.ok(isIdentity(moveBlocksBefore(5, [1, 2], 3)));
  // 離れた選択は、間の行の前に落とすと並びが変わる
  assert.equal(isIdentity(moveBlocksBefore(5, [1, 3], 2)), false);
});

test('stepBlocks: 各ブロックが選んでいない隣と入れ替わる', () => {
  assert.deepEqual(stepBlocks(5, [1, 3], 'up'), [1, 0, 3, 2, 4]);
  assert.deepEqual(stepBlocks(5, [1, 3], 'down'), [0, 2, 1, 4, 3]);
});

test('stepBlocks: 連続した選択は 1 塊のまま動く', () => {
  assert.deepEqual(stepBlocks(5, [2, 3], 'up'), [0, 2, 3, 1, 4]);
  assert.deepEqual(stepBlocks(5, [2, 3], 'down'), [0, 1, 4, 2, 3]);
});

test('stepBlocks: 端に達した塊は止まり、ほかの塊だけ動く。全体が動けなければ恒等', () => {
  assert.deepEqual(stepBlocks(5, [0, 3], 'up'), [0, 1, 3, 2, 4]);
  assert.deepEqual(stepBlocks(5, [0, 1, 3], 'up'), [0, 1, 3, 2, 4]);
  assert.deepEqual(stepBlocks(5, [1, 4], 'down'), [0, 2, 1, 3, 4]);
  assert.ok(isIdentity(stepBlocks(5, [0, 1], 'up')));
  assert.ok(isIdentity(stepBlocks(5, [3, 4], 'down')));
  assert.ok(isIdentity(stepBlocks(3, [0, 1, 2], 'down')));
});

test('rangeIds: アンカーから表示順で範囲を取る（逆向きも）。アンカーが無ければクリックした行だけ', () => {
  const ids = ['a', 'b', 'c', 'd'];
  assert.deepEqual(rangeIds(ids, 'b', 'd'), ['b', 'c', 'd']);
  assert.deepEqual(rangeIds(ids, 'd', 'b'), ['b', 'c', 'd']);
  assert.deepEqual(rangeIds(ids, null, 'c'), ['c']);
  assert.deepEqual(rangeIds(ids, 'x', 'c'), ['c']);
  assert.deepEqual(rangeIds(ids, 'a', 'x'), []);
});

test('reorderLines + moveBlocksBefore: サブ項目は付いて動き、間の地の文・小見出しは元の位置に残る', () => {
  const lines = [
    '## Todo',
    '- [ ] A',
    '    - a1',
    '- [ ] B',
    '### 小見出し',
    '- [ ] C',
    '    - c1',
    '地の文',
    '- [ ] D',
    '- [ ] E',
  ];
  // A と C を選んで E の前へ
  const order = moveBlocksBefore(5, [0, 2], 4);
  assert.deepEqual(order, [1, 3, 0, 2, 4]);
  assert.deepEqual(reorderLines(lines, order), [
    '## Todo',
    '- [ ] B',
    '- [ ] D',
    '### 小見出し',
    '- [ ] A',
    '    - a1',
    '地の文',
    '- [ ] C',
    '    - c1',
    '- [ ] E',
  ]);
});

// 同じ本文「S」が複数ある一覧。id は「キー + 同じキーの中の通し番号」
const K = (n: number) => `S\u0000${n}`;
const t = (id: string, line: number, raw: string) => ({ id, line, raw });

test('resolvePicked: 何も変わらなければ同じ配列を返す', () => {
  const tasks = [t('A\u00000', 3, '- [ ] A'), t(K(0), 4, '- [ ] S'), t(K(1), 5, '- [ ] S')];
  const picked = [pickEntry(tasks[0]), pickEntry(tasks[2])];
  assert.equal(resolvePicked(picked, tasks), picked);
});

test('pickedAfterRemove: 前の同じ本文の行を消しても、後ろの選択は同じタスクを指す', () => {
  const before = [t(K(0), 3, '- [ ] S'), t('B\u00000', 4, '- [ ] B'), t(K(1), 5, '- [ ] S'), t(K(2), 6, '- [ ] S')];
  const picked = [pickEntry(before[1]), pickEntry(before[3])];
  // 3 行目（S の 1 つ目）を消す。後ろの S は番号が 1 つずつ繰り上がる
  const after = [t('B\u00000', 3, '- [ ] B'), t(K(0), 4, '- [ ] S'), t(K(1), 5, '- [ ] S')];
  const got = pickedAfterRemove(picked, 3, before, after);
  assert.deepEqual(got, [pickEntry(after[0]), pickEntry(after[2])]);
  // 付け替えた後はポーリングの引き直しでも変わらない
  assert.equal(resolvePicked(got, after), got);
});

test('pickedAfterRemove: 消したタスクは外し、後ろのタスクはサブ項目の行数ぶん詰まった先へ付け替える', () => {
  const before = [t('C', 1, 'c'), t('A', 3, 'a'), t('B', 6, 'b')];
  const picked = [t('A', 3, 'a'), t('B', 6, 'b'), t('C', 1, 'c')];
  const after = [t('C', 1, 'c'), t('B2', 3, 'b')];
  assert.deepEqual(pickedAfterRemove(picked, 3, before, after), [t('B2', 3, 'b'), t('C', 1, 'c')]);
});

test('pickedAfterRemove: サブ項目の間に空行があるブロックを消しても、後ろの同じ本文の選択は同じタスクを指す', () => {
  // 3 行目の S は「サブ項目 2 行 + 間の空行 1 行」で 4 行（3〜6 行目）。空行を除くサブ項目の数（2）で詰めると 1 行ずれる
  const before = [t(K(0), 3, '- [ ] S'), t(K(1), 7, '- [ ] S'), t('B\u00000', 8, '- [ ] B'), t(K(2), 9, '- [ ] S')];
  const picked = [pickEntry(before[1]), pickEntry(before[3])];
  const after = [t(K(0), 3, '- [ ] S'), t('B\u00000', 4, '- [ ] B'), t(K(1), 5, '- [ ] S')];
  const got = pickedAfterRemove(picked, 3, before, after);
  assert.deepEqual(got, [pickEntry(after[0]), pickEntry(after[2])]);
  // 行番号で詰める方法（3 + 2 + 1 = 3 行）だと、7 → 4 行目の B を指してしまう（全文が違うので外れる）
  assert.equal(
    after.find((x) => x.line === 7 - 3),
    after[1],
  );
  assert.equal(taskAfterRemove(pickEntry(before[2]), 3, before, after), after[1]);
});

test('pickedAfterRemove: 一覧の件数が 1 件減っていなければ（外部の書き換えと重なった）、resolvePicked と同じ確かなものだけ残す', () => {
  const before = [t('A', 3, '- [ ] A'), t(K(0), 4, '- [ ] S'), t(K(1), 5, '- [ ] S'), t('C', 6, '- [ ] C')];
  const picked = [pickEntry(before[2]), pickEntry(before[3])];
  // A を消したが、同時に外部で X が 2 行足され、後ろが 1 行ずれた
  const after = [
    t('X', 3, '- [ ] X'),
    t('Y', 4, '- [ ] Y'),
    t(K(0), 5, '- [ ] S'),
    t(K(1), 6, '- [ ] S'),
    t('C', 7, '- [ ] C'),
  ];
  // C は全文が一意なので付け替える。S は同じ全文が 2 つあり、同じ id の行も行番号がずれたので外す
  assert.deepEqual(pickedAfterRemove(picked, 3, before, after), [pickEntry(after[4])]);
});

test('resolvePicked: 外部の書き換えで行がずれたとき、全文が一意なら付け替え、同じ全文が複数あれば外す', () => {
  const before = [t('A\u00000', 3, '- [ ] A'), t(K(0), 4, '- [ ] S'), t(K(1), 5, '- [ ] S')];
  const picked = [pickEntry(before[0]), pickEntry(before[2])];
  // 先頭に行が 1 つ増えて全体が 1 行ずれた。5 行目には別の S（元の 4 行目）が来ている
  const after = [
    t('X\u00000', 3, '- [ ] X'),
    t('A\u00000', 4, '- [ ] A'),
    t(K(0), 5, '- [ ] S'),
    t(K(1), 6, '- [ ] S'),
  ];
  // A は一意なので付け替える。S は 2 つあってどれか決められないので外す（別の S を指さない）
  assert.deepEqual(resolvePicked(picked, after), [pickEntry(after[1])]);
});

test('resolvePicked: 外部で前の同じ本文の行が消えたら、id の番号がずれた後ろの S は外す（別の S を指さない）', () => {
  const before = [t(K(0), 3, '- [ ] S'), t(K(1), 4, '- [ ] S'), t(K(2), 5, '- [ ] S'), t('B\u00000', 6, '- [ ] B')];
  const picked = [pickEntry(before[2]), pickEntry(before[3])];
  const after = [t(K(0), 3, '- [ ] S'), t(K(1), 4, '- [ ] S'), t('B\u00000', 5, '- [ ] B')];
  assert.deepEqual(resolvePicked(picked, after), [pickEntry(after[2])]);
});

test('resolvePicked: 消えたタスクは外し、完了の切り替え（id と行は同じ）では全文を新しくする', () => {
  const picked = [t('A\u00000', 3, '- [ ] A'), t('B\u00000', 4, '- [ ] B')];
  const after = [t('A\u00000', 3, '- [x] A')];
  assert.deepEqual(resolvePicked(picked, after), [t('A\u00000', 3, '- [x] A')]);
});
