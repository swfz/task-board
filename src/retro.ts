// retrospective スキルの出力（振り返り材料 `YYYY-MM-DD_YYYY-MM-DD.md`）から、Todo の経緯に使う項目を読む純粋ロジック。
// 読むのは `### アクションアイテム（Todo 貼り付け用）` の節だけ。
// - アクションアイテム: 節の中の最初の `#### ` の小見出しより前で、トップレベルの `- [.] ` 行と、その下のサブ項目。
//   コードブロックの中・外を問わない（古い振り返り材料にはコードブロックが無く、項目がコードブロックの外にある）。
//   同じファイルで照合キー（normalizeKey）が同じ項目は 1 件にまとめる（コードブロックの中と外に二重に書かれている場合）
// - 既存 Todo の更新候補: `` - `既存の本文` → 変更の提案 `` の行と、その下のサブ項目（`- 完了: ...` など）
//   バッククォートは 1 行に複数あることがある（` / ` や「と」で繋ぐ）。バッククォートの中に ` → ` が入ることもあるので、
//   先にバッククォートの範囲を読んでから矢印を探す
// - 既存 Todo にあり除外: `` - 説明 → 既存: `既存の本文`（注記） `` の行
// 矢印の無い行・先頭がバッククォートでない行（補足、「なし（…）」など）は項目に数えない。
// 通し番号はファイルの中の位置で振る（照合の結果や --from で変わると、冪等の印がずれるため）。

import { splitLines } from './eol.ts';
import { DATE_RE, normalizeKey } from './todo.ts';

export const RETRO_FILE_RE = /^(\d{4}-\d{2}-\d{2})_(\d{4}-\d{2}-\d{2})\.md$/;
const SECTION_RE = /^### アクションアイテム/;
/** 節の終わり（# / ## / ### の見出し） */
const SECTION_END_RE = /^#{1,3} /;
const SUBSECTION_RE = /^#### (.*)$/;
const FENCE_RE = /^\s*(```|~~~)/;
const TOP_TASK_RE = /^- \[.\] /;
const SUB_ITEM_RE = /^- ([^:：]{1,20})[:：]\s?(.*)$/;

export interface SubItem {
  /** 見出し（目的・背景・完了の定義・参考・完了 など） */
  label: string;
  text: string;
}

export interface RetroChildren {
  /** サブ項目の行（インデントを 1 段外したもの、そのまま） */
  lines: string[];
  /** `- 見出し: 内容` の形のサブ項目 */
  subItems: SubItem[];
}

export interface ActionItem extends RetroChildren {
  kind: 'action';
  /** ファイル内のアクションアイテムの通し番号（1 始まり） */
  no: number;
  /** Todo の行（`- [ ] 本文（会議名） [due:: ]`）そのまま */
  raw: string;
  /** コードブロックの中から読んだか */
  inCode: boolean;
}

export interface UpdateItem extends RetroChildren {
  kind: 'update';
  no: number;
  /** バッククォート内の既存の Todo の本文（1 行に複数あればそれぞれ） */
  targets: string[];
  /** 変更の提案（矢印の後ろ） */
  proposal: string;
}

export interface ExcludedItem {
  kind: 'excluded';
  no: number;
  /** 既存 Todo の本文（`既存:` のバッククォートの中） */
  target: string;
  /** 説明（矢印の前） */
  description: string;
}

export interface RetroFile {
  name: string;
  start: string;
  end: string;
  actions: ActionItem[];
  updates: UpdateItem[];
  excluded: ExcludedItem[];
}

/** ファイル名から期間を読む。合わなければ null */
export const parseRetroName = (name: string): { start: string; end: string } | null => {
  const m = name.match(RETRO_FILE_RE);
  if (!m || !DATE_RE.test(m[1]) || !DATE_RE.test(m[2])) return null;
  return { start: m[1], end: m[2] };
};

const indentOf = (line: string): number => line.match(/^[ \t]*/)![0].replace(/\t/g, '    ').length;

/**
 * lines[from] から続くインデント行（サブ項目）を集める。空行は挟んでもよい（最後の空行は含めない）。
 * 返す行は、最初のサブ項目のインデントの分だけ外したもの
 */
const collectChildren = (lines: string[], from: number, end: number): { children: RetroChildren; next: number } => {
  const raw: string[] = [];
  let i = from;
  let last = from;
  for (; i < end; i++) {
    const l = lines[i];
    if (l.trim() === '') continue;
    if (!/^[ \t]/.test(l)) break;
    raw.push(l);
    last = i + 1;
  }
  const base = raw.length ? indentOf(raw[0]) : 0;
  const out = raw.map((l) => {
    const n = Math.min(indentOf(l), base);
    // タブ混じりでも、先頭の空白を n 桁ぶんだけ外す
    let cut = 0;
    let w = 0;
    while (cut < l.length && w < n && (l[cut] === ' ' || l[cut] === '\t')) {
      w += l[cut] === '\t' ? 4 : 1;
      cut++;
    }
    return l.slice(cut).replace(/\s+$/, '');
  });
  const subItems: SubItem[] = [];
  for (const l of out) {
    const m = l.match(SUB_ITEM_RE);
    if (m) subItems.push({ label: m[1].trim(), text: m[2].trim() });
  }
  return { children: { lines: out, subItems }, next: last };
};

/**
 * `` - `a` / `b` → 提案 `` を読む。先頭のバッククォートの範囲を順に読み、範囲の外で最初の `→` を矢印とする。
 * 形が合わなければ null
 */
export const parseUpdateLine = (line: string): { targets: string[]; proposal: string } | null => {
  if (!line.startsWith('- `')) return null;
  const s = line.slice(2);
  const targets: string[] = [];
  let i = 0;
  for (;;) {
    if (s[i] !== '`') return null;
    const close = s.indexOf('`', i + 1);
    if (close < 0) return null;
    const t = s.slice(i + 1, close).trim();
    if (t) targets.push(t);
    i = close + 1;
    // 次のバッククォートか矢印まで（つなぎの「 / 」「と」「、」など）
    let j = i;
    while (j < s.length && s[j] !== '`' && s[j] !== '→') j++;
    if (j >= s.length) return null;
    if (s[j] === '→') {
      const proposal = s.slice(j + 1).trim();
      if (!proposal || targets.length === 0) return null;
      return { targets, proposal };
    }
    // つなぎの文字が長いものは、本文中にバッククォートがある別の形（補足など）とみなす
    if (s.slice(i, j).trim().length > 3) return null;
    i = j;
  }
};

