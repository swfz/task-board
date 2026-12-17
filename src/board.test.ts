import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Board } from './board.ts';
import { ContextStore, newLogEntry } from './context.ts';
import { Vault } from './vault.ts';
import { mkdir } from 'node:fs/promises';
import { listDir, makeFixture, makeIdFixture, readText, removeDir, tempDir, writeText } from './testutil.ts';

const setup = async () => {
  const f = await makeFixture();
  const store = new ContextStore(f.contexts);
  const board = new Board(new Vault(f.vault, f.backup), store, 'obsidian-vault', () => '2026-11-30');
  return { ...f, store, board };
};

test('Board: 最新デイリーの Todo を出し、照合と未紐付けを判定する', async () => {
  const { dir, board, store } = await setup();
  try {
    const s = await board.refresh();
    assert.deepEqual(s.note?.date, '2026-11-28');
    assert.deepEqual(s.note?.obsidianUrl, 'obsidian://open?vault=obsidian-vault&file=daily_note/2026-11-28');
    assert.deepEqual(s.tasks.length, 8);
    assert.deepEqual(s.unresolvedLinks, 1);
    const first = s.tasks[0];
    assert.deepEqual(first.group, 'overdue');
    assert.deepEqual(first.contextId, 'aaaaaaaaaaa1');
    assert.deepEqual(first.links[0].path, 'work/tasks/資料作成.md');
    // 本文を変えたものは orphan、過去に完了していたものは done
    assert.deepEqual(
      s.orphans.map((o) => o.id),
      ['aaaaaaaaaaa2'],
    );
    assert.deepEqual(s.orphans[0].candidates[0].body, '買い物リストを作る #home');
    assert.deepEqual((await store.get('aaaaaaaaaaa2'))?.status, 'orphan');
    assert.deepEqual((await store.get('aaaaaaaaaaa3'))?.status, 'done');
  } finally {
    await removeDir(dir);
  }
});

test('Board: 内容が変わらなければ version も参照も変えない', async () => {
  const { dir, board, vault } = await setup();
  try {
    const a = await board.refresh();
    const b = await board.refresh();
    assert.deepEqual(b, a);
    assert.deepEqual(b === a, true);
    const path = `${vault}/daily_note/2026-11-28.md`;
    const text = await readText(path);
    await writeText(path, text.replace('本を読む', '本を2冊読む'));
    const c = await board.refresh();
    assert.deepEqual(c.version, a.version + 1);
  } finally {
    await removeDir(dir);
  }
});

test('Board: 期限を変えただけでは紐付けが切れない', async () => {
  const { dir, board, vault } = await setup();
  try {
    const path = `${vault}/daily_note/2026-11-28.md`;
    const text = await readText(path);
    await writeText(path, text.replace('[due:: 2026-11-26] ^e41560', '[due:: 2026-12-10] ^e41560'));
    const s = await board.refresh();
    assert.deepEqual(s.tasks[0].contextId, 'aaaaaaaaaaa1');
    assert.deepEqual(s.tasks[0].group, 'later');
  } finally {
    await removeDir(dir);
  }
});

test('Board: タスクを動かしても本文は変わらないので、コンテキストの紐付けは保たれる', async () => {
  const { dir, board } = await setup();
  try {
    const s = await board.refresh();
    const [a, b] = s.tasks;
    assert.deepEqual(a.contextId, 'aaaaaaaaaaa1');
    await board.vault.moveTask(
      s.note!.date,
      'down',
      { line: a.line, original: a.raw, children: a.children },
      { line: b.line, original: b.raw, children: b.children },
    );
    const next = await board.refresh();
    assert.deepEqual(next.tasks.map((t) => t.key).slice(0, 2), [b.key, a.key]);
    assert.deepEqual(next.tasks[1].contextId, 'aaaaaaaaaaa1');
    assert.deepEqual(next.tasks[1].children, a.children);
    assert.deepEqual(
      next.orphans.map((o) => o.id),
      ['aaaaaaaaaaa2'],
    );
  } finally {
    await removeDir(dir);
  }
});

