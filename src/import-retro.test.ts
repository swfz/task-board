import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, readdir } from 'node:fs/promises';
import type { Occurrence, VaultIndex } from './import-retro.ts';
import { ContextStore, parse } from './context.ts';
import {
  appendSection,
  applyImport,
  buildIndex,
  formatImport,
  formatUnmatched,
  initialStatus,
  markerOf,
  matchKey,
  planImport,
  retroKey,
  runImport,
  windowOf,
} from './import-retro.ts';
import { parseRetro } from './retro.ts';
import { normalizeKey, parseTask } from './todo.ts';
import { Vault } from './vault.ts';
import { listDir, makeRetroFixture, readText, removeDir, writeText } from './testutil.ts';

const TODAY = '2026-11-30';
const RETRO_A = '2026-11-02_2026-11-02.md';

const setup = async () => {
  const f = await makeRetroFixture();
  const vault = new Vault(f.vault, f.backup);
  const store = new ContextStore(f.contexts);
  const run = (dryRun: boolean, showUnmatched = false) =>
    runImport({ vault, store, retroDir: f.retro, backupRoot: f.backup, today: TODAY, dryRun, showUnmatched });
  return { ...f, vaultDir: f.vault, vault, store, run };
};

const snapshot = async (dir: string): Promise<Map<string, string>> => {
  const out = new Map<string, string>();
  for (const name of await readdir(dir, { recursive: true })) {
    try {
      out.set(name, await readText(`${dir}/${name}`));
    } catch {
      // ディレクトリ
    }
  }
  return out;
};

const byTaskId = async (store: ContextStore, taskId: string) => (await store.list()).filter((c) => c.taskId === taskId);

// ---------------------------------------------------------------------------
// 照合（合成した索引で）

const occ = (date: string, key: string, taskId: string | null, checked = false): Occurrence => ({
  date,
  key,
  matchKey: retroKey(key),
  taskId,
  checked,
});
const indexOf = (lines: Occurrence[]): VaultIndex => {
  const byKey = new Map<string, Occurrence[]>();
  const byId = new Map<string, Occurrence[]>();
  for (const o of lines) {
    byKey.set(o.matchKey, [...(byKey.get(o.matchKey) ?? []), o]);
    if (o.taskId) byId.set(o.taskId, [...(byId.get(o.taskId) ?? []), o]);
  }
  return { byKey, byId, latest: null };
};
const W = windowOf({ start: '2026-11-10', end: '2026-11-12' });

test('windowOf: 開始日の 3 日前から終了日の 14 日後まで', () => {
  assert.deepEqual(W, { from: '2026-11-07', to: '2026-11-26' });
});

test('matchKey: 完全一致を優先する（類似の候補があっても曖昧にしない）', () => {
  const idx = indexOf([occ('2026-11-10', '資料を作る', 'aaaaaa'), occ('2026-11-10', '資料を作るA', 'bbbbbb')]);
  assert.deepEqual(matchKey('資料を作る', idx, W, 'first'), {
    kind: 'exact',
    taskId: 'aaaaaa',
    key: '資料を作る',
    score: 1,
  });
});

test('matchKey: 類似はしきい値 0.75 以上だけ。未満は不一致', () => {
  const idx = indexOf([occ('2026-11-10', 'ダミー案件の見積もりを山田さんに送る（相談）', 'aaaaaa')]);
  const hit = matchKey('ダミー案件の見積もりを山田様に送る（相談）', idx, W, 'first');
  assert.equal(hit.kind, 'similar');
  assert.equal(hit.taskId, 'aaaaaa');
  assert.ok(hit.score! >= 0.75 && hit.score! < 1);
  // 係数 0.48（しきい値の下）
  const miss = matchKey('ダミー案件の請求書を山田様に送る（相談）', idx, W, 'first');
  assert.equal(miss.kind, 'unmatched');
});

