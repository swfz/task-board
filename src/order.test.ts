import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isIdentity, moveBlocksBefore, rangeIds, stepBlocks } from '../public/order.js';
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
