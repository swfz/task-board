import assert from 'node:assert/strict';
import { test } from 'node:test';
import { InvalidInputError } from './todo.ts';
import { ConflictError, reorderLines, Vault } from './vault.ts';
import { listDir, makeFixture, readText, removeDir, statPath, writeText } from './testutil.ts';

const setup = async () => {
  const f = await makeFixture();
  return { ...f, vault: new Vault(f.vault, f.backup), root: f.vault };
};

test('listDates / findLatest: YYYY-MM-DD.md だけを拾い、今日以前で Todo のある最新を選ぶ', async () => {
  const { dir, vault } = await setup();
  try {
    assert.deepEqual(await vault.listDates(), [
      '2026-11-20',
      '2026-11-21',
      '2026-11-22',
      '2026-11-23',
      '2026-11-24',
      '2026-11-25',
      '2026-11-26',
      '2026-11-27',
      '2026-11-28',
      '2026-11-30',
      '2099-12-31',
    ]);
    // 11-30 は Todo が空、2099-12-31 は未来なので 11-28（未来のノートは、テストを実行する日によらず未来になるよう先の日付にしている）
    assert.deepEqual(await vault.findLatest('2026-11-30'), '2026-11-28');
    assert.deepEqual(await vault.findLatest('2026-11-27'), '2026-11-27');
    assert.deepEqual(await vault.findLatest('2026-11-01'), null);
  } finally {
    await removeDir(dir);
  }
});

test('replaceLine: 対象の 1 行だけを書き換え、末尾改行を保ち、バックアップを取る', async () => {
  const { dir, vault, root, backup } = await setup();
  try {
    const path = `${root}/daily_note/2026-11-28.md`;
    const before = await readText(path);
    const lines = before.split('\n');
    const n = lines.indexOf('- [ ] 買い物リストを作る #home');
    await vault.replaceLine('2026-11-28', n, lines[n], '- [x] 買い物リストを作る #home');
    const after = await readText(path);
    const expected = [...lines];
    expected[n] = '- [x] 買い物リストを作る #home';
    assert.deepEqual(after, expected.join('\n'));
    assert.deepEqual(after.endsWith('\n'), true);
    const backups = await listDir(backup);
    assert.deepEqual(backups.length, 1);
    assert.deepEqual(/^2026-11-28\.\d{14}\.md$/.test(backups[0]), true);
    assert.deepEqual(await readText(`${backup}/${backups[0]}`), before);
  } finally {
    await removeDir(dir);
  }
});

test('replaceLine: 末尾改行が無いファイルもそのまま', async () => {
  const { dir, vault, root } = await setup();
  try {
    const path = `${root}/daily_note/2026-11-28.md`;
    await writeText(path, '## Todo\n- [ ] a');
    await vault.replaceLine('2026-11-28', 1, '- [ ] a', '- [x] a');
    assert.deepEqual(await readText(path), '## Todo\n- [x] a');
  } finally {
    await removeDir(dir);
  }
});

test('replaceLine: 行が外部で変わっていたら ConflictError（409）で書き込まない', async () => {
  const { dir, vault, root, backup } = await setup();
  try {
    const path = `${root}/daily_note/2026-11-28.md`;
    const lines = (await readText(path)).split('\n');
    const n = lines.indexOf('- [ ] 買い物リストを作る #home');
    // 外部で行を書き換える
    const edited = [...lines];
    edited[n] = '- [ ] 買い物リストを作る #home #urgent';
    await writeText(path, edited.join('\n'));
    await assert.rejects(
      () => vault.replaceLine('2026-11-28', n, lines[n], '- [x] 買い物リストを作る #home'),
      ConflictError,
    );
    // 行がずれた場合も同じ
    await assert.rejects(() => vault.replaceLine('2026-11-28', n + 1, lines[n], 'x'), ConflictError);
    await assert.rejects(() => vault.replaceLine('2026-11-28', 9999, lines[n], 'x'), ConflictError);
    assert.deepEqual(await readText(path), edited.join('\n'));
    // バックアップも作らない
    await assert.rejects(() => statPath(backup), { code: 'ENOENT' });
  } finally {
    await removeDir(dir);
  }
});

