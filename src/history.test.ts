import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, utimes } from 'node:fs/promises';
import type { ScanEntry, Snapshot } from './history.ts';
import { buildEvents, findBlock, HistoryService, indexNote, MAX_NOTES, NO_TODO, scan } from './history.ts';
import { todoBlocks } from './todo.ts';
import { Vault } from './vault.ts';
import { makeFixture, makeIdFixture, readText, removeDir, tempDir, writeText } from './testutil.ts';

const TASK = '資料を作る（定例） [[work/tasks/資料作成]]';
const snap = (status: string, due: string | null, children: string[] = []): Snapshot => ({ status, due, children });
// 古い順に書いて、新しい順に直す
const entries = (...xs: [string, Snapshot | null][]): ScanEntry[] =>
  xs.map(([date, s]) => ({ date, snap: s })).reverse();

test('buildEvents: 最初に現れた日・期限・サブ項目・状態の変化を古い順に出す', () => {
  const events = buildEvents(
    entries(
      ['2026-11-01', snap(' ', null)],
      ['2026-11-02', snap('/', '2026-11-10', ['a'])],
      ['2026-11-03', snap('/', null, ['a', 'b'])],
      ['2026-11-04', snap('x', null, ['b'])],
    ),
  );
  assert.deepEqual(events, [
    { date: '2026-11-01', type: 'added', status: ' ', due: null },
    { date: '2026-11-02', type: 'status_changed', from: ' ', to: '/' },
    { date: '2026-11-02', type: 'due_changed', from: null, to: '2026-11-10' },
    { date: '2026-11-02', type: 'children_changed', added: ['a'], removed: [] },
    { date: '2026-11-03', type: 'due_changed', from: '2026-11-10', to: null },
    { date: '2026-11-03', type: 'children_changed', added: ['b'], removed: [] },
    { date: '2026-11-04', type: 'status_changed', from: '/', to: 'x' },
    { date: '2026-11-04', type: 'children_changed', added: [], removed: ['a'] },
  ]);
});

test('buildEvents: 見つからないノートはイベントにせず飛ばす。並べ替えだけのサブ項目は変化にしない', () => {
  const events = buildEvents(
    entries(
      ['2026-11-01', null],
      ['2026-11-02', snap(' ', null, ['a', 'b'])],
      ['2026-11-03', null],
      ['2026-11-04', snap(' ', null, ['b', 'a'])],
      ['2026-11-05', null],
      ['2026-11-06', null],
      ['2026-11-07', snap(' ', null, ['b', 'a'])],
    ),
  );
  assert.deepEqual(events, [{ date: '2026-11-02', type: 'added', status: ' ', due: null }]);
});

test('scan: 見つからないノートが 7 件続いたら止める。上限で止めたときだけ truncated', async () => {
  const dates = Array.from({ length: 30 }, (_, i) => `d${String(30 - i).padStart(2, '0')}`);
  const hits = new Set(['d30', 'd25', 'd20']); // 間の欠けは 4 件ずつなので続く
  const r = await scan(dates, async (d) => (hits.has(d) ? snap(' ', null) : null));
  // d20 の後に 7 件（d19〜d13）欠けて止まる
  assert.deepEqual(r.entries.length, 18);
  assert.deepEqual(r.entries.at(-1)?.date, 'd13');
  assert.deepEqual(r.truncated, false);
  assert.deepEqual(r.hasMore, true);
  // ノートが尽きたら truncated にしない
  const short = await scan(['d03', 'd02', 'd01'], async () => snap(' ', null));
  assert.deepEqual([short.entries.length, short.truncated, short.hasMore], [3, false, false]);
  // 上限で止まり、古いノートが残っていれば truncated
  const all = await scan(dates, async () => snap(' ', null), 7, 10);
  assert.deepEqual([all.entries.length, all.truncated], [10, true]);
  // ちょうど上限の件数で尽きたときは truncated にしない
  const exact = await scan(dates.slice(0, 10), async () => snap(' ', null), 7, 10);
  assert.deepEqual([exact.entries.length, exact.truncated], [10, false]);
});

