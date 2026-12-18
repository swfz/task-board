// CRLF・混在のデイリーノートの読み書き（eol.ts の規則）。フィクスチャ（fixtures/crlf/）の複製だけに書き込む。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readdir } from 'node:fs/promises';
import { assignIds, assignIdsWithBackfill } from './assign-ids.ts';
import { ContextStore } from './context.ts';
import { HistoryService } from './history.ts';
import {
  editTagsLine,
  normalizeKey,
  parseTask,
  setDueLine,
  taskIdOf,
  todoBlocks,
  todoRange,
  toggleLine,
} from './todo.ts';
import type { BlockRef } from './vault.ts';
import { Vault } from './vault.ts';
import { eolCounts, makeCrlfFixture, readText, removeDir, writeText } from './testutil.ts';

const LATEST = '2026-11-23';

const setup = async () => {
  const f = await makeCrlfFixture();
  const notes = `${f.vault}/daily_note`;
  return {
    ...f,
    v: new Vault(f.vault, f.backup),
    store: new ContextStore(f.contexts),
    notes,
    p: (d: string) => `${notes}/${d}.md`,
  };
};

const refs = async (v: Vault, date: string): Promise<BlockRef[]> =>
  todoBlocks((await v.readNote(date)).lines).map((b) => ({ line: b.line, original: b.raw, children: b.children }));

const assertPureCrlf = (text: string): void => {
  const c = eolCounts(text);
  assert.ok(c.crlf > 0);
  assert.equal(c.lf, 0, 'CR を伴わない LF がある');
  assert.equal(c.doubleCr, false, '\\r が二重になっている');
};

test('読む: CRLF のノートでも Todo の範囲・ブロック・キー・ID を LF と同じに読み、行に \\r を残さない', async () => {
  const { dir, v, notes, p } = await setup();
  try {
    const crlf = await readText(p(LATEST));
    assertPureCrlf(crlf);
    await writeText(
      `${notes}/2026-11-24.md`,
      crlf.replaceAll('\r\n', '\n').replace('- [ ] 資料Dを読む', '- [ ] 資料Dを読む [id:: k7m2qx]'),
    );
    await writeText(p(LATEST), crlf.replace('- [ ] 資料Dを読む', '- [ ] 資料Dを読む [id:: k7m2qx]'));
    const a = await v.readNote(LATEST);
    const b = await v.readNote('2026-11-24');
    assert.deepEqual(a.lines, b.lines);
    assert.equal(
      a.lines.some((l) => l.includes('\r')),
      false,
    );
    assert.deepEqual(todoRange(a.lines), [5, 12]);
    const blocks = todoBlocks(a.lines);
    assert.deepEqual(blocks, todoBlocks(b.lines));
    assert.deepEqual(
      blocks.map((x) => x.raw),
      [
        '- [ ] 請求書Cを送る [due:: 2026-11-28]',
        '- [ ] 資料Dを読む [id:: k7m2qx]',
        '- [x] 会議室を予約する',
        '- [ ] 備品Eを発注する ^blk1',
      ],
    );
    assert.deepEqual(blocks[0].children, ['    - 宛先を確認する']);
    assert.equal(normalizeKey(blocks[3].raw), '備品Eを発注する');
    assert.equal(parseTask(blocks[3].raw).blockId, 'blk1');
    assert.equal(taskIdOf(blocks[1].raw), 'k7m2qx');
    // 最新のデイリーが CRLF でも、Todo のある最新のノートとして選ばれる
    assert.equal(await v.findLatest('2026-11-23'), LATEST);
    // 表示用のノートの本文（リンク先のプレビュー）は LF で返す
    assert.equal((await v.readVaultNote(`daily_note/${LATEST}.md`)).includes('\r'), false);
  } finally {
    await removeDir(dir);
  }
});

