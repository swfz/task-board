import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mapLimit } from './pool.ts';

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('mapLimit: 結果を入力の順で返し、同時に動く数が limit を超えない', async () => {
  let active = 0;
  let peak = 0;
  const items = Array.from({ length: 50 }, (_, i) => i);
  const out = await mapLimit(items, 4, async (n) => {
    active++;
    peak = Math.max(peak, active);
    // 後の要素ほど早く終わるようにして、終わった順ではなく入力の順で返ることを確かめる
    await tick((50 - n) % 7);
    active--;
    return n * 2;
  });
  assert.deepEqual(
    out,
    items.map((n) => n * 2),
  );
  assert.equal(peak, 4);
});

test('mapLimit: 空の配列・limit より少ない件数', async () => {
  assert.deepEqual(await mapLimit([], 8, async () => 1), []);
  assert.deepEqual(await mapLimit(['a', 'b'], 8, async (s, i) => `${s}${i}`), ['a0', 'b1']);
});

test('mapLimit: 失敗したら新しい要素を投入せず、実行中のものを待って最初のエラーで reject する', async () => {
  const started: number[] = [];
  let active = 0;
  await assert.rejects(
    mapLimit(
      Array.from({ length: 20 }, (_, i) => i),
      3,
      async (n) => {
        started.push(n);
        active++;
        await tick(n === 1 ? 1 : 5);
        active--;
        if (n === 1) throw new Error('boom');
        return n;
      },
    ),
    /boom/,
  );
  assert.equal(active, 0);
  assert.ok(started.length < 20);
});

test('mapLimit: limit が 1 未満・整数以外なら RangeError', async () => {
  await assert.rejects(
    mapLimit([1], 0, async (n) => n),
    RangeError,
  );
  await assert.rejects(
    mapLimit([1], 1.5, async (n) => n),
    RangeError,
  );
});