test('insertTask: carry-todos と同じ位置（リスト末尾）に追加する', async () => {
  const { dir, vault, root } = await setup();
  try {
    const at = await vault.insertTask('2026-11-28', '- [ ] 新しいタスク');
    const lines = (await readText(`${root}/daily_note/2026-11-28.md`)).split('\n');
    assert.deepEqual(lines[at], '- [ ] 新しいタスク');
    assert.deepEqual(lines[at - 1], '- [/] 進行中のタスク');
    // Todo が空のノートは見出しの直後
    const at2 = await vault.insertTask('2026-11-30', '- [ ] 空のノートへ');
    const lines2 = (await readText(`${root}/daily_note/2026-11-30.md`)).split('\n');
    assert.deepEqual(lines2[at2 - 1], '## Todo');
  } finally {
    await removeDir(dir);
  }
});

test('safePath: Vault の外やドットディレクトリへは出られない', async () => {
  const { dir, vault } = await setup();
  try {
    assert.deepEqual(vault.safePath('../etc/passwd'), null);
    assert.deepEqual(vault.safePath('work/../../x.md'), null);
    assert.deepEqual(vault.safePath('/etc/passwd')?.startsWith(`${dir}/vault/`), true);
    assert.deepEqual(vault.safePath('.obsidian/plugins/x/data.json'), null);
    assert.deepEqual(vault.safePath('work/tasks/資料作成.md'), `${dir}/vault/work/tasks/資料作成.md`);
    await assert.rejects(() => vault.readVaultNote('../contexts/aaaaaaaaaaa1.md'));
  } finally {
    await removeDir(dir);
  }
});

test('resolveLink: パス指定・.md 付き・ファイル名だけ・alias/heading 付きに対応し、typo は null', async () => {
  const { dir, vault } = await setup();
  try {
    assert.deepEqual(await vault.resolveLink('work/tasks/資料作成'), 'work/tasks/資料作成.md');
    assert.deepEqual(await vault.resolveLink('work/tasks/資料作成.md'), 'work/tasks/資料作成.md');
    assert.deepEqual(await vault.resolveLink('work/tasks/週次レビュー|レビュー'), 'work/tasks/週次レビュー.md');
    assert.deepEqual(await vault.resolveLink('読書メモ#見出し'), 'notes/読書メモ.md');
    assert.deepEqual(await vault.resolveLink('work/tasksk/存在しない'), null);
    assert.deepEqual(await vault.resolveLink('../../etc/passwd'), null);
  } finally {
    await removeDir(dir);
  }
});

test('backup: 同じ秒に続けて書いてもバックアップを上書きしない', async () => {
  const { dir, vault, backup } = await setup();
  try {
    await vault.insertTask('2026-11-28', '- [ ] 1 回目');
    await vault.insertTask('2026-11-28', '- [ ] 2 回目');
    await vault.insertTask('2026-11-28', '- [ ] 3 回目');
    const names = (await listDir(backup)).sort();
    assert.equal(names.length, 3);
    const contents = await Promise.all(names.map((n) => readText(`${backup}/${n}`)));
    // 1 回目のバックアップ（元の内容）が残っている
    assert.equal(contents.filter((c) => !c.includes('回目')).length, 1);
  } finally {
    await removeDir(dir);
  }
});

test('deleteTask: タスク行とサブ項目だけを消し、前後の行と末尾改行を保つ', async () => {
  const { dir, vault, root, backup } = await setup();
  try {
    const path = `${root}/daily_note/2026-11-28.md`;
    const before = await readText(path);
    const lines = before.split('\n');
    const n = lines.findIndex((l) => l.startsWith('- [ ] 資料を作る'));
    await vault.deleteTask('2026-11-28', n, lines[n], ['    - 目次だけ先に決める', '    - 図は後回し']);
    const expected = [...lines];
    expected.splice(n, 3);
    assert.deepEqual(await readText(path), expected.join('\n'));
    assert.deepEqual((await listDir(backup)).length, 1);
  } finally {
    await removeDir(dir);
  }
});