/**
 * 同じ内容の LF と CRLF のノートに同じ操作をして、CRLF 側の結果が「LF 側の結果の改行を CRLF にしたもの」と一致するか。
 * LF 側は既存の挙動（LF のまま）であることも確かめる
 */
const sameAsLf = async (
  op: (v: Vault, date: string) => Promise<void>,
  base?: (crlf: string) => string,
): Promise<string> => {
  const { dir, v, notes, p } = await setup();
  try {
    const crlf = base ? base(await readText(p(LATEST))) : await readText(p(LATEST));
    await writeText(p(LATEST), crlf);
    await writeText(`${notes}/2026-11-24.md`, crlf.replaceAll('\r\n', '\n'));
    await op(v, LATEST);
    await op(v, '2026-11-24');
    const outCrlf = await readText(p(LATEST));
    const outLf = await readText(`${notes}/2026-11-24.md`);
    assert.notEqual(outCrlf, crlf, '書き換わっていない');
    assert.equal(outLf.includes('\r'), false);
    assert.equal(outCrlf, outLf.replaceAll('\n', '\r\n'));
    assert.equal(eolCounts(outCrlf).doubleCr, false);
    return outLf;
  } finally {
    await removeDir(dir);
  }
};

test('書く: 行の書き換え（完了の切り替え）で CRLF を保つ', async () => {
  const out = await sameAsLf(async (v, d) => {
    const line = (await v.readNote(d)).lines[6];
    await v.replaceLine(d, 6, line, toggleLine(line, true));
  });
  assert.ok(out.includes('- [x] 請求書Cを送る'));
});

test('書く: タグの追加・削除と期限の変更・削除で CRLF を保つ', async () => {
  const added = await sameAsLf(async (v, d) => {
    const line = (await v.readNote(d)).lines[10];
    await v.replaceLine(d, 10, line, editTagsLine(line, ['dummy'], [], 'aaaaa9'));
  });
  assert.ok(added.includes('- [ ] 備品Eを発注する #dummy [id:: aaaaa9] ^blk1\n'));
  const removed = await sameAsLf(
    async (v, d) => {
      const line = (await v.readNote(d)).lines[8];
      await v.replaceLine(d, 8, line, editTagsLine(line, [], ['dummy']));
    },
    (crlf) => crlf.replace('- [ ] 資料Dを読む', '- [ ] 資料Dを読む #dummy'),
  );
  assert.ok(removed.includes('- [ ] 資料Dを読む\n'));
  const due = await sameAsLf(async (v, d) => {
    const line = (await v.readNote(d)).lines[6];
    await v.replaceLine(d, 6, line, setDueLine(line, '2026-12-24'));
  });
  assert.ok(due.includes('- [ ] 請求書Cを送る [due:: 2026-12-24]\n'));
  const noDue = await sameAsLf(async (v, d) => {
    const line = (await v.readNote(d)).lines[6];
    await v.replaceLine(d, 6, line, setDueLine(line, null));
  });
  assert.ok(noDue.includes('- [ ] 請求書Cを送る\n'));
});

test('書く: 追加・削除・上下移動・並べ替え・ID 付与で CRLF を保ち、\\r が二重にならない', async () => {
  await sameAsLf((v, d) => v.insertTask(d, '- [ ] 新しいタスク').then(() => undefined));
  await sameAsLf(async (v, d) => {
    const [b] = await refs(v, d);
    await v.deleteTask(d, b.line, b.original, b.children);
  });
  await sameAsLf(async (v, d) => {
    const [a, b] = await refs(v, d);
    await v.moveTask(d, 'down', a, b);
  });
  await sameAsLf(async (v, d) => v.reorderTasks(d, await refs(v, d), [3, 2, 1, 0]));
  await sameAsLf(async (v, d) => {
    const blocks = await refs(v, d);
    await v.applyTaskIds(d, blocks, [{ line: blocks[1].line, id: 'aaaaa2' }]);
  });
});