test('HistoryService: フィクスチャで追加日とイベントを出す（表示中のノートの日付から遡る）', async () => {
  const f = await makeFixture();
  try {
    const h = new HistoryService(new Vault(f.vault, f.backup));
    const r = await h.get(TASK, '2026-11-28');
    assert.deepEqual(r.addedDate, '2026-11-21');
    assert.deepEqual(r.truncated, false);
    assert.deepEqual(r.found, 6);
    assert.deepEqual(r.events, [
      { date: '2026-11-21', type: 'added', status: ' ', due: null },
      { date: '2026-11-22', type: 'status_changed', from: ' ', to: '/' },
      { date: '2026-11-22', type: 'due_changed', from: null, to: '2026-11-24' },
      { date: '2026-11-22', type: 'children_changed', added: ['目次だけ先に決める'], removed: [] },
      { date: '2026-11-25', type: 'due_changed', from: '2026-11-24', to: '2026-11-26' },
      { date: '2026-11-25', type: 'children_changed', added: ['図は後回し'], removed: [] },
      { date: '2026-11-26', type: 'status_changed', from: '/', to: ' ' },
      { date: '2026-11-26', type: 'children_changed', added: [], removed: ['目次だけ先に決める'] },
      { date: '2026-11-27', type: 'children_changed', added: [], removed: ['図は後回し'] },
      { date: '2026-11-28', type: 'children_changed', added: ['目次だけ先に決める', '図は後回し'], removed: [] },
    ]);
    // 途中で完了するタスク
    const done = await h.get('植物に水をやる', '2026-11-28');
    assert.deepEqual(done.addedDate, '2026-11-20');
    assert.deepEqual(
      done.events.filter((e) => e.type !== 'added'),
      [{ date: '2026-11-28', type: 'status_changed', from: ' ', to: 'x' }],
    );
    // 見つからないキー。Todo の無いノートが 1 件あり、連続の件数に数えないので 7 + 1 件読む
    const none = await h.get('存在しないタスク', '2026-11-28');
    assert.deepEqual([none.addedDate, none.found, none.scanned, none.events], [null, 0, 8, []]);
  } finally {
    await removeDir(f.dir);
  }
});

test('HistoryService.addedDates: 一覧の行ごとに追加日を返す（同じキーの行は同じ日。見つからなければ null）', async () => {
  const f = await makeFixture();
  try {
    const h = new HistoryService(new Vault(f.vault, f.backup));
    const r = await h.addedDates(
      [
        { id: 'a', key: TASK, taskId: null },
        { id: 'b', key: '植物に水をやる', taskId: null },
        { id: 'c', key: '存在しないタスク', taskId: null },
      ],
      '2026-11-28',
    );
    assert.deepEqual(r, {
      a: { addedDate: '2026-11-21', truncated: false },
      b: { addedDate: '2026-11-20', truncated: false },
      c: { addedDate: null, truncated: false },
    });
  } finally {
    await removeDir(f.dir);
  }
});

test('HistoryService.addedDates: 行ごとに遡る get と同じ追加日・打ち切りになる（ID・本文の切り替え、上限）', async () => {
  const f = await makeIdFixture();
  try {
    const h = new HistoryService(new Vault(f.vault, f.backup));
    const tasks = [
      { id: 'a', key: '請求書の内容を確認する', taskId: 'k7m2qx' },
      { id: 'b', key: '請求書の内容を確認する', taskId: null },
    ];
    const r = await h.addedDates(tasks, '2026-11-29');
    for (const t of tasks) {
      const g = await h.get(t.key, '2026-11-29', t.taskId);
      assert.deepEqual(r[t.id], { addedDate: g.addedDate, truncated: g.truncated });
    }
    assert.equal(r.a.addedDate, '2026-11-24');
  } finally {
    await removeDir(f.dir);
  }
  const dir = await tempDir();
  try {
    const notes = `${dir}/vault/daily_note`;
    await mkdir(notes, { recursive: true });
    const day = (i: number) => new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10);
    for (let i = 0; i < 20; i++)
      await writeText(`${notes}/${day(i)}.md`, `## Todo\n- [ ] 毎日のタスク\n${i >= 15 ? '- [ ] 最近のタスク\n' : ''}`);
    // 上限 12 件: 毎日のタスクは 12 件読んで打ち切り、最近のタスクは 5 件見つかった後 7 件続けて見つからず止まる
    const h = new HistoryService(new Vault(`${dir}/vault`, `${dir}/backup`), 7, 12);
    const tasks = [
      { id: 'a', key: '毎日のタスク', taskId: null },
      { id: 'b', key: '最近のタスク', taskId: null },
    ];
    const r = await h.addedDates(tasks, day(19));
    for (const t of tasks) {
      const g = await h.get(t.key, day(19));
      assert.deepEqual(r[t.id], { addedDate: g.addedDate, truncated: g.truncated });
    }
    assert.deepEqual(r, { a: { addedDate: day(8), truncated: true }, b: { addedDate: day(15), truncated: false } });
  } finally {
    await removeDir(dir);
  }
});