test('deleteTask: 地の文の後のインデント行はサブ項目として消さない', async () => {
  const { dir, vault, root } = await setup();
  try {
    const path = `${root}/daily_note/2026-11-28.md`;
    const lines = (await readText(path)).split('\n');
    const n = lines.findIndex((l) => l.startsWith('- [ ] 小見出しの下のタスク'));
    await vault.deleteTask('2026-11-28', n, lines[n], []);
    const after = (await readText(path)).split('\n');
    assert.deepEqual(after.length, lines.length - 1);
    assert.deepEqual(after.includes('    - 地の文の後のインデント行（どのブロックにも入らない）'), true);
  } finally {
    await removeDir(dir);
  }
});

test('deleteTask: 行が外部で変わっていたら ConflictError にして何も書かない', async () => {
  const { dir, vault, root, backup } = await setup();
  try {
    const path = `${root}/daily_note/2026-11-28.md`;
    const before = await readText(path);
    const lines = before.split('\n');
    const n = lines.indexOf('- [ ] 買い物リストを作る #home');
    await assert.rejects(vault.deleteTask('2026-11-28', n, '- [ ] 別の本文', []), ConflictError);
    assert.deepEqual(await readText(path), before);
    assert.deepEqual(await listDir(backup).catch(() => []), []);
  } finally {
    await removeDir(dir);
  }
});

test('deleteTask: サブ項目が画面で見た内容から増えていたら ConflictError にして何も書かない', async () => {
  const { dir, vault, root } = await setup();
  try {
    const path = `${root}/daily_note/2026-11-28.md`;
    const before = await readText(path);
    const lines = before.split('\n');
    const n = lines.findIndex((l) => l.startsWith('- [ ] 資料を作る'));
    await assert.rejects(vault.deleteTask('2026-11-28', n, lines[n], ['    - 目次だけ先に決める']), ConflictError);
    assert.deepEqual(await readText(path), before);
  } finally {
    await removeDir(dir);
  }
});

// moveTask: 画面で見たブロックを組み立てるヘルパー
const ref = (lines: string[], prefix: string) => {
  const line = lines.findIndex((l) => l.startsWith(prefix));
  const children: string[] = [];
  for (let i = line + 1; i < lines.length && (/^[ \t]/.test(lines[i]) || lines[i].trim() === ''); i++) {
    if (lines[i].trim() !== '') children.push(lines[i]);
  }
  return { line, original: lines[line], children };
};

test('moveTask: サブ項目ごと隣のブロックと入れ替え、末尾改行を保ち、バックアップを取る', async () => {
  const { dir, vault, root, backup } = await setup();
  try {
    const path = `${root}/daily_note/2026-11-28.md`;
    const before = await readText(path);
    const lines = before.split('\n');
    const a = ref(lines, '- [ ] 資料を作る');
    const b = ref(lines, '- [ ] 週次レビューの準備');
    await vault.moveTask('2026-11-28', 'down', a, b);
    const expected = [...lines];
    expected.splice(a.line, 4, b.original, a.original, ...a.children);
    const after = await readText(path);
    assert.deepEqual(after, expected.join('\n'));
    assert.deepEqual(after.endsWith('\n'), true);
    assert.deepEqual((await listDir(backup)).length, 1);
    // 上へ戻すと元どおり
    const l2 = after.split('\n');
    await vault.moveTask('2026-11-28', 'up', ref(l2, '- [ ] 資料を作る'), ref(l2, '- [ ] 週次レビューの準備'));
    assert.deepEqual(await readText(path), before);
  } finally {
    await removeDir(dir);
  }
});

test('moveTask: 間の空行・小見出し・地の文・どのブロックにも入らないインデント行は元の位置に残る', async () => {
  const { dir, vault, root } = await setup();
  try {
    const path = `${root}/daily_note/2026-11-28.md`;
    const lines = (await readText(path)).split('\n');
    // 「買い物リストを作る」と、空行・### 小見出しを挟んだ「小見出しの下のタスク」は todoBlocks 上で隣り合う
    const a = ref(lines, '- [ ] 買い物リストを作る');
    const b = ref(lines, '- [ ] 小見出しの下のタスク');
    await vault.moveTask('2026-11-28', 'down', a, b);
    const after = (await readText(path)).split('\n');
    const expected = [...lines];
    expected[a.line] = b.original;
    expected[b.line] = a.original;
    assert.deepEqual(after, expected);
    // 「小見出しの下のタスク」と「進行中のタスク」の間には地の文とインデント行がある
    const c = ref(after, '- [ ] 買い物リストを作る');
    const d = ref(after, '- [/] 進行中のタスク');
    assert.deepEqual(c.children, []);
    await vault.moveTask('2026-11-28', 'down', c, d);
    const after2 = (await readText(path)).split('\n');
    const expected2 = [...after];
    expected2[c.line] = d.original;
    expected2[d.line] = c.original;
    assert.deepEqual(after2, expected2);
    assert.deepEqual(after2[c.line + 1], 'メモの地の文');
    assert.deepEqual(after2[c.line + 2], '    - 地の文の後のインデント行（どのブロックにも入らない）');
  } finally {
    await removeDir(dir);
  }
});