test('matchKey: 1 位と 2 位の差が 0.05 未満なら曖昧。同じ ID のキーは 1 つの候補にまとめる', () => {
  const two = indexOf([
    occ('2026-11-10', 'テスト環境の設定ファイルを直す（左）', 'aaaaaa'),
    occ('2026-11-10', 'テスト環境の設定ファイルを直す（右）', 'bbbbbb'),
  ]);
  assert.equal(matchKey('テスト環境の設定ファイルを直す', two, W, 'first').kind, 'ambiguous');
  // 同じタスク（同じ ID）の言い直し前後のキーは曖昧にしない
  const same = indexOf([
    occ('2026-11-10', 'テスト環境の設定ファイルを直す（左）', 'aaaaaa'),
    occ('2026-11-11', 'テスト環境の設定ファイルを直す（右）', 'aaaaaa'),
  ]);
  const r = matchKey('テスト環境の設定ファイルを直す', same, W, 'first');
  assert.equal(r.kind, 'similar');
  assert.equal(r.taskId, 'aaaaaa');
});

test('matchKey: first は初めて現れた日が期間内のものだけ。present は期間内にあれば候補', () => {
  const idx = indexOf([
    occ('2026-10-01', '古いタスク', 'aaaaaa'),
    occ('2026-11-10', '古いタスク', 'aaaaaa'),
    occ('2026-11-27', '遅いタスク', 'bbbbbb'),
  ]);
  assert.equal(matchKey('古いタスク', idx, W, 'first').kind, 'unmatched');
  assert.equal(matchKey('古いタスク', idx, W, 'present').kind, 'exact');
  // 終了日の 14 日後より後に初めて現れたものは候補にしない
  assert.equal(matchKey('遅いタスク', idx, W, 'first').kind, 'unmatched');
  assert.equal(matchKey('遅いタスク', idx, W, 'present').kind, 'unmatched');
});

test('matchKey: 候補の行に ID が無ければ noId', () => {
  const idx = indexOf([occ('2026-11-10', 'ID の無いタスクを片付ける', null)]);
  assert.equal(matchKey('ID の無いタスクを片付ける', idx, W, 'first').kind, 'noId');
  assert.equal(matchKey('ID の無いタスクを片付けた', idx, W, 'first').kind, 'noId');
});

test('initialStatus: 最新のノートにあれば active、最後の行が完了なら done、途中で消えたら deleted', () => {
  assert.equal(initialStatus([occ('2026-11-03', 'a', 'x'), occ('2026-11-30', 'a', 'x')], '2026-11-30'), 'active');
  assert.equal(initialStatus([occ('2026-11-03', 'a', 'x'), occ('2026-11-30', 'a', 'x', true)], '2026-11-30'), 'done');
  assert.equal(initialStatus([occ('2026-11-03', 'a', 'x'), occ('2026-11-05', 'a', 'x', true)], '2026-11-30'), 'done');
  assert.equal(initialStatus([occ('2026-11-03', 'a', 'x'), occ('2026-11-05', 'a', 'x')], '2026-11-30'), 'deleted');
  assert.equal(initialStatus([occ('2026-11-03', 'a', 'x')], null), 'deleted');
});

test('appendSection: 本文を変えずに末尾へ足す', () => {
  assert.equal(appendSection('', 'S\n'), 'S\n');
  assert.equal(appendSection('メモ', 'S\n'), 'メモ\n\nS\n');
  assert.equal(appendSection('メモ\n', 'S\n'), 'メモ\n\nS\n');
});

// ---------------------------------------------------------------------------
// フィクスチャで計画・適用