test('HistoryService: 関係するノートが変わるまで同じ参照を返し、変われば計算し直す', async () => {
  const f = await makeFixture();
  try {
    const vault = new Vault(f.vault, f.backup);
    const h = new HistoryService(vault);
    const a = await h.get(TASK, '2026-11-28');
    assert.equal(await h.get(TASK, '2026-11-28'), a);
    // 見つからなかったノート（11-23）にタスクが現れたら計算し直す（見つかったノートが 1 件増える）
    const path = `${f.vault}/daily_note/2026-11-23.md`;
    await writeText(path, `${await readText(path)}- [/] ${TASK} [due:: 2026-11-24]\n    - 目次だけ先に決める\n`);
    const later = new Date(Date.now() + 5000);
    await utimes(path, later, later);
    const b = await h.get(TASK, '2026-11-28');
    assert.notEqual(b, a);
    assert.deepEqual(b.found, a.found + 1);
    // 内容に関係しない変更（別タスクの追記）では、計算し直しても前と同じ参照を返す
    const other = `${f.vault}/daily_note/2026-11-26.md`;
    await writeText(other, `${await readText(other)}- [ ] 無関係な追記\n`);
    const later2 = new Date(Date.now() + 10000);
    await utimes(other, later2, later2);
    assert.equal(await h.get(TASK, '2026-11-28'), b);
    // 起点のノートが変わったら別の結果
    const c = await h.get(TASK, '2026-11-27');
    assert.deepEqual(c.noteDate, '2026-11-27');
  } finally {
    await removeDir(f.dir);
  }
});

test('HistoryService: 上限で打ち切ったら truncated。より古いノートを足すとキャッシュを使わない', async () => {
  const dir = await tempDir();
  try {
    const notes = `${dir}/vault/daily_note`;
    await mkdir(notes, { recursive: true });
    const day = (i: number) => new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10);
    for (let i = 0; i < MAX_NOTES + 5; i++) await writeText(`${notes}/${day(i)}.md`, '## Todo\n- [ ] 毎日のタスク\n');
    const h = new HistoryService(new Vault(`${dir}/vault`, `${dir}/backup`));
    const last = day(MAX_NOTES + 4);
    const r = await h.get('毎日のタスク', last);
    assert.deepEqual([r.scanned, r.truncated, r.addedDate], [MAX_NOTES, true, day(5)]);

    // 小さい上限で、ノートが尽きたあとに古いノートを足した場合
    const h2 = new HistoryService(new Vault(`${dir}/vault`, `${dir}/backup`), 7, 1000);
    const r2 = await h2.get('毎日のタスク', last);
    assert.deepEqual([r2.truncated, r2.addedDate], [false, day(0)]);
    await writeText(`${notes}/2024-12-31.md`, '## Todo\n- [ ] 毎日のタスク\n');
    const r3 = await h2.get('毎日のタスク', last);
    assert.deepEqual(r3.addedDate, '2024-12-31');
  } finally {
    await removeDir(dir);
  }
});

// ---- 行の ID で遡る（fixtures/id/） ----

test('HistoryService: ID で遡り、ID の無いノートからは見えていた本文のキーで本文の一致に切り替える', async () => {
  const f = await makeIdFixture();
  try {
    const h = new HistoryService(new Vault(f.vault, f.backup));
    // 11-29・11-27 は ID（11-29 は本文が違う）、11-28・11-25 は欠け、11-26・11-24 は ID が無く、11-27 の本文で見つかる
    const r = await h.get('請求書の内容を確認する', '2026-11-29', 'k7m2qx');
    assert.equal(r.taskId, 'k7m2qx');
    assert.equal(r.addedDate, '2026-11-24');
    assert.equal(r.found, 4);
    assert.deepEqual(r.events, [
      { date: '2026-11-24', type: 'added', status: ' ', due: null },
      { date: '2026-11-26', type: 'children_changed', added: ['金額だけ見る'], removed: [] },
      { date: '2026-11-29', type: 'status_changed', from: ' ', to: '/' },
    ]);
    // ID を渡さなければ今の動作のまま（今の本文で最初に現れた日まで）
    const byKey = await h.get('請求書の内容を確認する', '2026-11-29');
    assert.deepEqual([byKey.taskId, byKey.addedDate, byKey.found], [null, '2026-11-29', 1]);
    // キャッシュは ID ごと（本文のキーの結果とは別）
    assert.equal(await h.get('請求書の内容を確認する', '2026-11-29', 'k7m2qx'), r);
  } finally {
    await removeDir(f.dir);
  }
});