test('moveTask: 先頭の「上へ」と末尾の「下へ」は InvalidInputError（400）', async () => {
  const { dir, vault, root, backup } = await setup();
  try {
    const path = `${root}/daily_note/2026-11-28.md`;
    const before = await readText(path);
    const lines = before.split('\n');
    const first = ref(lines, '- [ ] 資料を作る');
    const last = ref(lines, '- [/] 進行中のタスク');
    await assert.rejects(vault.moveTask('2026-11-28', 'up', first, last), InvalidInputError);
    await assert.rejects(vault.moveTask('2026-11-28', 'down', last, first), InvalidInputError);
    assert.deepEqual(await readText(path), before);
    await assert.rejects(() => statPath(backup), { code: 'ENOENT' });
  } finally {
    await removeDir(dir);
  }
});

test('moveTask: 隣が外部で変わっていた・隣り合っていない・サブ項目が増えていたら ConflictError（409）', async () => {
  const { dir, vault, root, backup } = await setup();
  try {
    const path = `${root}/daily_note/2026-11-28.md`;
    const lines = (await readText(path)).split('\n');
    const a = ref(lines, '- [ ] 資料を作る');
    const b = ref(lines, '- [ ] 週次レビューの準備');
    // 隣の行が外部で変わった
    const edited = [...lines];
    edited[b.line] = '- [ ] 週次レビューの準備（変更）';
    await writeText(path, edited.join('\n'));
    await assert.rejects(vault.moveTask('2026-11-28', 'down', a, b), ConflictError);
    await writeText(path, lines.join('\n'));
    // 隣り合っていない
    await assert.rejects(vault.moveTask('2026-11-28', 'down', a, ref(lines, '- [ ] 本を読む')), ConflictError);
    // 動かすタスクのサブ項目が外部で増えた
    const grown = [...lines];
    grown.splice(a.line + 1, 0, '    - 外部で足したサブ項目');
    await writeText(path, grown.join('\n'));
    await assert.rejects(vault.moveTask('2026-11-28', 'down', a, { ...b, line: b.line + 1 }), ConflictError);
    // 隣のサブ項目が外部で増えた
    const l3 = [...lines];
    l3.splice(b.line + 1, 0, '    - 隣に足したサブ項目');
    await writeText(path, l3.join('\n'));
    await assert.rejects(vault.moveTask('2026-11-28', 'down', a, b), ConflictError);
    assert.deepEqual(await readText(path), l3.join('\n'));
    await assert.rejects(() => statPath(backup), { code: 'ENOENT' });
  } finally {
    await removeDir(dir);
  }
});

// reorderTasks: 画面で見ていた全ブロックを組み立てる
const allBlocks = (lines: string[]) => {
  const out: { line: number; original: string; children: string[] }[] = [];
  let inTodo = false;
  let cur: { line: number; original: string; children: string[] } | null = null;
  lines.forEach((l, i) => {
    if (l === '## Todo') {
      inTodo = true;
      return;
    }
    if (!inTodo) return;
    if (/^#{1,2} /.test(l)) {
      inTodo = false;
      return;
    }
    if (l.startsWith('- [')) {
      cur = { line: i, original: l, children: [] };
      out.push(cur);
    } else if (/^[ \t]/.test(l) && l.trim() !== '') cur?.children.push(l);
    else if (l.trim() !== '') cur = null;
  });
  return out;
};

/** from 番目のブロックを before 番目の前（null なら末尾）へ動かす並び。画面の DnD と同じ変換 */
const moveOrder = (n: number, from: number, before: number | null): number[] => {
  const rest = [...Array(n).keys()].filter((i) => i !== from);
  const at = before === null ? rest.length : rest.indexOf(before);
  rest.splice(at, 0, from);
  return rest;
};

