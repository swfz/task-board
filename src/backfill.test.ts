import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readdir } from 'node:fs/promises';
import { assignIdsWithBackfill } from './assign-ids.ts';
import { applyBackfill, formatBackfill, planBackfill } from './backfill.ts';
import { ContextStore } from './context.ts';
import { InvalidInputError, stripTaskId, taskIdOf } from './todo.ts';
import { ConflictError, Vault } from './vault.ts';
import { listDir, makeBackfillFixture, readText, removeDir, writeText } from './testutil.ts';

const DATE = '2026-11-30';

const setup = async () => {
  const f = await makeBackfillFixture();
  const notes = `${f.vault}/daily_note`;
  return {
    ...f,
    v: new Vault(f.vault, f.backup),
    store: new ContextStore(f.contexts),
    notes,
    p: (d: string) => `${notes}/${d}.md`,
  };
};

const snapshot = async (dir: string): Promise<Map<string, string>> => {
  const out = new Map<string, string>();
  for (const name of await readdir(dir)) out.set(name, await readText(`${dir}/${name}`));
  return out;
};

/** 今日のノートで、本文が prefix で始まる行の ID */
const todayId = (text: string, prefix: string): string =>
  taskIdOf(text.split('\n').find((l) => l.startsWith(prefix))!)!;

test('backfill dry-run: どのファイルも書かず、バックアップも取らない。予定は ID・日付・件数で返す', async () => {
  const { dir, v, store, notes, backup } = await setup();
  try {
    const before = await snapshot(notes);
    const r = await assignIdsWithBackfill(v, store, DATE, true);
    assert.deepEqual(await snapshot(notes), before);
    assert.deepEqual(await listDir(backup).catch(() => []), []);
    assert.equal(r.applied, null);
    // 今日のノートで新しく振るのは ID の無い未完了行 5 件
    assert.equal(r.plan.length, 5);
    assert.deepEqual(
      r.backfill.notes.map((n) => n.date),
      ['2026-11-29', '2026-11-28', '2026-11-27', '2026-11-26'],
    );
    assert.equal(
      r.backfill.notes.reduce((n, x) => n + x.edits.length, 0),
      7,
    );
    // dry-run では予定した ID をメモリ上で使う（経費B の予定 ID が過去の行に付く予定になる）
    const lines = (await readText(`${notes}/${DATE}.md`)).split('\n');
    const expenseLine = lines.findIndex((l) => l.startsWith('- [ ] 経費B'));
    const expenseId = r.plan.find((p) => p.line === expenseLine)!.id;
    const expenseEdits = r.backfill.notes.flatMap((n) => n.edits.filter((e) => e.id === expenseId).map(() => n.date));
    assert.deepEqual(expenseEdits, ['2026-11-29', '2026-11-28', '2026-11-27', '2026-11-26']);
    assert.equal(r.backfill.duplicateSkipped, 1);
  } finally {
    await removeDir(dir);
  }
});