test('書く: まとめて削除（離れたブロック・末尾の隣り合ったブロック）で CRLF を保つ', async () => {
  const apart = await sameAsLf(async (v, d) => {
    const blocks = await refs(v, d);
    await v.deleteTasks(d, [blocks[2], blocks[0]]);
  });
  assert.ok(apart.includes('## Todo\n- [ ] 資料Dを読む\n- [ ] 備品Eを発注する ^blk1\n\n## メモ'));
  // 末尾改行の無いノートの、最後の 2 ブロック
  const tail = await sameAsLf(
    async (v, d) => {
      const blocks = await refs(v, d);
      await v.deleteTasks(d, blocks.slice(2));
    },
    (crlf) => crlf.slice(0, crlf.indexOf('\r\n\r\n## メモ')),
  );
  assert.ok(tail.endsWith('    - 宛先を確認する\n- [ ] 資料Dを読む'));
});

test('混在: まとめて削除は、消した行の改行コードごと消し、残る行の改行コードは変えない', async () => {
  // 資料D（CRLF）と請求書C（LF、サブ項目付き）を消す
  assert.equal(
    await onMixed(MIXED_IN_TODO, async (v) => v.deleteTasks(LATEST, await refs(v, LATEST))),
    '---\r\ntags: daily\r\n---\r\n# 2026-11-23\n\n## Todo\n\n## メモ\n- ダミーのメモ\n',
  );
  assert.equal(
    await onMixed(MIXED_TODO_CRLF, async (v) => v.deleteTasks(LATEST, (await refs(v, LATEST)).slice(0, 1))),
    MIXED_TODO_CRLF.replace('- [ ] 請求書Cを送る\r\n    - 宛先を確認する\r\n', ''),
  );
});

test('書く: 末尾改行の無い CRLF のノートでも、末尾改行の無いまま書く（追加・削除・移動）', async () => {
  // Todo が最後の節で、最終行がタスク行（末尾改行なし）
  const noEol = (crlf: string) => crlf.slice(0, crlf.indexOf('\r\n\r\n## メモ'));
  const ins = await sameAsLf((v, d) => v.insertTask(d, '- [ ] 新しいタスク').then(() => undefined), noEol);
  assert.ok(ins.endsWith('- [ ] 備品Eを発注する ^blk1\n- [ ] 新しいタスク'));
  const del = await sameAsLf(async (v, d) => {
    const blocks = await refs(v, d);
    const last = blocks[blocks.length - 1];
    await v.deleteTask(d, last.line, last.original, last.children);
  }, noEol);
  assert.ok(del.endsWith('- [x] 会議室を予約する'));
  const mv = await sameAsLf(async (v, d) => {
    const blocks = await refs(v, d);
    await v.moveTask(d, 'up', blocks[3], blocks[2]);
  }, noEol);
  assert.ok(mv.endsWith('- [ ] 備品Eを発注する ^blk1\n- [x] 会議室を予約する'));
  // `## Todo` が末尾改行の無い最終行
  const headOnly = await sameAsLf(
    (v, d) => v.insertTask(d, '- [ ] 新しいタスク').then(() => undefined),
    (crlf) => crlf.slice(0, crlf.indexOf('## Todo') + '## Todo'.length),
  );
  assert.ok(headOnly.endsWith('## Todo\n- [ ] 新しいタスク'));
});

// 混在ファイル（実 Vault に 14 件ある。テンプレート部分だけ CRLF など）
const MIXED_TODO_CRLF =
  '---\r\ntags: daily\r\n---\r\n# 2026-11-23\r\n\r\n## Todo\r\n- [ ] 請求書Cを送る\r\n    - 宛先を確認する\r\n- [ ] 資料Dを読む\r\n\n## メモ\n- ダミーのメモ\n';
const MIXED_TODO_LF =
  '---\r\ntags: daily\r\n---\r\n# 2026-11-23\n\n## Todo\n- [ ] 請求書Cを送る\n    - 宛先を確認する\n- [ ] 資料Dを読む\n\n## メモ\n- ダミーのメモ\n';