test('Board: reorder で並べ替えても、コンテキストの紐付けは保たれる', async () => {
  const { dir, board } = await setup();
  try {
    const s = await board.refresh();
    const blocks = s.tasks.map((t) => ({ line: t.line, original: t.raw, children: t.children }));
    assert.deepEqual(s.tasks[0].contextId, 'aaaaaaaaaaa1');
    // 先頭（コンテキストあり・サブ項目あり）を末尾へ
    const order = [...s.tasks.keys()].slice(1).concat(0);
    await board.vault.reorderTasks(s.note!.date, blocks, order);
    const next = await board.refresh();
    assert.deepEqual(
      next.tasks.map((t) => t.key),
      order.map((i) => s.tasks[i].key),
    );
    const last = next.tasks[next.tasks.length - 1];
    assert.deepEqual(last.contextId, 'aaaaaaaaaaa1');
    assert.deepEqual(last.children, s.tasks[0].children);
    assert.deepEqual(next.tasks.filter((t) => t.contextId).length, s.tasks.filter((t) => t.contextId).length);
    assert.deepEqual(
      next.orphans.map((o) => o.id),
      ['aaaaaaaaaaa2'],
    );
  } finally {
    await removeDir(dir);
  }
});

test('Board: 作業ログは状態の contexts に載り、追加すると version が進む', async () => {
  const { dir, board, store } = await setup();
  try {
    const s = await board.refresh();
    assert.deepEqual(s.contexts.aaaaaaaaaaa1.log, []);
    await store.addLog('aaaaaaaaaaa1', newLogEntry('2026-11-29', 'ログ'));
    const next = await board.refresh();
    assert.deepEqual(next.version, s.version + 1);
    assert.deepEqual(
      next.contexts.aaaaaaaaaaa1.log.map((e) => e.text),
      ['ログ'],
    );
  } finally {
    await removeDir(dir);
  }
});

// ---- 行の ID（fixtures/id/） ----

const setupId = async () => {
  const f = await makeIdFixture();
  const store = new ContextStore(f.contexts);
  const board = new Board(new Vault(f.vault, f.backup), store, 'obsidian-vault', () => '2026-11-30');
  return { ...f, store, board };
};

test('Board: ID で紐付け、本文が変わったコンテキストの task を今のキーに更新する。本文一致では ID を記録する', async () => {
  const { dir, board, store } = await setupId();
  try {
    const s = await board.refresh();
    assert.equal(s.note?.date, '2026-11-29');
    const byKey = Object.fromEntries(s.tasks.map((t) => [t.key, t]));
    // bbbbbbbbbbb1 は「請求書の確認をする」で記録されていたが、ID（k7m2qx）で今の行に付く
    assert.equal(byKey.請求書の内容を確認する.taskId, 'k7m2qx');
    assert.equal(byKey.請求書の内容を確認する.contextId, 'bbbbbbbbbbb1');
    assert.equal((await store.get('bbbbbbbbbbb1'))?.task, '請求書の内容を確認する');
    // 照合による更新なので updated は進めない
    assert.equal((await store.get('bbbbbbbbbbb1'))?.updated, '2026-11-27T01:00:00.000Z');
    // bbbbbbbbbbb4 は本文の一致で付き、行の ID を記録する
    assert.equal(byKey.備品を発注する.contextId, 'bbbbbbbbbbb4');
    assert.equal((await store.get('bbbbbbbbbbb4'))?.taskId, 'b8n3wy');
    // ID の無いタスクは本文の一致のまま
    assert.equal(byKey['IDの無いタスク #home'].contextId, 'bbbbbbbbbbb2');
    assert.equal((await store.get('bbbbbbbbbbb2'))?.taskId, undefined);
    assert.equal(s.contexts.bbbbbbbbbbb4.taskId, 'b8n3wy');
    // 本文の表示には [id:: ] を出さない
    assert.equal(
      s.tasks.some((t) => t.body.includes('[id::')),
      false,
    );
    assert.equal(s.missingIds, 3);
    assert.deepEqual(s.orphans, []);
  } finally {
    await removeDir(dir);
  }
});