test('findBlock: ID が先、無ければ新しく見えたキーから順に。別の ID を持つ行は別のタスクとして飛ばす', () => {
  const lines = [
    '## Todo',
    '- [ ] 同じ本文 [id:: other1]',
    '- [ ] 同じ本文',
    '- [ ] 古い本文',
    '- [ ] 本文X [id:: k7m2qx]',
    '- [ ] 本文X [id:: k7m2qx]',
  ];
  const idx = indexNote(todoBlocks(lines));
  // ID が最優先（重複なら先頭）
  assert.equal(findBlock(idx, 'k7m2qx', ['同じ本文'])?.line, 4);
  // ID が無いノートでは本文の一致。別の ID（other1）を持つ行は飛ばす
  assert.equal(findBlock(idx, 'zzzzzz', ['同じ本文'])?.line, 2);
  // 新しく見えたキー（配列の後ろ）を先に試し、無ければ前のキー
  assert.equal(findBlock(idx, 'zzzzzz', ['同じ本文', '古い本文'])?.line, 3);
  assert.equal(findBlock(idx, 'zzzzzz', ['同じ本文', '無い本文'])?.line, 2);
  // ID の無いタスクは従来どおり、同じキーの先頭（ID の有無を見ない）
  assert.equal(findBlock(idx, null, ['同じ本文'])?.line, 1);
});

test('scan: Todo が 1 件も無いノート（休日など）は、連続で見つからない件数に数えない', async () => {
  // d20 で見つかった後、Todo の無いノートが 9 件続き、その先の d10 でまた見つかる
  const dates = Array.from({ length: 21 }, (_, i) => `d${String(20 - i).padStart(2, '0')}`);
  const empty = new Set(['d19', 'd18', 'd17', 'd16', 'd15', 'd14', 'd13', 'd12', 'd11']);
  const r = await scan(dates, async (d) =>
    empty.has(d) ? NO_TODO : d === 'd20' || d === 'd10' ? snap(' ', null) : null,
  );
  const hits = r.entries.filter((e) => e.snap).map((e) => e.date);
  assert.deepEqual(hits, ['d20', 'd10']);
  // d10 の後は Todo のあるノートで 7 件続けて見つからず止まる
  assert.deepEqual(r.entries.at(-1)?.date, 'd03');
});

test('HistoryService.get: 起点の日付ごとにキャッシュを持ち、同じタスクを違う起点で引いても互いに潰し合わない', async () => {
  const dir = await tempDir();
  try {
    const notes = `${dir}/vault/daily_note`;
    await mkdir(notes, { recursive: true });
    const day = (i: number) => new Date(Date.UTC(2026, 10, 1 + i)).toISOString().slice(0, 10);
    // 11-01〜11-03 に「完了したタスク」があり、11-03 で完了。その後 11-04〜11-15 は別のタスクだけ
    for (let i = 0; i < 15; i++) {
      const done =
        i < 2 ? '- [ ] 完了したタスク [id:: dn0001]\n' : i === 2 ? '- [x] 完了したタスク [id:: dn0001]\n' : '';
      await writeText(`${notes}/${day(i)}.md`, `## Todo\n- [ ] 毎日のタスク\n${done}`);
    }
    const h = new HistoryService(new Vault(`${dir}/vault`, `${dir}/backup`));
    // 表示中のノート（11-15）から遡ると、7 件見つからずに止まって届かない
    const fromNote = await h.get('完了したタスク', day(14), 'dn0001');
    assert.deepEqual([fromNote.addedDate, fromNote.found], [null, 0]);
    // 最後に現れたノート（11-03）から遡れば追加日と完了が取れる
    const fromLast = await h.get('完了したタスク', day(2), 'dn0001');
    assert.deepEqual([fromLast.noteDate, fromLast.addedDate, fromLast.found], [day(2), day(0), 3]);
    assert.deepEqual(fromLast.events.at(-1), { date: day(2), type: 'status_changed', from: ' ', to: 'x' });
    // どちらの起点の結果もキャッシュに残る（同じ参照を返す）
    assert.equal(await h.get('完了したタスク', day(14), 'dn0001'), fromNote);
    assert.equal(await h.get('完了したタスク', day(2), 'dn0001'), fromLast);
    // 起点より新しいノートが足されても、起点からの結果は使い回す（表示中のノートが進んでも過去の完了タスクを遡り直さない）
    await writeText(`${notes}/${day(15)}.md`, '## Todo\n- [ ] 毎日のタスク\n');
    assert.equal(await h.get('完了したタスク', day(2), 'dn0001'), fromLast);
  } finally {
    await removeDir(dir);
  }
});