// Todo の中でも行ごとに改行コードが違う
const MIXED_IN_TODO =
  '---\r\ntags: daily\r\n---\r\n# 2026-11-23\n\n## Todo\n- [ ] 請求書Cを送る\n    - 宛先を確認する\n- [ ] 資料Dを読む\r\n\n## メモ\n- ダミーのメモ\n';

const onMixed = async (text: string, op: (v: Vault) => Promise<void>): Promise<string> => {
  const { dir, v, p } = await setup();
  try {
    await writeText(p(LATEST), text);
    await op(v);
    return await readText(p(LATEST));
  } finally {
    await removeDir(dir);
  }
};

test('混在: 書き換えた行の改行コードはその行の元のまま。触れていない部分はバイト単位で同じ', async () => {
  for (const text of [MIXED_TODO_CRLF, MIXED_TODO_LF, MIXED_IN_TODO]) {
    const toggled = await onMixed(text, async (v) => {
      const [a, b] = await refs(v, LATEST);
      await v.replaceLine(LATEST, a.line, a.original, toggleLine(a.original, true));
      await v.applyTaskIds(LATEST, await refs(v, LATEST), [{ line: b.line, id: 'k7m2qx' }]);
    });
    assert.equal(
      toggled,
      text
        .replace('- [ ] 請求書Cを送る', '- [x] 請求書Cを送る')
        .replace('- [ ] 資料Dを読む', '- [ ] 資料Dを読む [id:: k7m2qx]'),
    );
  }
});

test('混在: 追加は直前の行の改行コード、削除は消した行の改行コードごと消す、並べ替えは改行コードを位置に残す', async () => {
  // Todo が CRLF 側: リスト末尾（資料D、CRLF）の直後に CRLF で足す
  assert.equal(
    await onMixed(MIXED_TODO_CRLF, (v) => v.insertTask(LATEST, '- [ ] 新しいタスク').then(() => undefined)),
    MIXED_TODO_CRLF.replace('- [ ] 資料Dを読む\r\n', '- [ ] 資料Dを読む\r\n- [ ] 新しいタスク\r\n'),
  );
  // Todo が LF 側（frontmatter だけ CRLF）: LF で足す
  assert.equal(
    await onMixed(MIXED_TODO_LF, (v) => v.insertTask(LATEST, '- [ ] 新しいタスク').then(() => undefined)),
    MIXED_TODO_LF.replace('- [ ] 資料Dを読む\n', '- [ ] 資料Dを読む\n- [ ] 新しいタスク\n'),
  );
  // Todo の中で混在: リスト末尾の行（資料D）の後ろの区切り（CRLF）を使う
  assert.equal(
    await onMixed(MIXED_IN_TODO, (v) => v.insertTask(LATEST, '- [ ] 新しいタスク').then(() => undefined)),
    MIXED_IN_TODO.replace('- [ ] 資料Dを読む\r\n', '- [ ] 資料Dを読む\r\n- [ ] 新しいタスク\r\n'),
  );
  assert.equal(
    await onMixed(MIXED_IN_TODO, async (v) => {
      const [, b] = await refs(v, LATEST);
      await v.deleteTask(LATEST, b.line, b.original, b.children);
    }),
    MIXED_IN_TODO.replace('- [ ] 資料Dを読む\r\n', ''),
  );
  const seps = (s: string) => s.match(/\r?\n/g);
  const reordered = await onMixed(MIXED_IN_TODO, async (v) => v.reorderTasks(LATEST, await refs(v, LATEST), [1, 0]));
  assert.deepEqual(seps(reordered), seps(MIXED_IN_TODO));
  assert.equal(
    reordered.replaceAll('\r\n', '\n'),
    MIXED_IN_TODO.replaceAll('\r\n', '\n').replace(
      '- [ ] 請求書Cを送る\n    - 宛先を確認する\n- [ ] 資料Dを読む\n',
      '- [ ] 資料Dを読む\n- [ ] 請求書Cを送る\n    - 宛先を確認する\n',
    ),
  );
});

