// コンテキストの本文へ URL のリンクを足す純関数。
// 画面（app.js）と単体テスト（src/link.test.ts）の両方から読む。ビルドなしでブラウザから読むので素の JS にし、型は隣の link.d.ts に書く

/** http / https の URL として読めれば、前後の空白を除いた文字列を返す。空白・<> を含むもの、ほかのスキームは null */
export const normalizeUrl = (s) => {
  const u = typeof s === 'string' ? s.trim() : '';
  if (!u || /[\s<>]/.test(u)) return null;
  try {
    const { protocol } = new URL(u);
    return protocol === 'http:' || protocol === 'https:' ? u : null;
  } catch {
    return null;
  }
};

/**
 * リンク 1 つ分の Markdown。表示名があれば `[表示名](URL)`、空なら URL をそのまま（GFM の自動リンクで押せる）。
 * 表示名の Markdown の記号（`\` `[` `]` `*` `_` `` ` `` `<`）はエスケープして書いたままの文字で出し、改行は空白にする。URL に括弧があれば `<URL>` で囲む。URL が不正なら null
 */
export const linkMarkdown = (url, name = '') => {
  const u = normalizeUrl(url);
  if (!u) return null;
  const label = (name ?? '').replace(/\s+/g, ' ').trim().replace(/[\\[\]*_`<]/g, '\\$&');
  if (!label) return u;
  return `[${label}](${/[()]/.test(u) ? `<${u}>` : u})`;
};

/** 本文の末尾に `- <リンク>` の行を足した本文。末尾の空白・空行は詰め、最後は改行で終える。URL が不正なら null */
export const appendLink = (body, url, name = '') => {
  const md = linkMarkdown(url, name);
  if (!md) return null;
  const head = (body ?? '').replace(/\s+$/, '');
  return `${head ? `${head}\n` : ''}- ${md}\n`;
};

// ---- 参照リンク（サブ項目・Todo の行・コンテキスト・作業ログに書かれた URL をまとめて出す） ----

// Markdown のリンク `[表示名](URL)`（URL は `<...>` 囲みも、括弧を 1 段含むものも可）。title（"..."）は読み捨てる
const MD_LINK_RE = /\[((?:\\.|[^\]\\])*)\]\(\s*(<[^<>\s]+>|[^\s()]+(?:\([^\s()]*\)[^\s()]*)*)(?:\s+"[^"]*")?\s*\)/g;
// 裸の URL。ASCII の範囲だけを拾い、直後に続く日本語（「…を参照」や全角の括弧・句読点）で切る
const BARE_URL_RE = /https?:\/\/[^\s<>"`\u0080-\uffff]+/g;

/** 裸の URL の末尾に付いた句読点や、対応の取れない閉じ括弧を外す */
const trimBareUrl = (u) => {
  let s = u;
  for (;;) {
    const last = s.at(-1);
    if ('.,;:!?\'"*_~'.includes(last)) s = s.slice(0, -1);
    else if (last === ')' && (s.match(/\(/g)?.length ?? 0) < (s.match(/\)/g)?.length ?? 0)) s = s.slice(0, -1);
    else if (last === ']' && !s.includes('[')) s = s.slice(0, -1);
    else return s;
  }
};

/** 文字列の中の http / https のリンクを出てくる順に返す（name は Markdown のリンクの表示名。裸の URL は空） */
export const extractLinks = (text) => {
  if (typeof text !== 'string' || !text) return [];
  const found = [];
  const rest = text.replace(MD_LINK_RE, (m, name, dest, offset) => {
    const url = normalizeUrl(dest.replace(/^<|>$/g, ''));
    if (url) found.push({ offset, url, name: name.replace(/\\(.)/g, '$1').trim() });
    return ' '.repeat(m.length);
  });
  for (const m of rest.matchAll(BARE_URL_RE)) {
    const url = normalizeUrl(trimBareUrl(m[0]));
    if (url) found.push({ offset: m.index, url, name: '' });
  }
  return found.sort((a, b) => a.offset - b.offset).map(({ url, name }) => ({ url, name }));
};

/**
 * 出どころごとの文字列から URL を集め、同じ URL は 1 つにまとめる（最初に出た順。表示名は最初に付いていたもの）。
 * sources は [{ source: 'サブ項目', texts: [...] }, ...] の形で、返す各リンクの sources に出どころを重複なしで入れる
 */
export const collectLinks = (sources) => {
  const byUrl = new Map();
  for (const { source, texts } of sources) {
    for (const text of texts ?? []) {
      for (const { url, name } of extractLinks(text)) {
        const cur = byUrl.get(url);
        if (!cur) byUrl.set(url, { url, name, sources: [source] });
        else {
          if (!cur.name && name) cur.name = name;
          if (!cur.sources.includes(source)) cur.sources.push(source);
        }
      }
    }
  }
  return [...byUrl.values()];
};

/** URL のサービスの種類（アイコンの出し分けに使う）。kind はクラス名、label はアイコンの説明 */
export const linkKind = (url) => {
  let u;
  try {
    u = new URL(url);
  } catch {
    return { kind: 'web', label: 'Web' };
  }
  const host = u.hostname.toLowerCase();
  const path = u.pathname;
  const under = (d) => host === d || host.endsWith(`.${d}`);
  if (under('github.com')) return { kind: 'github', label: 'GitHub' };
  if (under('atlassian.net') && path.startsWith('/wiki')) return { kind: 'confluence', label: 'Confluence' };
  if (under('atlassian.net')) return { kind: 'jira', label: 'Jira' };
  if (under('slack.com')) return { kind: 'slack', label: 'Slack' };
  if (host === 'docs.google.com' && path.startsWith('/spreadsheets')) return { kind: 'sheets', label: 'スプレッドシート' };
  if (host === 'docs.google.com' && path.startsWith('/document')) return { kind: 'gdocs', label: 'ドキュメント' };
  if (host === 'docs.google.com' && path.startsWith('/presentation')) return { kind: 'slides', label: 'スライド' };
  if (under('kickflow.com')) return { kind: 'kickflow', label: 'kickflow' };
  if (under('claude.ai') && /\/artifacts?\//.test(path)) return { kind: 'artifact', label: 'Claude Artifact' };
  return { kind: 'web', label: 'Web' };
};

/**
 * 表示名が無いリンクに出す短い名前。GitHub の PR / Issue は `owner/repo#123`、それ以外は「ホスト + パス」（クエリは省く）
 */
export const linkTitle = (url) => {
  let u;
  try {
    u = new URL(url);
  } catch {
    return url;
  }
  if (linkKind(url).kind === 'github') {
    const m = /^\/([^/]+)\/([^/]+)\/(?:pull|issues)\/(\d+)/.exec(u.pathname);
    if (m) return `${m[1]}/${m[2]}#${m[3]}`;
    const p = u.pathname.replace(/\/$/, '').slice(1);
    if (p) return p;
  }
  return `${u.host}${u.pathname === '/' ? '' : u.pathname}`;
};
