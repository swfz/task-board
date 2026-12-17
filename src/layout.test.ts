import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clampListWidth, DETAIL_MIN, GUTTER, LIST_MIN, listBounds, MAIN_PAD } from '../public/layout.js';

test('定数: 一覧・詳細の最小幅と、仕切りの列・.main の padding', () => {
  assert.equal(LIST_MIN, 360);
  assert.equal(DETAIL_MIN, 360);
  assert.equal(GUTTER, 16);
  assert.equal(MAIN_PAD, 16);
});

test('listBounds: 十分広い幅では max は詳細の最小幅を残した幅、既定は 1 : 1.1 の比', () => {
  // inner = 1248 - 16 * 2 - 16 = 1200
  assert.deepEqual(listBounds(1248), { min: 360, max: 1200 - 360, def: 1200 / 2.1 });
});

test('listBounds: 狭い幅でも max と既定は min を下回らない', () => {
  assert.deepEqual(listBounds(600), { min: 360, max: 360, def: 360 });
  assert.deepEqual(listBounds(0), { min: 360, max: 360, def: 360 });
});

test('clampListWidth: 範囲内はそのまま（四捨五入）、範囲外は最小・最大に丸める', () => {
  const b = listBounds(1248);
  assert.equal(clampListWidth(500, b), 500);
  assert.equal(clampListWidth(500.6, b), 501);
  assert.equal(clampListWidth(100, b), 360);
  assert.equal(clampListWidth(5000, b), 840);
});

test('clampListWidth: 既定値は範囲内なので丸めるだけ', () => {
  const b = listBounds(1248);
  assert.equal(clampListWidth(b.def, b), Math.round(1200 / 2.1));
});

test('clampListWidth: 狭い幅（max = min）では常に min', () => {
  const b = listBounds(600);
  assert.equal(clampListWidth(100, b), 360);
  assert.equal(clampListWidth(1000, b), 360);
});