test('reorderTasks: サブ項目ごと末尾へ動かし、ブロックの外の行は元の位置に残し、末尾改行とバックアップを保つ', async () => {
  const { dir, vault, root, backup } = await setup();
  try {
    const path = `${root}/daily_note/2026-11-28.md`;
    const before = await readText(path);
    const lines = before.split('\n');
    const blocks = allBlocks(lines);
    assert.equal(blocks.length, 8);
    // 先頭（サブ項目 2 行つき）を末尾へ
    await vault.reorderTasks('2026-11-28', blocks, moveOrder(8, 0, null));
    const after = await readText(path);
    assert.equal(after.endsWith('\n'), true);
    const a = after.split('\n');
    const todo = a.slice(a.indexOf('## Todo') + 1, a.indexOf('## Habits'));
    assert.deepEqual(todo, [
      '- [ ] 週次レビューの準備 [[work/tasks/週次レビュー|レビュー]] #review [due:: 2026-12-03]',
      '- [ ] 本を読む [[読書メモ]] [due:: 2026-12-20]',
      '- [ ] 存在しないリンクのタスク [[work/tasksk/存在しない]]',
      '- [x] 植物に水をやる',
      '- [ ] 買い物リストを作る #home',
      '- [ ] 小見出しの下のタスク [due:: 2026-11-30]',
      '',
      '### 小見出し（範囲は終わらない）',
      '- [/] 進行中のタスク',
      'メモの地の文',
      '    - 地の文の後のインデント行（どのブロックにも入らない）',
      '- [ ] 資料を作る（定例） [[work/tasks/資料作成]] [due:: 2026-11-26] ^e41560',
      '    - 目次だけ先に決める',
      '    - 図は後回し',
      '',
    ]);
    // Todo の外は変わらない
    assert.deepEqual(a.slice(0, a.indexOf('## Todo')), lines.slice(0, lines.indexOf('## Todo')));
    assert.deepEqual(a.slice(a.indexOf('## Habits')), lines.slice(lines.indexOf('## Habits')));
    assert.equal((await listDir(backup)).length, 1);
    assert.equal(await readText(`${backup}/${(await listDir(backup))[0]}`), before);
    // 末尾から先頭へ戻すと元どおり
    await vault.reorderTasks('2026-11-28', allBlocks(a), moveOrder(8, 7, 0));
    assert.equal(await readText(path), before);
  } finally {
    await removeDir(dir);
  }
});

test('reorderTasks: 下から上へ、上から下へ、任意の位置へ動かせる', async () => {
  const { dir, vault, root } = await setup();
  try {
    const path = `${root}/daily_note/2026-11-28.md`;
    const keyOrder = async () => allBlocks((await readText(path)).split('\n')).map((b) => b.original.slice(6, 12));
    const initial = await keyOrder();
    // 6 番目（小見出しの下）を 1 番目の前へ
    await vault.reorderTasks('2026-11-28', allBlocks((await readText(path)).split('\n')), moveOrder(8, 6, 1));
    assert.deepEqual(
      await keyOrder(),
      [0, 6, 1, 2, 3, 4, 5, 7].map((i) => initial[i]),
    );
    // サブ項目つきの先頭を 4 番目（植物）の前へ
    await vault.reorderTasks('2026-11-28', allBlocks((await readText(path)).split('\n')), moveOrder(8, 0, 4));
    assert.deepEqual(
      await keyOrder(),
      [6, 1, 2, 0, 3, 4, 5, 7].map((i) => initial[i]),
    );
    const l = (await readText(path)).split('\n');
    const i = l.findIndex((x) => x.startsWith('- [ ] 資料を作る'));
    assert.deepEqual(l.slice(i + 1, i + 3), ['    - 目次だけ先に決める', '    - 図は後回し']);
  } finally {
    await removeDir(dir);
  }
});