test('planImport: 件数（完全一致 + 類似 + 曖昧 + 不一致 + ID なし = 照合した本文の数）', async () => {
  const { dir, vault, store, retro } = await setup();
  try {
    const plan = await planImport(vault, store, retro, { today: TODAY });
    assert.equal(plan.files, 2);
    assert.equal(plan.outsideCodeItems, 3);
    const count = (k: string) => plan.items.filter((i) => i.match.kind === k).length;
    assert.equal(plan.items.length, 15);
    assert.deepEqual(
      {
        exact: count('exact'),
        similar: count('similar'),
        ambiguous: count('ambiguous'),
        unmatched: count('unmatched'),
        noId: count('noId'),
      },
      { exact: 9, similar: 1, ambiguous: 1, unmatched: 3, noId: 1 },
    );
    assert.equal(
      count('exact') + count('similar') + count('ambiguous') + count('unmatched') + count('noId'),
      plan.items.length,
    );
    const actions = plan.items.filter((i) => i.kind === 'action').map((i) => i.match.kind);
    // 2026-11-02 の 8 件（8 件目はコードブロックの外）と、古い形式の 2026-11-28 の 2 件
    assert.deepEqual(actions, [
      'exact',
      'similar',
      'noId',
      'ambiguous',
      'unmatched',
      'exact',
      'unmatched',
      'exact',
      'unmatched',
      'exact',
    ]);
    assert.equal(plan.changes.filter((c) => c.created).length, 4);
    assert.equal(plan.changes.filter((c) => !c.created).length, 2);
    // サブ項目の無い項目（コードブロックの外にだけある行）には節を足さない
    assert.equal(
      plan.changes.reduce((n, c) => n + c.sections, 0),
      4,
    );
    assert.equal(
      plan.changes.reduce((n, c) => n + c.logs, 0),
      10,
    );
  } finally {
    await removeDir(dir);
  }
});

test('import: 新しいコンテキストを作る。task は最新の行のキー、status は最新のノート・最後の行で決める', async () => {
  const { dir, store, run } = await setup();
  try {
    await run(false);
    // 類似一致（最後の行が完了）→ done
    const [done] = await byTaskId(store, 'act002');
    assert.equal(done.status, 'done');
    assert.equal(done.task, 'ダミー案件の見積もりを山田さんに送る（相談）');
    // 途中で消えたタスク → deleted
    const [gone] = await byTaskId(store, 'gone01');
    assert.equal(gone.status, 'deleted');
    assert.equal(gone.task, '消えたタスクを調べる（会議デルタ）');
    // 曖昧・ID なし・不一致には作らない
    for (const id of ['amb001', 'amb002', 'early1']) assert.deepEqual(await byTaskId(store, id), [], id);
    // 古い形式（コードブロックの外）の項目も取り込む。最新のノートにある → active
    const [old] = await byTaskId(store, 'old001');
    assert.equal(old.status, 'active');
    assert.equal(
      old.body,
      `${markerOf('2026-11-28_2026-11-28.md', 2)}\n## 経緯（振り返り 2026-11-28）\n- 目的: 古い形式の目的\n- 背景: 古い形式の背景\n`,
    );
    assert.deepEqual(
      old.log.map((l) => `${l.date} ${l.text}`),
      ['2026-11-28 振り返りで Todo 化（会議イプシロン）'],
    );
    // サブ項目の無い項目は、作業ログだけ（本文は空）
    const [out] = await byTaskId(store, 'out001');
    assert.equal(out.body, '');
    assert.deepEqual(
      out.log.map((l) => l.text),
      ['振り返りで Todo 化'],
    );
    assert.equal((await store.list()).length, 6);
  } finally {
    await removeDir(dir);
  }
});

test('import: 経緯の節を印つきで末尾に足す。サブ項目はそのまま並べ、日付は終了日', async () => {
  const { dir, store, run } = await setup();
  try {
    await run(false);
    const [gone] = await byTaskId(store, 'gone01');
    assert.equal(
      gone.body,
      [
        markerOf(RETRO_A, 6),
        '## 経緯（振り返り 2026-11-02）',
        '- 目的: 消えたタスクの目的',
        '- 完了: ダミーの完了',
        '',
      ].join('\n'),
    );
  } finally {
    await removeDir(dir);
  }
});

