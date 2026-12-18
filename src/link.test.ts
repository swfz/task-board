import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  appendLink,
  collectLinks,
  extractLinks,
  linkKind,
  linkMarkdown,
  linkTitle,
  normalizeUrl,
  renamableUrls,
  renameLink,
} from '../public/link.js';

test('normalizeUrl: http / https だけを受け付け、前後の空白を除く', () => {
  assert.equal(normalizeUrl('  https://example.com/a?b=1#c '), 'https://example.com/a?b=1#c');
  assert.equal(normalizeUrl('http://localhost:3000'), 'http://localhost:3000');
  for (const s of [
    '',
    '   ',
    'example.com',
    'javascript:alert(1)',
    'obsidian://open?vault=x',
    'https://a.com/a b',
    'https://a.com/<x>',
    'https://',
  ]) {
    assert.equal(normalizeUrl(s), null, s);
  }
});

test('linkMarkdown: 表示名が空なら URL をそのまま、あれば [表示名](URL)', () => {
  assert.equal(linkMarkdown('https://example.com/x'), 'https://example.com/x');
  assert.equal(linkMarkdown('https://example.com/x', '  '), 'https://example.com/x');
  assert.equal(linkMarkdown('https://example.com/x', ' 議事録 '), '[議事録](https://example.com/x)');
});

test('linkMarkdown: 表示名の Markdown の記号をエスケープし、改行は空白にする', () => {
  assert.equal(
    linkMarkdown('https://e.com', 'foo_bar_ *x* `y` <b>'),
    '[foo\\_bar\\_ \\*x\\* \\`y\\` \\<b>](https://e.com)',
  );
  assert.equal(linkMarkdown('https://e.com', 'a [b] \\c'), '[a \\[b\\] \\\\c](https://e.com)');
  assert.equal(linkMarkdown('https://e.com', 'a\nb'), '[a b](https://e.com)');
});

test('linkMarkdown: URL に括弧があれば <> で囲む。不正な URL は null', () => {
  assert.equal(
    linkMarkdown('https://ja.wikipedia.org/wiki/A_(B)', 'wiki'),
    '[wiki](<https://ja.wikipedia.org/wiki/A_(B)>)',
  );
  assert.equal(linkMarkdown('ftp://e.com', 'x'), null);
});

test('appendLink: 本文の末尾に箇条書きで足す', () => {
  assert.equal(appendLink('', 'https://e.com'), '- https://e.com\n');
  assert.equal(appendLink(null, 'https://e.com', 'e'), '- [e](https://e.com)\n');
  assert.equal(
    appendLink('背景\n\n- [a](https://a.com)\n\n\n', 'https://e.com', 'e'),
    '背景\n\n- [a](https://a.com)\n- [e](https://e.com)\n',
  );
  assert.equal(appendLink('メモ', 'https://e.com'), 'メモ\n- https://e.com\n');
  assert.equal(appendLink('メモ', 'not a url'), null);
});

test('extractLinks: Markdown のリンクと裸の URL を出てくる順に拾う', () => {
  assert.deepEqual(extractLinks('議事録 https://e.com/a 、[PR](https://github.com/o/r/pull/1) と <https://e.com/b>'), [
    { url: 'https://e.com/a', name: '' },
    { url: 'https://github.com/o/r/pull/1', name: 'PR' },
    { url: 'https://e.com/b', name: '' },
  ]);
});

