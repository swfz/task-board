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