test('import: 既存のコンテキスト（本文で紐付くものも）には、本文と status を変えずに追記する', async () => {
  const { dir, store, contexts, run } = await setup();
  try {
    const before = await readText(`${contexts}/ctxbykey0001.md`);
    await run(false);
    // taskId の無い既存のコンテキスト（本文が一致）を書き込み先にし、新しく作らない
    assert.deepEqual(await byTaskId(store, 'act001'), []);
    const c = (await store.get('ctxbykey0001'))!;
    const old = parse(before)!;
    assert.ok(c.body.startsWith(old.body), 'ユーザーの本文がそのまま先頭に残る');
    assert.equal(
      c.body.slice(old.body.length),
      `\n${markerOf(RETRO_A, 1)}\n## 経緯（振り返り 2026-11-02）\n- 目的: ダミーの目的\n- 背景: ダミーの背景\n- 完了の定義: ダミーの完了の定義（推定）\n- 参考: [議事録](https://example.com/minutes/1)\n`,
    );
    assert.equal(c.status, 'active');
    assert.equal(c.created, old.created);
    assert.notEqual(c.updated, old.updated);
    // 既存の作業ログ・本文を保ち、作業ログだけ足す（ID で紐付くもの）
    const e = (await store.get('ctxexist0001'))!;
    assert.equal(e.body, '\nユーザーが書いたメモ。\n\n- 手で書いた箇条書き\n'.slice(1));
    assert.equal(e.log[0].text, 'ユーザーの作業ログ');
  } finally {
    await removeDir(dir);
  }
});

test('import: 作業ログ（アクションアイテム・更新候補・除外）。日付は振り返り材料の終了日', async () => {
  const { dir, store, run } = await setup();
  try {
    await run(false);
    const logs = async (id: string) => (await store.get(id))!.log.map((l) => `${l.date} ${l.text}`);
    assert.deepEqual(await logs('ctxbykey0001'), [
      '2026-11-02 振り返りで Todo 化（定例ベータ）',
      '2026-11-02 振り返りの更新候補: [x] にする',
    ]);
    // 期間よりずっと前に現れ、期間中も残っている既存 Todo（更新候補・除外）にも付く
    assert.deepEqual(await logs('ctxexist0001'), [
      '2026-10-02 ユーザーの作業ログ',
      '2026-11-02 振り返りの更新候補: 「ダミーの範囲まで」に具体化',
      '2026-11-02 振り返りで再登場: 週報の書式を整える（チーム定例）',
      '2026-11-28 振り返りの更新候補: 期限を延ばす',
    ]);
    const [gone] = await byTaskId(store, 'gone01');
    assert.deepEqual(
      gone.log.map((l) => l.text),
      ['振り返りで Todo 化（会議デルタ）'],
    );
    for (const l of gone.log) assert.match(l.id, /^[a-z0-9]{8}$/);
  } finally {
    await removeDir(dir);
  }
});

test('import: 2 回実行しても変わらない（2 回目は書き込み 0 件、取り込み済みとして数える）', async () => {
  const { dir, contexts, backup, run } = await setup();
  try {
    await run(false);
    const after1 = await snapshot(contexts);
    const backups1 = await listDir(backup);
    const r2 = await run(false);
    assert.deepEqual(await snapshot(contexts), after1);
    assert.equal(r2.plan.changes.length, 0);
    assert.equal(r2.plan.skippedSections, 4);
    assert.equal(r2.plan.skippedLogs, 10);
    assert.deepEqual(await listDir(backup), backups1);
  } finally {
    await removeDir(dir);
  }
});

test('import: 書く前に、変更する既存のコンテキストを contexts-<timestamp>/ へコピーする。Vault は書かない', async () => {
  const { dir, vaultDir, contexts, backup, run } = await setup();
  try {
    const vaultBefore = await snapshot(vaultDir);
    const before = await snapshot(contexts);
    const r = await run(false);
    const [sub] = await listDir(backup);
    assert.match(sub, /^contexts-\d{14}$/);
    assert.equal(r.result!.backupDir, `${backup}/${sub}`);
    const copied = await snapshot(`${backup}/${sub}`);
    assert.deepEqual([...copied.keys()].sort(), ['ctxbykey0001.md', 'ctxexist0001.md']);
    for (const [name, text] of copied) assert.equal(text, before.get(name));
    assert.deepEqual(await snapshot(vaultDir), vaultBefore);
  } finally {
    await removeDir(dir);
  }
});

