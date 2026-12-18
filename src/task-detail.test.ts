// タスク 1 件の内容（GET /api/task の本体）。フィクスチャの複製だけに書き込む。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Board } from './board.ts';
import { ContextStore } from './context.ts';
import { EpicContextStore } from './epic-context.ts';
import { HistoryService } from './history.ts';
import { taskDetail, taskIdParam } from './task-detail.ts';
import { InvalidInputError } from './todo.ts';
import { ConflictError, NotFoundError, Vault } from './vault.ts';
import { makeIdFixture, readText, removeDir, writeText } from './testutil.ts';

const setup = async () => {
  const f = await makeIdFixture();
  const store = new ContextStore(f.contexts);
  const epicStore = new EpicContextStore(f.contexts);
  const vault = new Vault(f.vault, f.backup);
  const board = new Board(vault, store, 'obsidian-vault', () => '2026-11-30', epicStore);
  const history = new HistoryService(vault);
  const detail = async (id: string) =>
    taskDetail({ state: await board.refresh(), history, vault, store, epicStore }, id);
  return { ...f, vaultDir: f.vault, store, epicStore, board, detail };
};

test('taskIdParam: 6 文字の ID だけを受け付ける', () => {
  assert.equal(taskIdParam(' k7m2qx '), 'k7m2qx');
  for (const bad of [null, '', 'k7m2q', 'k7m2qxx', 'K7M2QX', 'k7m2q0', '../abc', 'k7m2q1']) {
    assert.throws(() => taskIdParam(bad), InvalidInputError);
  }
});

test('taskDetail: 表示中のノートのタスクを、コンテキスト・エピック・参照リンク付きで返す', async () => {
  const { dir, vaultDir, store, epicStore, detail } = await setup();
  try {
    const path = `${vaultDir}/daily_note/2026-11-29.md`;
    const note = await readText(path);
    await writeText(
      path,
      note
        .replace(
          '- [/] 請求書の内容を確認する [id:: k7m2qx]',
          '- [/] 請求書の内容を確認する [[請求書]] #経理 [epic:: 月次] [due:: 2026-12-02] [id:: k7m2qx]',
        )
        .replace('    - 金額だけ見る', '    - 金額だけ見る [サブの名前](https://example.com/sub)'),
    );
    await store.update('bbbbbbbbbbb1', {
      body: '- [見積](https://example.com/quote)\n',
      log: [{ id: 'abcdefgh', date: '2026-11-29', text: '確認した https://example.com/log', created: 'x' }],
    });
    const e = await epicStore.ensure('月次');
    await epicStore.update(e.id, { body: '月次の締め' });

    const d = await detail('k7m2qx');
    assert.equal(d.found, 'current');
    assert.equal(d.date, '2026-11-29');
    assert.equal(d.noteDate, '2026-11-29');
    assert.equal(d.task.status, '/');
    assert.equal(d.task.due, '2026-12-02');
    assert.equal(d.task.epic, '月次');
    assert.deepEqual(d.task.tags, ['経理']);
    assert.deepEqual(d.task.children, ['金額だけ見る [サブの名前](https://example.com/sub)']);
    assert.deepEqual(
      d.task.links.map((l) => l.target),
      ['請求書'],
    );
    assert.equal(d.context?.id, 'bbbbbbbbbbb1');
    assert.equal(d.context?.log.length, 1);
    assert.deepEqual(d.context?.sessions, []);
    assert.deepEqual(d.epicContext && { name: d.epicContext.name, body: d.epicContext.body }, {
      name: '月次',
      body: '月次の締め',
    });
    assert.deepEqual(
      d.refLinks.map((l) => [l.url, l.name, l.sources.join('・')]),
      [
        ['https://example.com/sub', 'サブの名前', 'サブ項目'],
        ['https://example.com/quote', '見積', 'コンテキスト'],
        ['https://example.com/log', '', '作業ログ'],
      ],
    );
    // サブ項目と同じ URL の表示名をコンテキストで直したときは、画面と同じくコンテキストの名前を出す
    await store.update('bbbbbbbbbbb1', { body: '- [直した名前](https://example.com/sub)\n' });
    const renamed = (await detail('k7m2qx')).refLinks.find((l) => l.url === 'https://example.com/sub');
    assert.deepEqual(renamed && [renamed.name, renamed.sources.join('・')], ['直した名前', 'サブ項目・コンテキスト']);
  } finally {
    await removeDir(dir);
  }
});

test('taskDetail: 表示中のノートに無い ID は過去のノートを遡り、found: past と最後に見つかった日付で返す', async () => {
  const { dir, vaultDir, detail } = await setup();
  try {
    for (const [date, status] of [
      ['2026-11-27', ' '],
      ['2026-11-28', 'x'],
    ] as const) {
      const path = `${vaultDir}/daily_note/${date}.md`;
      await writeText(
        path,
        (await readText(path)).replace(
          '## Todo\n',
          `## Todo\n- [${status}] 終わったタスク [id:: pzst22]\n    - メモ\n`,
        ),
      );
    }
    const d = await detail('pzst22');
    assert.equal(d.found, 'past');
    assert.equal(d.date, '2026-11-28');
    assert.equal(d.noteDate, '2026-11-29');
    assert.equal(d.task.checked, true);
    assert.deepEqual(d.task.children, ['メモ']);
    assert.equal(d.context, null);
    await assert.rejects(detail('zzzzzz'), NotFoundError);
    // 表示中のノートで同じ ID が複数の行にあれば 409
    await assert.rejects(detail('dupq23'), ConflictError);
  } finally {
    await removeDir(dir);
  }
});