const EXCLUDED_MARK = ' → 既存: `';

/** `` - 説明 → 既存: `本文`（注記） `` を読む。形が合わなければ null */
export const parseExcludedLine = (line: string): { description: string; target: string } | null => {
  if (!line.startsWith('- ')) return null;
  const at = line.indexOf(EXCLUDED_MARK);
  if (at < 0) return null;
  const description = line.slice(2, at).trim();
  const rest = line.slice(at + EXCLUDED_MARK.length);
  const close = rest.indexOf('`');
  if (close < 0) return null;
  const target = rest.slice(0, close).trim();
  if (!description || !target) return null;
  return { description, target };
};

/** 振り返り材料を 1 件読む。name はファイル名（期間と冪等の印に使う） */
export const parseRetro = (name: string, text: string): RetroFile => {
  const period = parseRetroName(name);
  if (!period) throw new Error(`振り返り材料のファイル名ではありません: ${name}`);
  const lines = splitLines(text);
  const out: RetroFile = { name, ...period, actions: [], updates: [], excluded: [] };
  const head = lines.findIndex((l) => SECTION_RE.test(l));
  if (head < 0) return out;
  let end = lines.length;
  for (let i = head + 1; i < lines.length; i++) {
    if (SECTION_END_RE.test(lines[i])) {
      end = i;
      break;
    }
  }

  let sub: string | null = null;
  let inCode = false;
  for (let i = head + 1; i < end; ) {
    const line = lines[i];
    if (!inCode) {
      const sm = line.match(SUBSECTION_RE);
      if (sm) {
        sub = sm[1].trim();
        i++;
        continue;
      }
    }
    if (FENCE_RE.test(line)) {
      inCode = !inCode;
      i++;
      continue;
    }
    // アクションアイテムは最初の小見出しより前だけ。コードブロックの中・外を問わない
    if (sub === null && TOP_TASK_RE.test(line)) {
      const { children, next } = collectChildren(lines, i + 1, end);
      const raw = line.replace(/\s+$/, '');
      const key = normalizeKey(raw);
      const dup = out.actions.find((a) => normalizeKey(a.raw) === key);
      if (!dup) {
        out.actions.push({ kind: 'action', no: out.actions.length + 1, raw, inCode, ...children });
      } else if (dup.lines.length === 0 && children.lines.length > 0) {
        // 先に読んだ方にサブ項目が無ければ、後ろのサブ項目を使う
        dup.lines = children.lines;
        dup.subItems = children.subItems;
      }
      i = Math.max(next, i + 1);
      continue;
    }
    if (inCode) {
      i++;
      continue;
    }
    if (sub?.startsWith('既存 Todo の更新候補')) {
      const u = parseUpdateLine(line);
      if (u) {
        const { children, next } = collectChildren(lines, i + 1, end);
        out.updates.push({ kind: 'update', no: out.updates.length + 1, ...u, ...children });
        i = Math.max(next, i + 1);
        continue;
      }
    } else if (sub?.startsWith('既存 Todo にあり除外')) {
      const x = parseExcludedLine(line);
      if (x) out.excluded.push({ kind: 'excluded', no: out.excluded.length + 1, ...x });
    }
    i++;
  }
  return out;
};

/** 本文末尾の全角括弧の中身（会議名など）。due・ID・blockid は除いて見る。無ければ null */
export const meetingOf = (body: string): string | null => {
  const m = body.trim().match(/（([^（）]*)）$/);
  return m && m[1].trim() ? m[1].trim() : null;
};