test('import dry-run: 何も書かず、バックアップも取らない', async () => {
  const { dir, vaultDir, contexts, retro, backup, run } = await setup();
  try {
    const before = [await snapshot(vaultDir), await snapshot(contexts), await snapshot(retro)];
    const r = await run(true);
    assert.equal(r.result, null);
    assert.ok(r.plan.changes.length > 0);
    assert.deepEqual([await snapshot(vaultDir), await snapshot(contexts), await snapshot(retro)], before);
    assert.deepEqual(await listDir(backup).catch(() => []), []);
    assert.ok(r.lines[0].includes('dry-run'));
  } finally {
    await removeDir(dir);
  }
});

test('applyImport: 計画の後にコンテキストが変わっていたら、そのコンテキストは飛ばす', async () => {
  const { dir, vault, store, retro, contexts, backup } = await setup();
  try {
    const plan = await planImport(vault, store, retro, { today: TODAY });
    const path = `${contexts}/ctxexist0001.md`;
    const edited = (await readText(path)).replace('ユーザーが書いたメモ。', 'ボードで直したメモ。');
    await writeText(path, edited);
    const r = await applyImport(store, plan, backup);
    assert.deepEqual(r.changedSkipped, ['ctxexist0001']);
    assert.equal(await readText(path), edited);
    assert.equal(r.written.length, 5);
  } finally {
    await removeDir(dir);
  }
});

test('import: log が読めないコンテキストには作業ログを足さず、件数に出す（log を黙って消さない）', async () => {
  const { dir, contexts, run } = await setup();
  try {
    const path = `${contexts}/ctxexist0001.md`;
    const broken = (await readText(path)).replace(/^log: .*$/m, 'log: [壊れた値');
    await writeText(path, broken);
    const r = await run(false);
    assert.equal(r.plan.unreadableLogs, 3);
    assert.equal(await readText(path), broken);
    assert.ok(r.lines.some((l) => l.includes('log が読めない') && l.includes('3 件')));
  } finally {
    await removeDir(dir);
  }
});

test('import --from: 終了日が from 以降のファイルだけを読む', async () => {
  const { dir, vault, store, retro } = await setup();
  try {
    const plan = await planImport(vault, store, retro, { today: TODAY, from: '2026-11-03' });
    assert.equal(plan.files, 1);
    assert.equal(plan.items.length, 3);
  } finally {
    await removeDir(dir);
  }
});

// ---------------------------------------------------------------------------
// 出力

/** フィクスチャに出てくる本文（振り返り材料の項目・サブ項目、ノートの Todo のキー） */
const fixtureTexts = async (retro: string, vaultDir: string): Promise<string[]> => {
  const out: string[] = [];
  for (const name of ['2026-11-02_2026-11-02.md', '2026-11-28_2026-11-28.md']) {
    const r = parseRetro(name, await readText(`${retro}/${name}`));
    for (const a of r.actions) out.push(normalizeKey(a.raw), ...a.subItems.map((s) => s.text));
    for (const u of r.updates) out.push(...u.targets.map(normalizeKey), u.proposal, ...u.subItems.map((s) => s.text));
    for (const x of r.excluded) out.push(normalizeKey(x.target), x.description);
  }
  for (const name of await listDir(`${vaultDir}/daily_note`)) {
    for (const l of (await readText(`${vaultDir}/daily_note/${name}`)).split('\n')) {
      if (l.startsWith('- [')) out.push(parseTask(l).key);
    }
  }
  return [...new Set(out)].filter((s) => s.length > 0);
};

test('出力: 既定の出力（dry-run・本実行）に本文は含まれない', async () => {
  const { dir, retro, vaultDir, run } = await setup();
  try {
    const texts = await fixtureTexts(retro, vaultDir);
    assert.ok(texts.length > 20);
    for (const dryRun of [true, false]) {
      const out = (await run(dryRun)).lines.join('\n');
      for (const t of texts) assert.ok(!out.includes(t), `出力に本文が含まれる: ${t}`);
    }
  } finally {
    await removeDir(dir);
  }
});

