import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appendLink, collectLinks, extractLinks, linkKind, linkMarkdown, linkTitle, normalizeUrl } from '../public/link.js';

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

test('extractLinks: Markdown のリンクと裸の URL を出てくる順に拾う', () => {
  assert.deepEqual(
    extractLinks('議事録 https://e.com/a 、[PR](https://github.com/o/r/pull/1) と <https://e.com/b>'),
    [
      { url: 'https://e.com/a', name: '' },
      { url: 'https://github.com/o/r/pull/1', name: 'PR' },
      { url: 'https://e.com/b', name: '' },
    ],
  );
});

test('extractLinks: 末尾の句読点・対応しない閉じ括弧を外し、括弧つきの URL は残す', () => {
  assert.deepEqual(extractLinks('(see https://e.com/x).'), [{ url: 'https://e.com/x', name: '' }]);
  assert.deepEqual(extractLinks('https://ja.wikipedia.org/wiki/A_(B)。'), [{ url: 'https://ja.wikipedia.org/wiki/A_(B)', name: '' }]);
  assert.deepEqual(extractLinks('[w](<https://ja.wikipedia.org/wiki/A_(B)>)'), [{ url: 'https://ja.wikipedia.org/wiki/A_(B)', name: 'w' }]);
  assert.deepEqual(extractLinks('[a \\[b\\]](https://e.com)'), [{ url: 'https://e.com', name: 'a [b]' }]);
  assert.deepEqual(extractLinks('https://e.com/xを参照、https://e.com/y（PR）'), [
    { url: 'https://e.com/x', name: '' },
    { url: 'https://e.com/y', name: '' },
  ]);
  assert.deepEqual(extractLinks("https://en.wikipedia.org/wiki/Hitchhiker's_Guide"), [{ url: "https://en.wikipedia.org/wiki/Hitchhiker's_Guide", name: '' }]);
});

test('extractLinks: http / https 以外・Wiki リンクは拾わない', () => {
  assert.deepEqual(extractLinks('[[note]] [o](obsidian://open?x) javascript:alert(1) ftp://e.com'), []);
  assert.deepEqual(extractLinks(''), []);
});

test('collectLinks: 同じ URL は 1 つにまとめ、出どころを並べる', () => {
  assert.deepEqual(
    collectLinks([
      { source: 'サブ項目', texts: ['- https://e.com/a', '- [B](https://e.com/b)'] },
      { source: 'コンテキスト', texts: ['- [A](https://e.com/a)\n- https://e.com/b'] },
      { source: '作業ログ', texts: ['https://e.com/a'] },
    ]),
    [
      { url: 'https://e.com/a', name: 'A', sources: ['サブ項目', 'コンテキスト', '作業ログ'] },
      { url: 'https://e.com/b', name: 'B', sources: ['サブ項目', 'コンテキスト'] },
    ],
  );
});

test('linkKind: よく使うサービスを見分ける', () => {
  const k = (u: string) => linkKind(u).kind;
  assert.equal(k('https://github.com/o/r/pull/1'), 'github');
  assert.equal(k('https://foo.atlassian.net/wiki/spaces/X/pages/1'), 'confluence');
  assert.equal(k('https://foo.atlassian.net/browse/ABC-1'), 'jira');
  assert.equal(k('https://foo.slack.com/archives/C1/p1'), 'slack');
  assert.equal(k('https://app.slack.com/client/T1/C1'), 'slack');
  assert.equal(k('https://docs.google.com/spreadsheets/d/x/edit'), 'sheets');
  assert.equal(k('https://docs.google.com/document/d/x/edit'), 'gdocs');
  assert.equal(k('https://docs.google.com/presentation/d/x/edit'), 'slides');
  assert.equal(k('https://claude.ai/artifact/abc'), 'artifact');
  assert.equal(k('https://claude.ai/code/artifact/abc'), 'artifact');
  assert.equal(k('https://claude.ai/public/artifacts/abc'), 'artifact');
  assert.equal(k('https://app.kickflow.com/tickets/abc'), 'kickflow');
  assert.equal(k('https://notkickflow.com/x'), 'web');
  assert.equal(k('https://claude.ai/chat/abc'), 'web');
  assert.equal(k('https://notgithub.com/x'), 'web');
});

test('linkTitle: GitHub の PR / Issue は owner/repo#N、ほかはホストとパス', () => {
  assert.equal(linkTitle('https://github.com/swfz/task-board/pull/1'), 'swfz/task-board#1');
  assert.equal(linkTitle('https://github.com/swfz/task-board/issues/2#c'), 'swfz/task-board#2');
  assert.equal(linkTitle('https://github.com/swfz/task-board/'), 'swfz/task-board');
  assert.equal(linkTitle('https://e.com/a/b?q=1'), 'e.com/a/b');
  assert.equal(linkTitle('https://e.com/'), 'e.com');
});
