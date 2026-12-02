import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appendLink, linkMarkdown, normalizeUrl } from '../public/link.js';

test('normalizeUrl: http / https だけを受け付け、前後の空白を除く', () => {
  assert.equal(normalizeUrl('  https://example.com/a?b=1#c '), 'https://example.com/a?b=1#c');
  assert.equal(normalizeUrl('http://localhost:3000'), 'http://localhost:3000');
  for (const s of ['', '   ', 'example.com', 'javascript:alert(1)', 'obsidian://open?vault=x', 'https://a.com/a b', 'https://a.com/<x>', 'https://']) {
    assert.equal(normalizeUrl(s), null, s);
  }
});

test('linkMarkdown: 表示名が空なら URL をそのまま、あれば [表示名](URL)', () => {
  assert.equal(linkMarkdown('https://example.com/x'), 'https://example.com/x');
  assert.equal(linkMarkdown('https://example.com/x', '  '), 'https://example.com/x');
  assert.equal(linkMarkdown('https://example.com/x', ' 議事録 '), '[議事録](https://example.com/x)');
});

test('linkMarkdown: 表示名の Markdown の記号をエスケープし、改行は空白にする', () => {
  assert.equal(linkMarkdown('https://e.com', 'foo_bar_ *x* `y` <b>'), '[foo\\_bar\\_ \\*x\\* \\`y\\` \\<b>](https://e.com)');
  assert.equal(linkMarkdown('https://e.com', 'a [b] \\c'), '[a \\[b\\] \\\\c](https://e.com)');
  assert.equal(linkMarkdown('https://e.com', 'a\nb'), '[a b](https://e.com)');
});

test('linkMarkdown: URL に括弧があれば <> で囲む。不正な URL は null', () => {
  assert.equal(linkMarkdown('https://ja.wikipedia.org/wiki/A_(B)', 'wiki'), '[wiki](<https://ja.wikipedia.org/wiki/A_(B)>)');
  assert.equal(linkMarkdown('ftp://e.com', 'x'), null);
});

test('appendLink: 本文の末尾に箇条書きで足す', () => {
  assert.equal(appendLink('', 'https://e.com'), '- https://e.com\n');
  assert.equal(appendLink(null, 'https://e.com', 'e'), '- [e](https://e.com)\n');
  assert.equal(appendLink('背景\n\n- [a](https://a.com)\n\n\n', 'https://e.com', 'e'), '背景\n\n- [a](https://a.com)\n- [e](https://e.com)\n');
  assert.equal(appendLink('メモ', 'https://e.com'), 'メモ\n- https://e.com\n');
  assert.equal(appendLink('メモ', 'not a url'), null);
});