test('backfill: 過去の同じタスクの行に同じ ID が付き、ID 以外・サブ項目・Todo の範囲外・別のノートは変わらない', async () => {
  const { dir, v, store, notes, backup } = await setup();
  try {
    const before = await snapshot(notes);
    const r = await assignIdsWithBackfill(v, store, DATE, false);
    const after = await snapshot(notes);
    const today = after.get(`${DATE}.md`)!;
    const expense = todayId(today, '- [ ] 経費B');
    const gap = todayId(today, '- [ ] 間が空いた');

    // 書き換えたのは過去の 4 ファイル + 今日のノート。ほかは同じ
    const changed = [...after]
      .filter(([k, s]) => before.get(k) !== s)
      .map(([k]) => k)
      .sort();
    assert.deepEqual(changed, ['2026-11-26.md', '2026-11-27.md', '2026-11-28.md', '2026-11-29.md', `${DATE}.md`]);

    // 変わった行は ID を足しただけ。行数・末尾改行の有無も保つ
    for (const name of changed.filter((n) => n !== `${DATE}.md`)) {
      const a = after.get(name)!.split('\n');
      const b = before.get(name)!.split('\n');
      assert.equal(a.length, b.length);
      for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) assert.equal(stripTaskId(a[i]), b[i]);
    }
    assert.equal(after.get('2026-11-27.md')!.endsWith('\n'), false);

    const n29 = after.get('2026-11-29.md')!.split('\n');
    assert.equal(n29[4], `- [ ] 経費Bを精算する [due:: 2026-12-03] [id:: ${expense}] ^blk01`);
    assert.equal(n29[9], `- [ ] 間が空いたタスク [id:: ${gap}]`);
    assert.equal(n29[10], '- [x] 完了したタスク [id:: dnkx22]');
    // サブ項目と ## Habits の行は変わらない
    assert.equal(n29[5], '    - 資料Aを作る');
    assert.equal(n29[6], '    - 間が空いたタスク');
    assert.equal(n29[14], '- [ ] 経費Bを精算する');
    assert.equal(n29[15], '- [ ] 間が空いたタスク');
    // 本文を直す前の行も、ID の行から続くキーで同じ ID が付く
    assert.equal(after.get('2026-11-27.md')!.split('\n')[3], '- [ ] 資料Aの下書きを作る [id:: aaaaa2]');
    assert.equal(after.get('2026-11-27.md')!.split('\n')[4], `- [ ] 経費Bを精算する [id:: ${expense}] ^blk01`);
    // 今日のノートで同じ ID の 2 行目は遡らない
    assert.equal(n29[11], '- [ ] 重複IDのタスク（コピー）');

    // ノートごとにバックアップを 1 つ（今日のノート + 過去 4 件）
    const backups = await listDir(backup);
    assert.equal(backups.length, 5);
    for (const name of backups) {
      const date = name.slice(0, 10);
      assert.equal(await readText(`${backup}/${name}`), before.get(`${date}.md`));
    }
    assert.deepEqual(r.applied?.changedSkipped, []);
    assert.equal(r.applied?.written.length, 4);
  } finally {
    await removeDir(dir);
  }
});

test('backfill: 見つからないノートが 7 件続いたら止め、その先の同じ本文の行は変えない', async () => {
  const { dir, v, store, notes } = await setup();
  try {
    const before = await readText(`${notes}/2026-11-21.md`);
    await assignIdsWithBackfill(v, store, DATE, false);
    // 11-29 の後、11-28〜11-22 の 7 件に無いので止まる。11-21 の同じ本文の行は対象外
    assert.equal(await readText(`${notes}/2026-11-21.md`), before);
    // 今日より後のノートも対象外
    assert.equal(await readText(`${notes}/2026-12-01.md`), '# 2026-12-01\n\n## Todo\n- [ ] 経費Bを精算する\n');
  } finally {
    await removeDir(dir);
  }
});

test('backfill: 別の ID を持つ行と、今日の 2 つのタスクから別々の ID を書こうとした行は書かずに衝突として数える', async () => {
  const { dir, v, store, notes } = await setup();
  try {
    const r = await assignIdsWithBackfill(v, store, DATE, false);
    const today = await readText(`${notes}/${DATE}.md`);
    const other = todayId(today, '- [ ] 別IDの過去行');
    const [same1, same2] = today
      .split('\n')
      .filter((l) => l.startsWith('- [ ] 同じ本文'))
      .map((l) => taskIdOf(l)!);
    const expected = [
      { id: other, date: '2026-11-29' },
      { id: same1, date: '2026-11-29' },
      { id: same1, date: '2026-11-28' },
      { id: same2, date: '2026-11-29' },
      { id: same2, date: '2026-11-28' },
    ].sort((a, b) => a.id.localeCompare(b.id) || b.date.localeCompare(a.date));
    assert.deepEqual(r.backfill.conflicts, expected);
    const n29 = (await readText(`${notes}/2026-11-29.md`)).split('\n');
    assert.equal(n29[7], '- [ ] 同じ本文のタスク');
    assert.equal(n29[8], '- [ ] 別IDの過去行があるタスク [id:: zzzzz9]');
    assert.equal((await readText(`${notes}/2026-11-28.md`)).split('\n')[5], '- [ ] 同じ本文のタスク');
  } finally {
    await removeDir(dir);
  }
});