test('reorderTasks: 末尾改行の無いファイル・サブ項目の間の空行もそのまま', async () => {
  const { dir, vault, root } = await setup();
  try {
    const path = `${root}/daily_note/2026-11-28.md`;
    await writeText(path, '## Todo\n- [ ] a\n    - a1\n\n    - a2\n\n- [ ] b\n- [ ] c');
    const blocks = allBlocks((await readText(path)).split('\n'));
    assert.deepEqual(blocks[0].children, ['    - a1', '    - a2']);
    await vault.reorderTasks('2026-11-28', blocks, [2, 0, 1]);
    // スロット 0（a とサブ項目）に c、ブロックの外の空行はそのまま、スロット 1 に a、スロット 2 に b
    assert.equal(await readText(path), '## Todo\n- [ ] c\n\n- [ ] a\n    - a1\n\n    - a2\n- [ ] b');
  } finally {
    await removeDir(dir);
  }
});

test('reorderTasks: 1 ブロックでも外部で変わっていたら ConflictError（409）で何も書かない', async () => {
  const { dir, vault, root, backup } = await setup();
  try {
    const path = `${root}/daily_note/2026-11-28.md`;
    const lines = (await readText(path)).split('\n');
    const blocks = allBlocks(lines);
    const order = moveOrder(8, 0, null);
    const cases: string[][] = [];
    // 末尾のタスクの本文が変わった
    cases.push(lines.map((l) => (l === '- [/] 進行中のタスク' ? '- [/] 進行中のタスク（変更）' : l)));
    // サブ項目が増えた
    const grown = [...lines];
    grown.splice(blocks[1].line + 1, 0, '    - 外部で足したサブ項目');
    cases.push(grown);
    // タスクが増えた（件数が違う）
    const added = [...lines];
    added.splice(blocks[7].line + 1, 0, '- [ ] 外部で足したタスク');
    cases.push(added);
    // 行がずれた（上に空行が入った）
    const shifted = [...lines];
    shifted.splice(lines.indexOf('## Todo'), 0, '');
    cases.push(shifted);
    for (const c of cases) {
      await writeText(path, c.join('\n'));
      await assert.rejects(vault.reorderTasks('2026-11-28', blocks, order), ConflictError);
      assert.equal(await readText(path), c.join('\n'));
    }
    // 画面側が古い（サブ項目を 1 つ見落としている）
    await writeText(path, lines.join('\n'));
    const stale = blocks.map((b, i) => (i === 0 ? { ...b, children: b.children.slice(0, 1) } : b));
    await assert.rejects(vault.reorderTasks('2026-11-28', stale, order), ConflictError);
    await assert.rejects(() => statPath(backup), { code: 'ENOENT' });
  } finally {
    await removeDir(dir);
  }
});

test('reorderTasks: 0..n-1 の並べ替えでない order は InvalidInputError（400）', async () => {
  const { dir, vault, root, backup } = await setup();
  try {
    const path = `${root}/daily_note/2026-11-28.md`;
    const before = await readText(path);
    const blocks = allBlocks(before.split('\n'));
    for (const order of [
      [0, 1, 2, 3, 4, 5, 6],
      [0, 1, 2, 3, 4, 5, 6, 7, 0],
      [0, 0, 2, 3, 4, 5, 6, 7],
      [0, 1, 2, 3, 4, 5, 6, 8],
      [-1, 1, 2, 3, 4, 5, 6, 7],
      [0.5, 1, 2, 3, 4, 5, 6, 7],
      ['0', 1, 2, 3, 4, 5, 6, 7] as unknown as number[],
    ]) {
      await assert.rejects(vault.reorderTasks('2026-11-28', blocks, order), InvalidInputError);
    }
    assert.equal(await readText(path), before);
    await assert.rejects(() => statPath(backup), { code: 'ENOENT' });
  } finally {
    await removeDir(dir);
  }
});

test('reorderTasks: 並びが変わらなければ何も書かず、バックアップも取らない', async () => {
  const { dir, vault, root, backup } = await setup();
  try {
    const path = `${root}/daily_note/2026-11-28.md`;
    const before = await readText(path);
    await vault.reorderTasks('2026-11-28', allBlocks(before.split('\n')), [0, 1, 2, 3, 4, 5, 6, 7]);
    assert.equal(await readText(path), before);
    // 同じ内容のブロックどうしの入れ替えも、結果が同じなので書かない
    await writeText(path, '## Todo\n- [ ] 同じ\n- [ ] 同じ\n');
    const dup = await readText(path);
    const m2 = (await statPath(path)).mtimeMs;
    await vault.reorderTasks('2026-11-28', allBlocks(dup.split('\n')), [1, 0]);
    assert.equal(await readText(path), dup);
    assert.equal((await statPath(path)).mtimeMs, m2);
    await assert.rejects(() => statPath(backup), { code: 'ENOENT' });
  } finally {
    await removeDir(dir);
  }
});

