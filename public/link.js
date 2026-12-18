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
  const label = (name ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\\[\]*_`<]/g, '\\$&');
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

// Markdown のリンク `[表示名](URL)`。表示名は対の角括弧を 1 段まで含められる（`[a [b] c](URL)`。CommonMark と同じく、対にならない角括弧はエスケープが要る）。
// URL は `<...>` 囲みも、括弧を 1 段含むものも可。title（"..."）は読み捨てる
const MD_LINK = String.raw`\[((?:\\.|\[(?:\\.|[^\[\]\\])*\]|[^\[\]\\])*)\]\(\s*(<[^<>\s]+>|[^\s()]+(?:\([^\s()]*\)[^\s()]*)*)(?:\s+"[^"]*")?\s*\)`;
// `<URL>` の自動リンク
const AUTOLINK = String.raw`<(https?:\/\/[^\s<>]+)>`;
// 裸の URL。ASCII の範囲だけを拾い、直後に続く日本語（「…を参照」や全角の括弧・句読点）で切る
const BARE_URL = String.raw`https?:\/\/[^\s<>"\x60\u0080-￿]+`;
// 上の 3 つを左から順に試す（Markdown のリンクの中の URL を裸の URL として二重に拾わないよう、1 回の走査で読む）
const ANY_LINK_RE = new RegExp(`${MD_LINK}|${AUTOLINK}|${BARE_URL}`, 'g');
// 参照定義の行 `[名前]: URL`（行頭の空白は 3 つまで）の、URL の手前まで
const REF_DEF_HEAD_RE = /^ {0,3}\[(?:\\.|[^\]\\])+\]:[ \t]*<?$/;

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

/**
 * 文字列の中のリンクを出てくる順に返す。start / end は元の文字列での位置（裸の URL は末尾の句読点を除いた範囲）。
 * image は画像 `![alt](URL)`、fixed は表示名を付け替えられないもの（参照定義 `[r]: URL` と、
 * Markdown のリンクとして読めなかった `[...](URL)` の URL 部分）
 */
const scanLinks = (text) => {
  const found = [];
  for (const m of text.matchAll(ANY_LINK_RE)) {
    const [whole, label, dest, auto] = m;
    const start = m.index;
    const before = text.slice(0, start);
    if (dest !== undefined) {
      const image = before.endsWith('!') && !before.endsWith('\\!');
      found.push({
        start,
        end: start + whole.length,
        url: normalizeUrl(dest.replace(/^<|>$/g, '')),
        name: label.replace(/\\(.)/g, '$1').trim(),
        image,
        fixed: false,
      });
      continue;
    }
    const raw = auto ?? trimBareUrl(whole);
    const lineHead = before.slice(before.lastIndexOf('\n') + 1);
    const fixed = before.endsWith('](') || before.endsWith('](<') || REF_DEF_HEAD_RE.test(lineHead);
    found.push({
      start,
      end: start + (auto !== undefined ? whole.length : raw.length),
      url: normalizeUrl(raw),
      name: '',
      image: false,
      fixed,
    });
  }
  return found.filter((l) => l.url);
};

/** 文字列の中の http / https のリンクを出てくる順に返す（name は Markdown のリンクの表示名。裸の URL・`<URL>` は空）。画像は拾わない */
export const extractLinks = (text) => {
  if (typeof text !== 'string' || !text) return [];
  return scanLinks(text)
    .filter((l) => !l.image)
    .map(({ url, name }) => ({ url, name }));
};

/**
 * 出どころごとの文字列から URL を集め、同じ URL は 1 つにまとめる（最初に出た順。表示名は最初に付いていたもの）。
 * sources は [{ source: 'サブ項目', texts: [...] }, ...] の形で、返す各リンクの sources に出どころを重複なしで入れる。
 * prefer に出どころの名前を渡すと、その出どころで付いていた表示名を優先する（画面から表示名を直せる出どころ。
 * 先の出どころに別の表示名があっても、直した名前が表示に出るように）
 */
export const collectLinks = (sources, prefer = null) => {
  const byUrl = new Map();
  for (const { source, texts } of sources) {
    for (const text of texts ?? []) {
      for (const { url, name } of extractLinks(text)) {
        const preferred = source === prefer && !!name;
        const cur = byUrl.get(url);
        if (!cur) byUrl.set(url, { url, name, sources: [source], preferred });
        else {
          if (name && (!cur.name || (preferred && !cur.preferred))) {
            cur.name = name;
            cur.preferred = preferred;
          }
          if (!cur.sources.includes(source)) cur.sources.push(source);
        }
      }
    }
  }
  return [...byUrl.values()].map(({ preferred, ...l }) => l);
};

// コードブロックの囲み（``` / ~~~）と、インラインのコード（同じ数のバッククォートで閉じる）
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;
const CODE_SPAN_RE = /(?<!`)(`+)(?!`)([\s\S]*?[^`])\1(?!`)/g;
// インラインのコードが閉じずにまたがない行（空行と、箇条書き・番号付きリストの項目の始まり）
const BLOCK_BREAK_RE = /^[ \t]*$|^[ \t]*(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/;

/** コード（コードブロックとインラインのコード）の文字を空白に置き換えた文字列。改行と長さは元のまま */
const maskCode = (body) => {
  const blank = (s) => s.replace(/[^\n]/g, ' ');
  const out = [];
  let para = [];
  let fence = null;
  const flush = () => {
    if (para.length) out.push(para.join('\n').replace(CODE_SPAN_RE, blank));
    para = [];
  };
  for (const line of body.split('\n')) {
    const f = FENCE_RE.exec(line);
    if (fence) {
      out.push(blank(line));
      // 閉じるのは、開いたのと同じ記号が同じ数以上だけの行
      if (
        f &&
        f[1][0] === fence[0] &&
        f[1].length >= fence.length &&
        !line.slice(line.indexOf(f[1]) + f[1].length).trim()
      )
        fence = null;
    } else if (f) {
      flush();
      out.push(blank(line));
      fence = f[1];
    } else {
      if (BLOCK_BREAK_RE.test(line)) flush();
      para.push(line);
    }
  }
  flush();
  return out.join('\n');
};

/** 本文の中で、表示名を付け替えるリンク（コードの外にあり、画像・参照定義などでないもの） */
const renameTargets = (body) => scanLinks(maskCode(body)).filter((l) => !l.image && !l.fixed);

/** renameLink で表示名を直せる URL の集まり（本文のコードの外に、付け替えられる形で書かれているもの） */
export const renamableUrls = (body) => new Set(typeof body === 'string' ? renameTargets(body).map((l) => l.url) : []);

/**
 * 本文の中の、url と同じ URL のリンクの表示名を name に変える（`[旧](URL)`・`[旧](<URL>)`・裸の URL・`<URL>` のすべて）。
 * URL の同じさは extractLinks と同じく、取り出した URL を normalizeUrl したものの一致で見る（前方一致では変えない）。
 * name が空なら表示名なし（裸の URL）にする。裸にすると同じ URL として読み直せないとき（日本語を含む、末尾が句読点、
 * 直後に URL の続きに読める文字がある）は `<URL>` にする。表示名の記号のエスケープ・改行の扱いは linkMarkdown と同じ。
 * Markdown のリンクの title（"..."）は消える。コードブロック・インラインのコード・画像・参照定義は変えない。url が不正なら null
 */
export const renameLink = (body, url, name = '') => {
  const u = normalizeUrl(url);
  const md = linkMarkdown(url, name);
  if (!u || !md) return null;
  const text = body ?? '';
  let res = '';
  let last = 0;
  for (const l of renameTargets(text)) {
    if (l.url !== u) continue;
    let rep = md;
    if (rep === u) {
      const rest = text.slice(l.end).split('\n')[0];
      const back = scanLinks(u + rest)[0];
      if (back?.start !== 0 || back.url !== u) rep = `<${u}>`;
    }
    res += text.slice(last, l.start) + rep;
    last = l.end;
  }
  return res + text.slice(last);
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
  if (host === 'docs.google.com' && path.startsWith('/spreadsheets'))
    return { kind: 'sheets', label: 'スプレッドシート' };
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
