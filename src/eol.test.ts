import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { deleteLines, insertLines, joinLines, parseLines, splitLines } from './eol.ts';

test('splitLines: CRLF と LF を同じ行に分け、行に \\r を残さない。行番号は split("\\n") と同じ', () => {
  assert.deepEqual(splitLines('a\r\nb\r\n'), ['a', 'b', '']);
  assert.deepEqual(splitLines('a\nb\n'), ['a', 'b', '']);
  assert.deepEqual(splitLines('a\r\nb\nc'), ['a', 'b', 'c']);
  assert.deepEqual(splitLines(''), ['']);
  // 改行の前でない \r（行の途中・ファイル末尾）は行の中身として残す
  assert.deepEqual(splitLines('a\rb\r'), ['a\rb\r']);
});

test('parseLines / joinLines: 区切りを位置ごとに持ち、そのまま戻す（LF・CRLF・混在・末尾改行の有無）', () => {
  for (const text of ['a\nb\n', 'a\r\nb\r\n', 'a\r\nb', 'a\nb', 'a\r\nb\nc\r\n', '', 'a', '\r\n', '\n\r\n']) {
    const doc = parseLines(text);
    assert.equal(doc.seps.length, doc.lines.length - 1);
    assert.equal(joinLines(doc), text);
  }
  assert.deepEqual(parseLines('a\r\nb\nc'), { lines: ['a', 'b', 'c'], seps: ['\r\n', '\n'] });
  assert.throws(() => joinLines({ lines: ['a', 'b'], seps: [] }));
});

// TS と carry-todos（Ruby の insert_lines）で共通の入力と期待値
const INSERT_CASES: { text: string; at: number; added: string[]; expected: string }[] = JSON.parse(
  await readFile(new URL('../fixtures/eol-insert-cases.json', import.meta.url), 'utf8'),
);

test('insertLines: 直前の区切りを使う。末尾改行の無い最終行の後ろなら前の区切り、区切りが 1 つも無ければ LF', () => {
  assert.ok(INSERT_CASES.length >= 8);
  for (const c of INSERT_CASES) {
    assert.equal(joinLines(insertLines(parseLines(c.text), c.at, c.added)), c.expected, JSON.stringify(c));
  }
  assert.throws(() => insertLines(parseLines('a'), 3, ['x']));
});

test('deleteLines: 消した行の後ろの区切りを消す。最終行まで消すときは前の区切りを消し、末尾改行の有無を保つ', () => {
  const del = (text: string, s: number, e: number) => joinLines(deleteLines(parseLines(text), s, e));
  assert.equal(del('a\r\nb\r\nc\r\n', 1, 2), 'a\r\nc\r\n');
  assert.equal(del('a\r\nb\r\nc', 2, 3), 'a\r\nb');
  assert.equal(del('a\r\nb\r\nc', 1, 3), 'a');
  assert.equal(del('a\r\nb\nc\r\n', 1, 2), 'a\r\nc\r\n');
  assert.equal(del('a\nb\r\nc\n', 1, 2), 'a\nc\n');
  assert.equal(del('a\nb', 0, 2), '');
  assert.throws(() => deleteLines(parseLines('a\nb'), 1, 1));
});