test('出力: 件数の行', async () => {
  const { dir, run } = await setup();
  try {
    const { lines } = await run(true);
    const out = lines.join('\n');
    assert.match(out, /読んだファイル: 2 件/);
    assert.match(out, /項目: アクションアイテム 10 件 \/ 更新候補 3 件 \/ 除外 1 件/);
    assert.match(out, /うちコードブロックの外から読んだアクションアイテム: 3 件/);
    assert.match(out, /合計: 完全一致 9 \/ 類似一致 1 \/ 曖昧 1 \/ 不一致 3 \/ ID なし 1/);
    assert.match(out, /作るコンテキスト: 4 件/);
    assert.match(out, /追記する節: 4 件/);
    assert.match(out, /足す作業ログ: 10 件/);
    assert.match(out, /取り込み済みで飛ばした: 節 0 件 \/ 作業ログ 0 件/);
  } finally {
    await removeDir(dir);
  }
});

test('出力 --show-unmatched: 不一致・曖昧の「ファイル名・通し番号・本文」と、類似一致の「本文 → タスクの本文と係数」', async () => {
  const { dir, run } = await setup();
  try {
    const { lines, plan } = await run(true, true);
    const out = lines.join('\n');
    assert.ok(out.includes(`${RETRO_A}#7: - [ ] まったく関係のない架空の作業`));
    assert.ok(out.includes(`${RETRO_A}#4: - [ ] テスト環境の設定ファイルを直す`));
    assert.match(
      out,
      /ダミー案件の見積もりを山田様に送る（相談） \[due:: 2026-11-07\] → ダミー案件の見積もりを山田さんに送る（相談） \(0\.78\)/,
    );
    assert.deepEqual(formatUnmatched(plan), lines.slice(formatImport(plan, null).length + 1));
  } finally {
    await removeDir(dir);
  }
});

// ---------------------------------------------------------------------------
// レビューで足したケース

test('matchKey: 同じキーの行が期間の外にだけあるときは、ほかのタスクへの類似一致に流さない', () => {
  const idx = indexOf([
    occ('2026-10-01', '架空の資料を作る（定例）', 'aaaaaa'),
    occ('2026-11-10', '架空の資料を作る（定例2）', 'bbbbbb'),
  ]);
  assert.equal(matchKey('架空の資料を作る（定例）', idx, W, 'first').kind, 'unmatched');
});

