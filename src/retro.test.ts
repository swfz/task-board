import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { meetingOf, parseExcludedLine, parseRetro, parseRetroName, parseUpdateLine } from './retro.ts';
import { readText } from './testutil.ts';

const fixture = (name: string): Promise<string> =>
  readText(fileURLToPath(new URL(`../fixtures/retro/retrospectives/${name}`, import.meta.url)));

test('parseRetroName: 期間のファイル名だけを読む', () => {
  assert.deepEqual(parseRetroName('2026-11-02_2026-11-08.md'), { start: '2026-11-02', end: '2026-11-08' });
  assert.equal(parseRetroName('daily-2026-11-02.bak.md'), null);
  assert.equal(parseRetroName('toggl-plan-2026-11-02.json'), null);
  assert.equal(parseRetroName('2026-11-02_2026-11-08.md.bak'), null);
});

test('parseRetro: アクションアイテムとサブ項目を読む。通し番号はファイル内の位置', async () => {
  const r = parseRetro('2026-11-02_2026-11-02.md', await fixture('2026-11-02_2026-11-02.md'));
  assert.equal(r.start, '2026-11-02');
  assert.equal(r.end, '2026-11-02');
  assert.equal(r.actions.length, 8);
  assert.deepEqual(
    r.actions.map((a) => a.no),
    [1, 2, 3, 4, 5, 6, 7, 8],
  );
  assert.deepEqual(
    r.actions.map((a) => a.inCode),
    [true, true, true, true, true, true, true, false],
  );
  const a = r.actions[0];
  assert.equal(a.raw, '- [ ] 架空の資料を作る（定例ベータ） [due:: 2026-11-10]');
  assert.deepEqual(a.lines, [
    '- 目的: ダミーの目的',
    '- 背景: ダミーの背景',
    '- 完了の定義: ダミーの完了の定義（推定）',
    '- 参考: [議事録](https://example.com/minutes/1)',
  ]);
  assert.deepEqual(
    a.subItems.map((s) => s.label),
    ['目的', '背景', '完了の定義', '参考'],
  );
  assert.equal(a.subItems[3].text, '[議事録](https://example.com/minutes/1)');
  // [x] の項目と「完了」のサブ項目
  assert.equal(r.actions[5].raw, '- [x] 消えたタスクを調べる（会議デルタ）');
  assert.deepEqual(
    r.actions[5].subItems.map((s) => s.label),
    ['目的', '完了'],
  );
});

test('parseRetro: 最初の小見出しより前なら、コードブロックの外の項目も読む。中と外の重複は 1 件にまとめる', async () => {
  const r = parseRetro('2026-11-02_2026-11-02.md', await fixture('2026-11-02_2026-11-02.md'));
  assert.equal(r.actions[7].raw, '- [ ] コードブロックの外にだけある行');
  assert.deepEqual(r.actions[7].lines, []);
  // コードブロックの中と外にある「架空の資料を作る」は 1 件（中のもの。サブ項目も中のもの）
  const dup = r.actions.filter((a) => a.raw.includes('架空の資料を作る'));
  assert.equal(dup.length, 1);
  assert.equal(dup[0].inCode, true);
  assert.equal(dup[0].lines.length, 4);
});

test('parseRetro: ほかの節・ほかの小見出し・トップレベルでない - [ ] 行は拾わない', async () => {
  const r = parseRetro('2026-11-02_2026-11-02.md', await fixture('2026-11-02_2026-11-02.md'));
  const raws = r.actions.map((a) => a.raw).join('\n');
  for (const s of [
    'やったことリストの行',
    '周知待ちの行',
    '期間サマリの行',
    'ネストした Todo 風の行',
    '説明の箇条書き',
  ]) {
    assert.ok(!raws.includes(s), s);
  }
});

test('parseRetro: 中と外の重複で、先に読んだ方にサブ項目が無ければ後ろのサブ項目を使う', () => {
  const text = [
    '### アクションアイテム（Todo 貼り付け用）',
    '',
    '- [ ] 重複する項目 [due:: 2026-11-10]',
    '',
    '```',
    '- [ ] 重複する項目',
    '    - 目的: 中の目的',
    '```',
  ].join('\n');
  const r = parseRetro('2026-11-02_2026-11-02.md', text);
  assert.equal(r.actions.length, 1);
  assert.equal(r.actions[0].inCode, false);
  assert.deepEqual(r.actions[0].lines, ['- 目的: 中の目的']);
});