test('Board: 同じ ID が 2 行あれば先頭の行だけに付け、警告用に duplicateIds と duplicateId を出す（エラーにしない）', async () => {
  const { dir, board } = await setupId();
  try {
    const s = await board.refresh();
    assert.deepEqual(s.duplicateIds, ['dupq23']);
    const dup = s.tasks.filter((t) => t.taskId === 'dupq23');
    assert.deepEqual(
      dup.map((t) => [t.key, t.duplicateId, t.contextId]),
      [
        ['重複したタスク', true, 'bbbbbbbbbbb3'],
        ['重複したタスク（手でコピー）', true, null],
      ],
    );
    assert.equal(s.tasks.filter((t) => t.duplicateId).length, 2);
  } finally {
    await removeDir(dir);
  }
});

test('Board: 照合による書き換えは 1 回だけ。続けて再構築しても書き込まず version も変えない', async () => {
  const { dir, board, contexts } = await setupId();
  try {
    const a = await board.refresh();
    const sig = await board.store.signature();
    const b = await board.refresh();
    assert.equal(b, a);
    assert.equal(await board.store.signature(), sig);
    assert.equal((await listDir(contexts)).length, 4);
  } finally {
    await removeDir(dir);
  }
});

test('Board: Obsidian 側で ID 付きの行の本文を書き換えても、コンテキストは付いたまま', async () => {
  const { dir, board, store, vault } = await setupId();
  try {
    await board.refresh();
    const path = `${vault}/daily_note/2026-11-29.md`;
    await writeText(
      path,
      (await readText(path)).replace(
        '- [/] 請求書の内容を確認する [id:: k7m2qx]',
        '- [x] 請求書を確認して返信する [id:: k7m2qx]',
      ),
    );
    const s = await board.refresh();
    const t = s.tasks.find((x) => x.taskId === 'k7m2qx')!;
    assert.equal(t.key, '請求書を確認して返信する');
    assert.equal(t.contextId, 'bbbbbbbbbbb1');
    const c = await store.get('bbbbbbbbbbb1');
    assert.deepEqual([c?.task, c?.status], ['請求書を確認して返信する', 'done']);
    assert.deepEqual(s.orphans, []);
  } finally {
    await removeDir(dir);
  }
});

test('Board: 完了の推移は、期間の前の 14 日にノートが少なければさらに前のノートから前からあるタスクと未完了を引き継ぐ', async () => {
  const dir = await tempDir();
  try {
    const vault = `${dir}/vault`;
    await mkdir(`${vault}/daily_note`, { recursive: true });
    const note = (lines: string[]) => `# note\n\n## Todo\n${lines.join('\n')}\n`;
    // 期間（7 日: 12-05〜12-11）の 21 日前に最後のノートがあり、その後は長い休み（14 日の遡りには入らない）
    await writeText(
      `${vault}/daily_note/2026-11-14.md`,
      note(['- [ ] 前からある', '- [ ] 前からある 2 [id:: k7m2qx]', '- [x] 済み']),
    );
    await writeText(
      `${vault}/daily_note/2026-12-07.md`,
      note(['- [ ] 前からある', '- [ ] 前からある 2 [id:: k7m2qx]', '- [ ] 新しい']),
    );
    const board = new Board(
      new Vault(vault, `${dir}/backup`),
      new ContextStore(`${dir}/contexts`),
      'v',
      () => '2026-12-11',
    );
    const s = await board.doneHistory(7);
    assert.deepEqual(
      s.days.map((d) => [d.date, d.added, d.open]),
      [
        ['2026-12-05', 0, 2],
        ['2026-12-06', 0, 2],
        ['2026-12-07', 1, 3],
        ['2026-12-08', 0, 3],
        ['2026-12-09', 0, 3],
        ['2026-12-10', 0, 3],
        ['2026-12-11', 0, 3],
      ],
    );
  } finally {
    await removeDir(dir);
  }
});