test('時系列: CRLF のノートをまたいで遡り、追加日が CRLF の最古のノートになる', async () => {
  const { dir, v } = await setup();
  try {
    // 11-10（CRLF）〜11-23（CRLF）。間に LF が 3 件、CRLF が 8 件続く区間がある（MAX_MISSES = 7 を超える）
    const h = await new HistoryService(v).get('請求書Cを送る', LATEST);
    assert.equal(h.addedDate, '2026-11-10');
    assert.equal(h.found, 14);
    assert.deepEqual(
      h.events.map((e) => `${e.date} ${e.type}`),
      ['2026-11-10 added', '2026-11-13 due_changed', '2026-11-21 children_changed'],
    );
  } finally {
    await removeDir(dir);
  }
});

test('ID 付与（assign-ids）: CRLF のノートに CRLF のまま書く', async () => {
  const { dir, v, store, p } = await setup();
  try {
    const plan = await assignIds(v, store, LATEST, false);
    assert.equal(plan.length, 3);
    const text = await readText(p(LATEST));
    assertPureCrlf(text);
    assert.equal(eolCounts(text).crlf, 14);
    assert.match(text, /- \[ \] 備品Eを発注する \[id:: [a-z2-9]{6}\] \^blk1\r\n/);
  } finally {
    await removeDir(dir);
  }
});

test('--backfill: CRLF・LF・混在の過去のノートにも ID を書き、各ノートの改行コードを保つ', async () => {
  const { dir, v, store, notes, p } = await setup();
  try {
    // 11-12 を混在にする（先頭 6 行だけ CRLF）
    const lines12 = (await readText(p('2026-11-12'))).split('\r\n');
    const mixed = `${lines12.slice(0, 6).join('\r\n')}\r\n${lines12.slice(6).join('\n')}`;
    await writeText(p('2026-11-12'), mixed);
    const before = new Map<string, string>();
    for (const n of await readdir(notes)) before.set(n, await readText(`${notes}/${n}`));

    const r = await assignIdsWithBackfill(v, store, LATEST, false);
    assert.equal(r.plan.length, 3);
    const today = await readText(p(LATEST));
    const idOf = (prefix: string) => taskIdOf(today.split('\r\n').find((l) => l.startsWith(prefix))!)!;
    const [c, e] = [idOf('- [ ] 請求書Cを送る'), idOf('- [ ] 備品Eを発注する')];
    assert.ok(c && e);
    // 請求書C と 備品E は 11-10 まで、資料D は 11-20 まで遡る
    assert.deepEqual(r.applied!.written.map((n) => n.date).sort()[0], '2026-11-10');
    assert.equal(r.applied!.written.length, 13);
    assert.deepEqual(r.applied!.changedSkipped, []);
    for (const [name, orig] of before) {
      if (name === `${LATEST}.md`) continue;
      const text = await readText(`${notes}/${name}`);
      assert.notEqual(text, orig, `${name} に書かれていない`);
      // 改行の並び（位置ごとの区切り）は元のまま
      assert.deepEqual(text.match(/\r?\n/g), orig.match(/\r?\n/g), name);
      assert.equal(eolCounts(text).doubleCr, false);
      const ls = text.split(/\r?\n/);
      assert.equal(taskIdOf(ls.find((l) => l.startsWith('- [ ] 請求書Cを送る'))!), c, name);
      assert.ok(ls.includes(`- [ ] 備品Eを発注する [id:: ${e}] ^blk1`), name);
    }
    // 2 回目は何も書かない
    const again = await assignIdsWithBackfill(v, store, LATEST, false);
    assert.equal(again.plan.length, 0);
    assert.equal(again.applied!.written.length, 0);
  } finally {
    await removeDir(dir);
  }
});