test('backfill: 2 回実行しても変わらない（冪等）。2 回目は書き込み 0 件', async () => {
  const { dir, v, store, notes, backup } = await setup();
  try {
    await assignIdsWithBackfill(v, store, DATE, false);
    const once = await snapshot(notes);
    const backups = (await listDir(backup)).length;
    const r2 = await assignIdsWithBackfill(v, store, DATE, false);
    assert.equal(r2.plan.length, 0);
    assert.deepEqual(r2.backfill.notes, []);
    assert.deepEqual(r2.applied?.written, []);
    assert.deepEqual(await snapshot(notes), once);
    assert.equal((await listDir(backup)).length, backups);
  } finally {
    await removeDir(dir);
  }
});

test('backfill: 計画の後に変更されたノートは飛ばして数え、ほかのノートは書く', async () => {
  const { dir, v, notes, backup } = await setup();
  try {
    const today = await v.readNote(DATE);
    const plan = await planBackfill(v, DATE, today.lines);
    // 今日のノートに ID のあるもの（資料A・完了したタスク）だけが対象: 11-29 と 11-27
    assert.deepEqual(
      plan.notes.map((n) => n.date),
      ['2026-11-29', '2026-11-27'],
    );
    const edited = `${await readText(`${notes}/2026-11-29.md`)}- [ ] Obsidian で足した行\n`;
    await writeText(`${notes}/2026-11-29.md`, edited);
    const r = await applyBackfill(v, plan);
    assert.deepEqual(r.changedSkipped, ['2026-11-29']);
    assert.deepEqual(
      r.written.map((n) => n.date),
      ['2026-11-27'],
    );
    assert.equal(await readText(`${notes}/2026-11-29.md`), edited);
    assert.equal(taskIdOf((await readText(`${notes}/2026-11-27.md`)).split('\n')[3]), 'aaaaa2');
    assert.deepEqual(
      (await listDir(backup)).map((n) => n.slice(0, 10)),
      ['2026-11-27'],
    );
  } finally {
    await removeDir(dir);
  }
});

test('backfill: CRLF のノートにも ID を書き、CRLF を保つ（ID は \\r の前に入る）', async () => {
  const { dir, v, store, notes } = await setup();
  try {
    const crlf = '# 2026-11-26\r\n\r\n## Todo\r\n- [ ] 経費Bを精算する\r\n';
    await writeText(`${notes}/2026-11-26.md`, crlf);
    const r = await assignIdsWithBackfill(v, store, DATE, false);
    assert.ok(r.applied!.written.some((n) => n.date === '2026-11-26'));
    const id = todayId(await readText(`${notes}/${DATE}.md`), '- [ ] 経費Bを精算する');
    assert.equal(
      await readText(`${notes}/2026-11-26.md`),
      crlf.replace('経費Bを精算する', `経費Bを精算する [id:: ${id}]`),
    );
  } finally {
    await removeDir(dir);
  }
});

test('formatBackfill: 出力は ID・日付・件数だけで、本文を含まない（dry-run と本実行）', async () => {
  const { dir, v, store, notes, backup } = await setup();
  try {
    const bodies = new Set<string>();
    for (const text of (await snapshot(notes)).values()) {
      for (const l of text.split('\n')) {
        const body = l
          .replace(/^\s*- (\[.\] )?/, '')
          .replace(/\[(due|id)::[^\]]*\]|\^\w+/g, '')
          .trim();
        if (body && !l.startsWith('#')) bodies.add(body);
      }
    }
    assert.ok(bodies.size > 5);
    const dry = await assignIdsWithBackfill(v, store, DATE, true);
    const real = await assignIdsWithBackfill(v, store, DATE, false);
    for (const [r, label] of [
      [dry, 'dry'],
      [real, 'real'],
    ] as const) {
      const out = formatBackfill(r.backfill, r.applied, backup).join('\n');
      for (const b of bodies) assert.equal(out.includes(b), false, `${label}: 本文が出ている`);
      // 本文の一部（4 文字の連続した部分）も出ていない
      for (const b of bodies)
        for (let i = 0; i + 4 <= b.length; i++) assert.equal(out.includes(b.slice(i, i + 4)), false);
    }
    const out = formatBackfill(real.backfill, real.applied, backup);
    assert.ok(out.includes('書き換えた: 4 ファイル / 7 行'));
    assert.ok(out.includes('衝突（書かない）: 5 件'));
    assert.ok(out.includes('変更されていたため飛ばした: 0 件'));
    assert.ok(out.includes(`バックアップ: ${backup}`));
    assert.ok(out.includes('  aaaaa2: 1 件 2026-11-27〜2026-11-27'));
  } finally {
    await removeDir(dir);
  }
});