test('reorderLines: ブロックが無ければそのまま', () => {
  assert.deepEqual(reorderLines(['# x', '## Todo', 'text'], []), ['# x', '## Todo', 'text']);
  assert.deepEqual(reorderLines(['# x'], []), ['# x']);
});

// deleteTasks: 複数選択のまとめて削除。期待値は lines から [start, end) の範囲を後ろから消したもの
const without = (lines: string[], spans: [number, number][]): string[] => {
  const out = [...lines];
  for (const [s, e] of [...spans].sort((a, b) => b[0] - a[0])) out.splice(s, e - s);
  return out;
};
const spanOf = (r: { line: number; children: string[] }): [number, number] => [r.line, r.line + 1 + r.children.length];
const KEEP = [
  '',
  '### 小見出し（範囲は終わらない）',
  'メモの地の文',
  '    - 地の文の後のインデント行（どのブロックにも入らない）',
];

test('deleteTasks: 離れた 3 ブロックをサブ項目ごと 1 回で消し、間の行と末尾改行を保ち、バックアップは 1 つ', async () => {
  const { dir, vault, root, backup } = await setup();
  try {
    const path = `${root}/daily_note/2026-11-28.md`;
    const before = await readText(path);
    const lines = before.split('\n');
    const a = ref(lines, '- [ ] 資料を作る');
    const b = ref(lines, '- [ ] 買い物リストを作る');
    const c = ref(lines, '- [/] 進行中のタスク');
    assert.deepEqual(a.children.length, 2);
    // 渡す順は行番号の順でなくてよい
    await vault.deleteTasks('2026-11-28', [b, c, a]);
    const after = await readText(path);
    assert.deepEqual(after, without(lines, [spanOf(a), spanOf(b), spanOf(c)]).join('\n'));
    assert.deepEqual(after.endsWith('\n'), true);
    // 間の空行・小見出し・地の文・どのブロックにも入らないインデント行は残る
    const l = after.split('\n');
    const h = l.indexOf(KEEP[1]);
    assert.deepEqual(l.slice(h - 1, h + 4), [
      KEEP[0],
      KEEP[1],
      '- [ ] 小見出しの下のタスク [due:: 2026-11-30]',
      KEEP[2],
      KEEP[3],
    ]);
    assert.deepEqual(l[h + 4], '');
    assert.deepEqual(l[h + 5], '## Habits');
    assert.deepEqual((await listDir(backup)).length, 1);
    // バックアップは消す前の内容
    assert.deepEqual(await readText(`${backup}/${(await listDir(backup))[0]}`), before);
  } finally {
    await removeDir(dir);
  }
});

test('deleteTasks: 隣り合ったブロック・空行と小見出しを挟んだブロックを消しても、間の空行・小見出し・地の文は残る', async () => {
  const { dir, vault, root, backup } = await setup();
  try {
    const path = `${root}/daily_note/2026-11-28.md`;
    const lines = (await readText(path)).split('\n');
    const adj = ['- [ ] 週次レビューの準備', '- [ ] 本を読む', '- [ ] 存在しないリンクのタスク'].map((p) =>
      ref(lines, p),
    );
    await vault.deleteTasks('2026-11-28', adj);
    const l1 = (await readText(path)).split('\n');
    assert.deepEqual(l1, without(lines, adj.map(spanOf)));
    // 買い物リスト（空行・### 小見出しの直前）と小見出しの下のタスク（地の文の直前）は todoBlocks 上で隣り合う
    const b = ref(l1, '- [ ] 買い物リストを作る');
    const c = ref(l1, '- [ ] 小見出しの下のタスク');
    await vault.deleteTasks('2026-11-28', [c, b]);
    const l2 = (await readText(path)).split('\n');
    assert.deepEqual(l2, without(l1, [spanOf(b), spanOf(c)]));
    const h = l2.indexOf(KEEP[1]);
    assert.deepEqual(l2.slice(h - 2, h + 4), ['- [x] 植物に水をやる', ...KEEP, '- [/] 進行中のタスク']);
    assert.deepEqual((await listDir(backup)).length, 2);
  } finally {
    await removeDir(dir);
  }
});

