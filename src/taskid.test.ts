import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ContextStore } from './context.ts';
import { extractTaskIds, generateTaskId, TASK_ID_CHARS, TASK_ID_LEN, takenTaskIds, taskIdGenerator } from './taskid.ts';
import { Vault } from './vault.ts';
import { makeIdFixture, removeDir, writeText } from './testutil.ts';

test('TASK_ID_CHARS: 見間違えやすい 0 o 1 l i を含まない 31 文字', () => {
  assert.equal(TASK_ID_CHARS.length, 31);
  assert.equal(new Set(TASK_ID_CHARS).size, 31);
  for (const c of '0o1li') assert.equal(TASK_ID_CHARS.includes(c), false, c);
});

test('generateTaskId: 6 文字で、使う文字だけから作る', () => {
  const taken = new Set<string>();
  for (let i = 0; i < 500; i++) {
    const id = generateTaskId(taken);
    assert.equal(id.length, TASK_ID_LEN);
    assert.match(id, /^[abcdefghjkmnpqrstuvwxyz23456789]{6}$/);
  }
  // 作った ID は taken に足していくので、同じ処理の中で重複しない
  assert.equal(taken.size, 500);
});

test('generateTaskId: 使用済みの ID を避ける', () => {
  // 1 回目は 'aaaaaa'（使用済み）、2 回目は 'bbbbbb' になる乱数
  let n = 0;
  const pick = () => (n++ < TASK_ID_LEN ? 0 : 1);
  const taken = new Set(['aaaaaa']);
  assert.equal(generateTaskId(taken, pick), 'bbbbbb');
  assert.equal(taken.has('bbbbbb'), true);
  // 何度引いても使用済みなら諦める
  assert.throws(() => generateTaskId(new Set(['aaaaaa']), () => 0));
});

test('extractTaskIds: テキスト中の [id:: ] を全部拾う（空は除く）', () => {
  assert.deepEqual(extractTaskIds('- [ ] a [id:: k7m2qx]\n- b [id::b8n3wy ] [id:: ]\n地の文 [id:: zz]'), [
    'k7m2qx',
    'b8n3wy',
    'zz',
  ]);
});

test('takenTaskIds: 全デイリーノートとコンテキストの taskId を集め、採番で避ける', async () => {
  const f = await makeIdFixture();
  try {
    const vault = new Vault(f.vault, f.backup);
    const store = new ContextStore(f.contexts);
    // Todo の外（Log など）に書かれた ID と、コンテキストだけにある ID も使用済みにする
    await writeText(`${f.vault}/daily_note/2026-11-25.md`, '# x\n\n## Log\n- メモ [id:: logq23]\n');
    const c = await store.create('ノートには無いタスク', '', [], 'ctxq23');
    const taken = await takenTaskIds({ vault, store });
    assert.deepEqual([...taken].sort(), ['b8n3wy', 'ctxq23', 'dupq23', 'k7m2qx', 'logq23']);
    assert.equal(c.taskId, 'ctxq23');
    const gen = await taskIdGenerator({ vault, store });
    const ids = Array.from({ length: 50 }, gen);
    assert.equal(new Set(ids).size, 50);
    assert.equal(
      ids.some((id) => taken.has(id)),
      false,
    );
  } finally {
    await removeDir(f.dir);
  }
});