test('parseRetro: コードブロックの無い古い形式でも、アクションアイテムとサブ項目を読む。更新候補も読む', async () => {
  const r = parseRetro('2026-11-28_2026-11-28.md', await fixture('2026-11-28_2026-11-28.md'));
  assert.equal(r.actions.length, 2);
  assert.deepEqual(
    r.actions.map((a) => a.inCode),
    [false, false],
  );
  assert.equal(r.actions[1].raw, '- [ ] 古い形式から取り込むタスク（会議イプシロン）');
  assert.deepEqual(r.actions[1].lines, ['- 目的: 古い形式の目的', '- 背景: 古い形式の背景']);
  assert.equal(r.updates.length, 1);
  assert.deepEqual(r.updates[0].targets, ['週報のテンプレートを見直す（チーム定例）']);
  assert.equal(r.updates[0].proposal, '期限を延ばす');
});

test('parseRetro: 更新候補（複数のバッククォート・サブ項目）と除外を読む。補足や「なし」は数えない', async () => {
  const r = parseRetro('2026-11-02_2026-11-02.md', await fixture('2026-11-02_2026-11-02.md'));
  assert.equal(r.updates.length, 2);
  assert.deepEqual(r.updates[0].targets, ['週報のテンプレートを見直す（チーム定例）']);
  assert.equal(r.updates[0].proposal, '「ダミーの範囲まで」に具体化');
  assert.deepEqual(r.updates[0].subItems, [{ label: '完了', text: 'ダミーの根拠' }]);
  assert.deepEqual(r.updates[1].targets, [
    '架空の資料を作る（定例ベータ） [due:: 2026-11-10]',
    'ダミー案件の見積もりを山田さんに送る（相談）',
  ]);
  assert.equal(r.updates[1].proposal, '[x] にする');
  assert.deepEqual(r.updates[1].lines, []);
  assert.equal(r.excluded.length, 1);
  assert.deepEqual(
    { ...r.excluded[0] },
    {
      kind: 'excluded',
      no: 1,
      description: '週報の書式を整える（チーム定例）',
      target: '週報のテンプレートを見直す（チーム定例）',
    },
  );
});

test('parseUpdateLine: バッククォート内の矢印は区切りにしない。「と」で繋いだ複数の本文も読む', () => {
  assert.deepEqual(parseUpdateLine('- `生データ → 中間データの方針を作る` → 具体化'), {
    targets: ['生データ → 中間データの方針を作る'],
    proposal: '具体化',
  });
  assert.deepEqual(parseUpdateLine('- `A を作る` と `B を作る` → due を合わせる'), {
    targets: ['A を作る', 'B を作る'],
    proposal: 'due を合わせる',
  });
  assert.equal(parseUpdateLine('- `A を作る` は今回の話と同じ場で扱えそう'), null);
  assert.equal(parseUpdateLine('- 補足: 既存の `A` と近い'), null);
  assert.equal(parseUpdateLine('- `A を作る` → '), null);
});

test('parseExcludedLine: 閉じバッククォートの後ろの注記は捨てる。既存: の無い行は null', () => {
  assert.deepEqual(parseExcludedLine('- 説明 → 既存: `本文 [due:: 2026-11-01]`（既に [x]）'), {
    description: '説明',
    target: '本文 [due:: 2026-11-01]',
  });
  assert.equal(parseExcludedLine('- なし（同じ用件は無かった）'), null);
  assert.equal(parseExcludedLine('- 説明 → 既存の `本文` 系の Todo'), null);
});

test('meetingOf: 末尾の全角括弧の中身。無ければ null', () => {
  assert.equal(meetingOf('資料を作る（定例ベータ）'), '定例ベータ');
  assert.equal(meetingOf('資料を作る（相談 A さん・B さん）'), '相談 A さん・B さん');
  assert.equal(meetingOf('資料（下書き）を作る'), null);
  assert.equal(meetingOf('資料を作る'), null);
});