test('deleteTasks: 1 ブロックでも行・サブ項目が変わっていたら ConflictError（409）で何も書かない', async () => {
  const { dir, vault, root, backup } = await setup();
  try {
    const path = `${root}/daily_note/2026-11-28.md`;
    const before = await readText(path);
    const lines = before.split('\n');
    const a = ref(lines, '- [ ] 資料を作る');
    const b = ref(lines, '- [ ] 買い物リストを作る');
    const cases = [
      [a, { ...b, original: '- [ ] 別の本文' }],
      // サブ項目が画面で見た内容から増えていた
      [{ ...a, children: a.children.slice(1) }, b],
      // 行番号がずれた
      [a, { ...b, line: b.line + 1 }],
      // タスク行でない行・`## Todo` の外のタスク行
      [a, { line: 0, original: lines[0], children: [] }],
      [a, ref(lines, '- [ ] 散歩')],
    ];
    for (const blocks of cases) await assert.rejects(vault.deleteTasks('2026-11-28', blocks), ConflictError);
    assert.deepEqual(await readText(path), before);
    // ファイルが外部で書き換わった後に、前の内容で消そうとしても同じ（1 つだけ変わっていても、ほかも消さない）
    const edited = before.replace('- [ ] 買い物リストを作る #home', '- [x] 買い物リストを作る #home');
    await writeText(path, edited);
    await assert.rejects(vault.deleteTasks('2026-11-28', [a, b]), ConflictError);
    assert.deepEqual(await readText(path), edited);
    assert.deepEqual(await listDir(backup).catch(() => []), []);
  } finally {
    await removeDir(dir);
  }
});

test('deleteTasks: 空・重複・ノートのブロック数より多い指定は InvalidInputError（400）で何も書かない', async () => {
  const { dir, vault, root, backup } = await setup();
  try {
    const path = `${root}/daily_note/2026-11-28.md`;
    const before = await readText(path);
    const a = ref(before.split('\n'), '- [ ] 資料を作る');
    await assert.rejects(vault.deleteTasks('2026-11-28', []), InvalidInputError);
    await assert.rejects(vault.deleteTasks('2026-11-28', [a, { ...a }]), InvalidInputError);
    // 8 ブロックのノートに 9 件
    const many = [...Array(9).keys()].map((i) => ({ line: 100 + i, original: `- [ ] x${i}`, children: [] }));
    await assert.rejects(vault.deleteTasks('2026-11-28', many), InvalidInputError);
    assert.deepEqual(await readText(path), before);
    assert.deepEqual(await listDir(backup).catch(() => []), []);
  } finally {
    await removeDir(dir);
  }
});

test('deleteTasks: 末尾改行の無いファイルで最後の 2 ブロックを消しても末尾改行は無いまま。全ブロックも消せる', async () => {
  const { dir, vault, root } = await setup();
  try {
    const path = `${root}/daily_note/2026-11-28.md`;
    const lines = (await readText(path)).split('\n');
    // `## Todo` が最後の節で、最終行がタスク行（末尾改行なし）
    const cut = lines.slice(0, lines.indexOf('## Habits') - 1);
    await writeText(path, cut.join('\n'));
    const last2 = [ref(cut, '- [ ] 小見出しの下のタスク'), ref(cut, '- [/] 進行中のタスク')];
    await vault.deleteTasks('2026-11-28', last2);
    const after = await readText(path);
    assert.deepEqual(after, without(cut, last2.map(spanOf)).join('\n'));
    assert.deepEqual(after.endsWith(KEEP[3]), true);
    const rest = after.split('\n');
    const all = rest.filter((x) => x.startsWith('- [')).map((x) => ref(rest, x));
    await vault.deleteTasks('2026-11-28', all);
    const empty = await readText(path);
    assert.deepEqual(
      empty.split('\n').some((x) => x.startsWith('- [')),
      false,
    );
    assert.deepEqual(empty.endsWith(KEEP[3]), true);
  } finally {
    await removeDir(dir);
  }
});