test('import: 振り返り材料を作り直して通し番号がずれても、同じ内容の節を重ねない', async () => {
  const { dir, retro, store, run } = await setup();
  try {
    await run(false);
    const path = `${retro}/${RETRO_A}`;
    // 1 件目を消して作り直した形（以降の通し番号が 1 つずつ繰り上がる）
    const text = await readText(path);
    await writeText(path, text.replace(/- \[ \] 架空の資料を作る（定例ベータ）[^\n]*\n( {4}[^\n]*\n)+/, ''));
    const r2 = await run(false);
    assert.equal(
      r2.plan.changes.reduce((n, c) => n + c.sections, 0),
      0,
    );
    const [gone] = await byTaskId(store, 'gone01');
    assert.equal(gone.body.match(/## 経緯/g)!.length, 1);
  } finally {
    await removeDir(dir);
  }
});

test('import: 2 つの ID が同じ既存のコンテキスト（本文で紐付く）を指しても、1 回にまとめて書く', async () => {
  const { dir, vaultDir, contexts, retro, store, run } = await setup();
  try {
    const note = (d: string, id: string) =>
      writeText(`${vaultDir}/daily_note/${d}.md`, `# ${d}\n\n## Todo\n- [ ] 週次の定例資料を書く [id:: ${id}]\n`);
    await note('2026-11-04', 'week01');
    await note('2026-11-11', 'week02');
    await writeText(
      `${contexts}/ctxweekly001.md`,
      '---\nid: ctxweekly001\ntask: "週次の定例資料を書く"\ncreated: 2026-11-04T00:00:00.000Z\nupdated: 2026-11-04T00:00:00.000Z\nstatus: done\n---\n\nメモ\n',
    );
    const retroFile = (name: string) =>
      writeText(
        `${retro}/${name}`,
        '### アクションアイテム（Todo 貼り付け用）\n\n#### 既存 Todo の更新候補\n\n- `週次の定例資料を書く` → [x] にする\n',
      );
    await retroFile('2026-11-04_2026-11-04.md');
    await retroFile('2026-11-11_2026-11-11.md');
    const r = await run(false);
    assert.deepEqual(r.result!.changedSkipped, []);
    const c = (await store.get('ctxweekly001'))!;
    assert.deepEqual(
      c.log.map((l) => l.date),
      ['2026-11-04', '2026-11-11'],
    );
    assert.equal(c.status, 'done');
    const after = await snapshot(contexts);
    const r2 = await run(false);
    assert.equal(r2.plan.changes.length, 0);
    assert.deepEqual(await snapshot(contexts), after);
  } finally {
    await removeDir(dir);
  }
});

// ---------------------------------------------------------------------------
// 照合キー（行末のリンク・タグを除く）

test('retroKey: normalizeKey の結果から [[...]]（エイリアス付きも）と #タグ を除き、空白をまとめる', () => {
  assert.equal(
    retroKey('- [ ] 架空の資料を作る（定例） [[work/tasks/a|資料]] [due:: 2026-11-10] [id:: abc234]  '),
    '架空の資料を作る（定例）',
  );
  assert.equal(retroKey('- [ ] 架空の資料を作る（定例） #周知待ち [[work/tasks/b]]'), '架空の資料を作る（定例）');
  assert.equal(retroKey('架空の  資料を作る（定例）'), '架空の 資料を作る（定例）');
});

/** 1 件のノート（2026-11-10）だけを持つ一時 Vault で、振り返り材料の行を照合する */
const matchInVault = async (todo: string[], item: string) => {
  const { dir, vault: vaultDir, backup } = await makeRetroFixture();
  try {
    await removeDir(`${vaultDir}/daily_note`);
    await mkdir(`${vaultDir}/daily_note`, { recursive: true });
    await writeText(`${vaultDir}/daily_note/2026-11-10.md`, `# 2026-11-10\n\n## Todo\n${todo.join('\n')}\n`);
    const index = await buildIndex(new Vault(vaultDir, backup), '2026-11-10');
    return matchKey(retroKey(item), index, W, 'first');
  } finally {
    await removeDir(dir);
  }
};

test('照合: 末尾にリンクを足した Todo の行と完全一致する（末尾の空白の差も無視する）', async () => {
  const r = await matchInVault(
    ['- [ ] 架空の会議資料を作る（定例イータ） [due:: 2026-11-12] [id:: lnk234] [[work/tasks/dummy-a|資料]] '],
    '- [ ] 架空の会議資料を作る（定例イータ） [due:: 2026-11-12]',
  );
  assert.deepEqual({ kind: r.kind, taskId: r.taskId }, { kind: 'exact', taskId: 'lnk234' });
});

test('照合: タグを付けた Todo の行と完全一致する', async () => {
  const r = await matchInVault(
    ['- [ ] 架空の手順書を配る（会議シータ） #周知待ち [id:: tag234]'],
    '- [ ] 架空の手順書を配る（会議シータ）',
  );
  assert.deepEqual({ kind: r.kind, taskId: r.taskId }, { kind: 'exact', taskId: 'tag234' });
});

test('照合: リンクを除いても本文が違うものは一致しない', async () => {
  const r = await matchInVault(
    ['- [ ] 架空の目標シートを提出する（面談） [[work/tasks/dummy-b]] [id:: dif234]'],
    '- [ ] 架空の評価シートを記入する（面談）',
  );
  assert.equal(r.kind, 'unmatched');
});