test('extractLinks: 末尾の句読点・対応しない閉じ括弧を外し、括弧つきの URL は残す', () => {
  assert.deepEqual(extractLinks('(see https://e.com/x).'), [{ url: 'https://e.com/x', name: '' }]);
  assert.deepEqual(extractLinks('https://ja.wikipedia.org/wiki/A_(B)。'), [
    { url: 'https://ja.wikipedia.org/wiki/A_(B)', name: '' },
  ]);
  assert.deepEqual(extractLinks('[w](<https://ja.wikipedia.org/wiki/A_(B)>)'), [
    { url: 'https://ja.wikipedia.org/wiki/A_(B)', name: 'w' },
  ]);
  assert.deepEqual(extractLinks('[a \\[b\\]](https://e.com)'), [{ url: 'https://e.com', name: 'a [b]' }]);
  assert.deepEqual(extractLinks('https://e.com/xを参照、https://e.com/y（PR）'), [
    { url: 'https://e.com/x', name: '' },
    { url: 'https://e.com/y', name: '' },
  ]);
  assert.deepEqual(extractLinks("https://en.wikipedia.org/wiki/Hitchhiker's_Guide"), [
    { url: "https://en.wikipedia.org/wiki/Hitchhiker's_Guide", name: '' },
  ]);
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

test('collectLinks: prefer の出どころの表示名を、先の出どころの表示名より優先する', () => {
  const src = [
    { source: 'サブ項目', texts: ['- [サブの名前](https://e.com/a) と https://e.com/b'] },
    {
      source: 'コンテキスト',
      texts: ['- [直した名前](https://e.com/a)\n- https://e.com/b\n- [コンテキストだけ](https://e.com/c)'],
    },
  ];
  assert.deepEqual(
    collectLinks(src, 'コンテキスト').map((l) => [l.url, l.name, l.sources.join('・')]),
    [
      ['https://e.com/a', '直した名前', 'サブ項目・コンテキスト'],
      ['https://e.com/b', '', 'サブ項目・コンテキスト'],
      ['https://e.com/c', 'コンテキストだけ', 'コンテキスト'],
    ],
  );
  // 指定しなければ従来どおり先に付いていた名前。prefer の側に名前が無ければ先の名前のまま
  assert.equal(collectLinks(src)[0].name, 'サブの名前');
  const noName = collectLinks(
    [
      { source: 'サブ項目', texts: ['[サブ](https://e.com/a)'] },
      { source: 'コンテキスト', texts: ['https://e.com/a'] },
    ],
    'コンテキスト',
  );
  assert.equal(noName[0].name, 'サブ');
  assert.deepEqual(Object.keys(noName[0]).sort(), ['name', 'sources', 'url']);
});

test('renameLink: Markdown のリンク・<URL> 囲み・裸の URL・自動リンクの表示名を変える', () => {
  assert.equal(renameLink('- [旧](https://e.com/a)\n', 'https://e.com/a', '新'), '- [新](https://e.com/a)\n');
  assert.equal(renameLink('- [旧](<https://e.com/a>)', 'https://e.com/a', '新'), '- [新](https://e.com/a)');
  assert.equal(renameLink('- [旧](https://e.com/a "title")', 'https://e.com/a', '新'), '- [新](https://e.com/a)');
  assert.equal(renameLink('- https://e.com/a\n', 'https://e.com/a', '新'), '- [新](https://e.com/a)\n');
  assert.equal(
    renameLink('詳細は https://e.com/a を参照', 'https://e.com/a', '新'),
    '詳細は [新](https://e.com/a) を参照',
  );
  assert.equal(renameLink('見て https://e.com/a.', 'https://e.com/a', '新'), '見て [新](https://e.com/a).');
  assert.equal(renameLink('自動 <https://e.com/a> です', 'https://e.com/a', '新'), '自動 [新](https://e.com/a) です');
  // 括弧を含む URL は <> で囲む（linkMarkdown と同じ）
  assert.equal(
    renameLink('- [w](<https://w.org/A_(B)>)', 'https://w.org/A_(B)', 'wiki'),
    '- [wiki](<https://w.org/A_(B)>)',
  );
});

test('renameLink: 同じ URL はすべて変え、前方一致の別の URL は変えない', () => {
  const body =
    '- [x](https://a.com/b)\n- https://a.com/bc\n- [y](https://a.com/b/c)\n- https://a.com/b\n- [z](https://a.com/b?q=1)';
  assert.equal(
    renameLink(body, 'https://a.com/b', '新'),
    '- [新](https://a.com/b)\n- https://a.com/bc\n- [y](https://a.com/b/c)\n- [新](https://a.com/b)\n- [z](https://a.com/b?q=1)',
  );
});

test('renameLink: 空の名前は裸の URL に戻す。記号はエスケープし改行は空白に', () => {
  assert.equal(renameLink('- [旧](https://e.com/a)', 'https://e.com/a', '  '), '- https://e.com/a');
  assert.equal(renameLink('- [旧](https://e.com/a)', 'https://e.com/a'), '- https://e.com/a');
  assert.equal(renameLink('- https://e.com/a', 'https://e.com/a', 'a [b]\nc'), '- [a \\[b\\] c](https://e.com/a)');
});

test('renameLink: コードブロックとインラインのコードの中は変えない。対象が無ければ本文はそのまま。URL が不正なら null', () => {
  const body = [
    '- [旧](https://e.com/a)',
    '```',
    '[旧](https://e.com/a) https://e.com/a',
    '```',
    '`https://e.com/a` と https://e.com/a',
    '~~~md',
    'https://e.com/a',
    '~~~',
    '最後 https://e.com/a',
  ].join('\n');
  assert.equal(
    renameLink(body, 'https://e.com/a', '新'),
    [
      '- [新](https://e.com/a)',
      '```',
      '[旧](https://e.com/a) https://e.com/a',
      '```',
      '`https://e.com/a` と [新](https://e.com/a)',
      '~~~md',
      'https://e.com/a',
      '~~~',
      '最後 [新](https://e.com/a)',
    ].join('\n'),
  );
  assert.equal(renameLink('なし https://e.com/z', 'https://e.com/a', '新'), 'なし https://e.com/z');
  assert.equal(renameLink('', 'https://e.com/a', '新'), '');
  assert.equal(renameLink('x', 'ftp://e.com', '新'), null);
});

test('renameLink / extractLinks: 表示名に対の角括弧を 1 段含むリンクも 1 つのリンクとして読む', () => {
  assert.deepEqual(extractLinks('[a [b] c](https://e.com/a)'), [{ url: 'https://e.com/a', name: 'a [b] c' }]);
  assert.equal(renameLink('- [a [b] c](https://e.com/a)', 'https://e.com/a', '新'), '- [新](https://e.com/a)');
  // リンクとして読めない `[...](URL)` の URL 部分は、裸の URL として書き換えない
  assert.equal(renameLink('[a [b [c]] d](https://e.com/a)', 'https://e.com/a', '新'), '[a [b [c]] d](https://e.com/a)');
  assert.equal(
    renameLink('[a [b [c]] d](<https://e.com/a>)', 'https://e.com/a', '新'),
    '[a [b [c]] d](<https://e.com/a>)',
  );
});

test('renameLink: 空の名前で裸にすると別の URL に読めてしまうときは <URL> にする', () => {
  assert.equal(renameLink('- [x](https://e.com/日本)', 'https://e.com/日本', ''), '- <https://e.com/日本>');
  assert.equal(renameLink('- [x](https://e.com/a.)', 'https://e.com/a.', ''), '- <https://e.com/a.>');
  assert.equal(renameLink('[x](https://e.com/a)b', 'https://e.com/a', ''), '<https://e.com/a>b');
  // 続きが日本語や空白なら裸のままでよい
  assert.equal(renameLink('[x](https://e.com/a)を参照', 'https://e.com/a', ''), 'https://e.com/aを参照');
  // <URL> は extractLinks で同じ URL として拾える
  assert.deepEqual(extractLinks('- <https://e.com/日本>'), [{ url: 'https://e.com/日本', name: '' }]);
  assert.deepEqual(extractLinks('- <https://e.com/a.>'), [{ url: 'https://e.com/a.', name: '' }]);
});

test('renameLink / extractLinks: 画像は拾わず、書き換えない', () => {
  assert.deepEqual(extractLinks('![図](https://e.com/p.png) と [資料](https://e.com/d)'), [
    { url: 'https://e.com/d', name: '資料' },
  ]);
  assert.equal(renameLink('![図](https://e.com/p.png)', 'https://e.com/p.png', ''), '![図](https://e.com/p.png)');
  assert.equal(
    renameLink('![図](https://e.com/p.png) https://e.com/p.png', 'https://e.com/p.png', '新'),
    '![図](https://e.com/p.png) [新](https://e.com/p.png)',
  );
  // エスケープした \! は画像ではない
  assert.equal(renameLink('\\![旧](https://e.com/a)', 'https://e.com/a', '新'), '\\![新](https://e.com/a)');
});

test('renameLink: 参照定義の行の URL は書き換えない', () => {
  const body = '[r]: https://e.com/a\n   [s]: <https://e.com/a>\n    [t]: https://e.com/a\n';
  // 行頭の空白が 4 つ以上なら参照定義ではない
  assert.equal(
    renameLink(body, 'https://e.com/a', '新'),
    '[r]: https://e.com/a\n   [s]: <https://e.com/a>\n    [t]: [新](https://e.com/a)\n',
  );
  assert.equal(renamableUrls('[r]: https://e.com/a').size, 0);
});

test('renameLink: インラインのコードは段落・箇条書きの項目をまたいで閉じない', () => {
  const body = '- a ` b\n- https://e.com/a ` c\n\n` x\n\nhttps://e.com/a `';
  assert.equal(
    renameLink(body, 'https://e.com/a', '新'),
    '- a ` b\n- [新](https://e.com/a) ` c\n\n` x\n\n[新](https://e.com/a) `',
  );
  // 同じ段落の中なら行をまたいでもコード
  assert.equal(renameLink('a `x\nhttps://e.com/a` b', 'https://e.com/a', '新'), 'a `x\nhttps://e.com/a` b');
  // 閉じるのは同じ数のバッククォート
  assert.equal(renameLink('``a`https://e.com/a`` b', 'https://e.com/a', '新'), '``a`https://e.com/a`` b');
});

test('renamableUrls: コードの外に付け替えられる形で書かれた URL だけを返す', () => {
  const body =
    '`https://e.com/code`\n```\nhttps://e.com/fence\n```\n![i](https://e.com/img)\n[r]: https://e.com/def\n- [ok](https://e.com/ok) <https://e.com/auto>';
  assert.deepEqual([...renamableUrls(body)], ['https://e.com/ok', 'https://e.com/auto']);
  // extractLinks はコードの中も拾う（一覧には出るが、編集はできない）
  assert.ok(extractLinks(body).some((l) => l.url === 'https://e.com/code'));
  assert.equal(renamableUrls(null).size, 0);
});