test('backfill: 今日のノートの書き込みが失敗したら、過去のノートには触らずに止まる', async () => {
  const { dir, vault, backup, store, notes } = await setup();
  try {
    class FailingVault extends Vault {
      override async applyTaskIds(): Promise<void> {
        throw new ConflictError('ノートが外部で変更されています');
      }
    }
    const before = await snapshot(notes);
    await assert.rejects(assignIdsWithBackfill(new FailingVault(vault, backup), store, DATE, false), ConflictError);
    assert.deepEqual(await snapshot(notes), before);
    assert.deepEqual(await listDir(backup).catch(() => []), []);
  } finally {
    await removeDir(dir);
  }
});

test('backfill: 今日のノートが CRLF でも LF と同じ行に ID を付け、CRLF のまま書く', async () => {
  const lf = await setup();
  const crlf = await setup();
  try {
    const path = `${crlf.notes}/${DATE}.md`;
    const original = await readText(path);
    await writeText(path, original.replaceAll('\n', '\r\n'));
    const a = await assignIdsWithBackfill(lf.v, lf.store, DATE, false);
    const b = await assignIdsWithBackfill(crlf.v, crlf.store, DATE, false);
    assert.deepEqual(
      b.plan.map((p) => p.line),
      a.plan.map((p) => p.line),
    );
    assert.deepEqual(
      b.applied!.written.map((n) => n.date),
      a.applied!.written.map((n) => n.date),
    );
    const text = await readText(path);
    assert.equal(text.includes('\r\r'), false);
    assert.equal((text.match(/\r\n/g) ?? []).length, (text.match(/\n/g) ?? []).length);
    const stripped = b.plan.reduce((t, p) => t.replace(` [id:: ${p.id}]`, ''), text);
    assert.equal(stripped, original.replaceAll('\n', '\r\n'));
  } finally {
    await removeDir(lf.dir);
    await removeDir(crlf.dir);
  }
});

test('backfill: 足す ID がそのノートのほかの場所（サブ項目など）にあれば、書かずに衝突として数える', async () => {
  const { dir, v, store, notes } = await setup();
  try {
    const path = `${notes}/2026-11-27.md`;
    const text = (await readText(path)).replace(
      '- [ ] 資料Aの下書きを作る',
      '- [ ] 資料Aの下書きを作る\n    - メモ [id:: aaaaa2]',
    );
    await writeText(path, text);
    const r = await assignIdsWithBackfill(v, store, DATE, false);
    assert.ok(r.backfill.conflicts.some((c) => c.id === 'aaaaa2' && c.date === '2026-11-27'));
    const lines = (await readText(path)).split('\n');
    assert.equal(lines[3], '- [ ] 資料Aの下書きを作る');
    // 同じノートのほかのタスク（経費B）は書く
    assert.notEqual(taskIdOf(lines[5]), null);
  } finally {
    await removeDir(dir);
  }
});

test('rewriteTaskLines: サブ項目・Todo の範囲外・元の行と違う・改行を含む編集は InvalidInputError で何も書かない', async () => {
  const { dir, v, notes, backup } = await setup();
  try {
    const d = '2026-11-29';
    const content = await readText(`${notes}/${d}.md`);
    const lines = content.split('\n');
    const bad = [
      { line: 5, original: lines[5], next: `${lines[5]} [id:: x]` }, // サブ項目
      { line: 14, original: lines[14], next: `${lines[14]} [id:: x]` }, // ## Habits の下
      { line: 4, original: '- [ ] 違う行', next: '- [ ] 違う行 [id:: x]' },
      { line: 4, original: lines[4], next: `${lines[4]}\n- [ ] 足した行` },
    ];
    for (const e of bad) await assert.rejects(v.rewriteTaskLines(d, content, [e]), InvalidInputError);
    assert.equal(await readText(`${notes}/${d}.md`), content);
    assert.deepEqual(await listDir(backup).catch(() => []), []);
  } finally {
    await removeDir(dir);
  }
});
