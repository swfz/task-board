// ノートの改行コードの扱いをまとめる。デイリーノートには LF・CRLF・両者の混在がある（Obsidian / 編集環境の違い）。
// - 読む: CRLF と LF を同じに扱う。行は `\r?\n` で区切り、行の中身に `\r` を残さない（todoRange・照合キーなどが LF と同じに動く）
// - 書く: ファイルの改行コードを保つ。行と行の間の区切り（`\n` か `\r\n`）を位置ごとに持ち、書き戻すときに同じ区切りで繋ぐ
//     - 行数が変わらない書き換え（行の書き換え・ID 付与・並べ替え）は、元の区切りをその位置のまま使う
//     - 追加は挿入位置の直前の区切り（前の行の後ろの区切り）を使う。末尾改行の無い最終行の後ろに足すときはその前の区切り、
//       先頭に足すときは直後の区切り、区切りが 1 つも無ければ `\n`
//     - 削除は消した行の後ろの区切りを一緒に消す（最終行まで消すときは前の区切りを消し、末尾改行の有無を保つ）
//   混在ファイルでも同じ規則で書くので、書き換えていない行の改行コードは変わらない
// 行番号は `split('\n')` と同じ（末尾改行があれば最後に空の行が 1 つある）。

export interface NoteLines {
  lines: string[];
  /** seps[i] は lines[i] と lines[i + 1] の間の区切り。常に lines.length - 1 個 */
  seps: string[];
}

const SEP_RE = /\r?\n/;
const SEP_RE_G = /\r?\n/g;

/** 行に分ける（区切りは捨てる）。読むだけの処理に使う */
export const splitLines = (text: string): string[] => text.split(SEP_RE);

/** 行と区切りに分ける。書き戻す処理に使う */
export const parseLines = (text: string): NoteLines => ({
  lines: text.split(SEP_RE),
  seps: text.match(SEP_RE_G) ?? [],
});

/** 行を区切りで繋ぐ。seps の数が lines.length - 1 でなければエラー（行数の変わる編集は insertLines / deleteLines を使う） */
export const joinLines = ({ lines, seps }: NoteLines): string => {
  if (seps.length !== lines.length - 1) throw new Error('行と改行の数が合いません');
  let out = lines[0] ?? '';
  for (let i = 1; i < lines.length; i++) out += seps[i - 1] + lines[i];
  return out;
};

/** 行が改行（`\r` / `\n`）を含まないか。含めば書けない */
export const hasLineBreak = (s: string): boolean => /[\r\n]/.test(s);

/**
 * at の位置（at 番目の行の前）に行を足す。区切りは seps[at - 1]（前の行の後ろの区切り）を使う。
 * それが無ければ（先頭・末尾改行の無い最終行の後ろ）、直後の区切り → 最後の区切り → `\n` の順で選ぶ
 */
export const insertLines = (doc: NoteLines, at: number, added: string[]): NoteLines => {
  const { lines, seps } = doc;
  if (!Number.isInteger(at) || at < 0 || at > lines.length) throw new Error('挿入位置が範囲外です');
  const sep = seps[at - 1] ?? seps[at] ?? seps[seps.length - 1] ?? '\n';
  const k = Math.max(at - 1, 0);
  return {
    lines: [...lines.slice(0, at), ...added, ...lines.slice(at)],
    seps: [...seps.slice(0, k), ...added.map(() => sep), ...seps.slice(k)],
  };
};

/** [start, end) の行を消す。消した行の後ろの区切りを消す。最終行まで消すときは前の区切りを消す（末尾改行の有無を保つ） */
export const deleteLines = (doc: NoteLines, start: number, end: number): NoteLines => {
  const { lines, seps } = doc;
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > lines.length || start >= end) {
    throw new Error('削除範囲が不正です');
  }
  if (start === 0 && end === lines.length) return { lines: [''], seps: [] };
  const [s0, s1] = end < lines.length ? [start, end] : [start - 1, end - 1];
  return { lines: [...lines.slice(0, start), ...lines.slice(end)], seps: [...seps.slice(0, s0), ...seps.slice(s1)] };
};
