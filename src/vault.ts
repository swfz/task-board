// Vault のファイル操作。パスは必ず Vault 配下に正規化し、書き込みは対象の 1 行だけにする。
// 改行コードは eol.ts の規則で扱う（読むときは `\r` を除き、書くときはファイルの改行コードを保つ）。

import { mkdir, readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { join, normalize, relative, sep } from 'node:path';
import type { NoteLines } from './eol.ts';
import { deleteLines, hasLineBreak, insertLines, joinLines, parseLines, splitLines } from './eol.ts';
import { mapLimit } from './pool.ts';
import { extractTaskIds } from './taskid.ts';
import type { TodoBlock } from './todo.ts';
import { blockSpan, DATE_RE, insertIndex, InvalidInputError, taskIdOf, todoBlocks, withTaskId } from './todo.ts';

export class ConflictError extends Error {}
export class NotFoundError extends Error {}

export interface NoteFile {
  date: string;
  /** ファイルの内容（改行コードはそのまま） */
  content: string;
  /** 行（`\r` を除いたもの） */
  lines: string[];
  mtime: number;
}

const NOTE_FILE_RE = /^(\d{4}-\d{2}-\d{2})\.md$/;
const INDEX_TTL_MS = 30_000;
/** ID の採番で全デイリーノートを読むときの同時実行数（/mnt/c の 9p では 1 件ずつだと遅い。64 件ずつの stat で約 0.45 秒） */
export const TASK_ID_SCAN_CONCURRENCY = 48;

const timestamp = (d = new Date()): string => {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(
    d.getSeconds(),
  )}`;
};

/** 画面で見たブロック（タスク行の行番号・全文・空行を除いたサブ項目） */
export interface BlockRef {
  line: number;
  original: string;
  children: string[];
}

/** その行がタスク行で、全文とサブ項目（空行を除く）が一致するか。deleteTask と同じ照合 */
const sameBlock = (lines: string[], ref: BlockRef): boolean => {
  if (!Number.isInteger(ref.line) || ref.line < 0 || ref.line >= lines.length) return false;
  if (lines[ref.line] !== ref.original || !ref.original.startsWith('- [')) return false;
  const [start, end] = blockSpan(lines, ref.line);
  const current = lines.slice(start + 1, end).filter((l) => l.trim() !== '');
  return current.length === ref.children.length && current.every((l, i) => l === ref.children[i]);
};

const isExists = (e: unknown): boolean => (e as NodeJS.ErrnoException)?.code === 'EEXIST';

/** order が 0..n-1 の並べ替え（重複・欠け・範囲外・整数以外が無い）か */
export const assertPermutation = (order: unknown, n: number): void => {
  if (!Array.isArray(order) || order.length !== n) throw new InvalidInputError('order の件数がブロック数と合いません');
  const seen = new Set<number>();
  for (const v of order) {
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v >= n || seen.has(v)) {
      throw new InvalidInputError('order が 0..n-1 の並べ替えになっていません');
    }
    seen.add(v);
  }
};

/**
 * `## Todo` の各ブロックが元々占めていた位置（スロット、blockSpan の範囲）に、order の順でブロックの中身を入れ直した行。
 * ブロックの外の行（空行・地の文・小見出し・どのブロックにも属さないインデント行）は元の位置のまま残す。
 * order は 0..n-1 の並べ替えであること（呼び出し側で確かめる）
 */
export const reorderLines = (lines: string[], order: number[]): string[] => {
  const spans = todoBlocks(lines).map((b) => blockSpan(lines, b.line));
  if (spans.length === 0) return [...lines];
  const out = lines.slice(0, spans[0][0]);
  spans.forEach(([, end], k) => {
    const [s0, s1] = spans[order[k]];
    out.push(...lines.slice(s0, s1));
    const nextStart = k + 1 < spans.length ? spans[k + 1][0] : lines.length;
    out.push(...lines.slice(end, nextStart));
  });
  return out;
};

/** 今のノートの todoBlocks が、画面で見ていた全ブロックと件数・行番号・行の全文・サブ項目まで一致するか */
const sameBlocks = (current: TodoBlock[], blocks: BlockRef[]): boolean =>
  current.length === blocks.length &&
  current.every(
    (b, i) =>
      b.line === blocks[i].line &&
      b.raw === blocks[i].original &&
      b.children.length === blocks[i].children.length &&
      b.children.every((c, k) => c === blocks[i].children[k]),
  );

/** ID を付ける予定（行番号は 0 始まり） */
export interface TaskIdPlan {
  line: number;
  id: string;
}

/**
 * ID の無いタスク行のうち target が true のものに、newId で採番した ID を割り当てる予定を作る（書き込みはしない）。
 * blocks は todoBlocks の結果か、画面で見ていた BlockRef
 */
export const planTaskIds = (
  blocks: { line: number; original: string }[],
  target: (raw: string) => boolean,
  newId: () => string,
): TaskIdPlan[] =>
  blocks.filter((b) => taskIdOf(b.original) === null && target(b.original)).map((b) => ({ line: b.line, id: newId() }));

export class Vault {
  readonly root: string;
  readonly backupDir: string;
  readonly noteDir: string;
  private dates: string[] = [];
  private datesSig = '';
  private noteCache = new Map<string, NoteFile>();
  /** ノートごとの `[id:: ]` の値。readNote が同じオブジェクトを返す間（mtime が同じ間）だけ有効 */
  private idCache = new WeakMap<NoteFile, string[]>();
  private fileIndex: Map<string, string[]> | null = null;
  private fileIndexAt = 0;
  private indexing: Promise<void> | null = null;
  private warming: Promise<void> | null = null;

  constructor(root: string, backupDir: string) {
    this.root = normalize(root).replace(/\/+$/, '');
    this.backupDir = backupDir;
    this.noteDir = join(this.root, 'daily_note');
  }

  /** Vault 配下の相対パスを絶対パスにする。外へ出るもの・ドットで始まる要素（.obsidian など）を含むものは null */
  safePath(rel: string): string | null {
    if (rel.includes('\0')) return null;
    const abs = normalize(join(this.root, rel));
    const r = relative(this.root, abs);
    if (r === '' || r.startsWith('..') || r.startsWith(sep)) return null;
    if (r.split(sep).some((p) => p.startsWith('.'))) return null;
    return abs;
  }

  notePath(date: string): string {
    if (!DATE_RE.test(date)) throw new NotFoundError(`不正な日付: ${date}`);
    return join(this.noteDir, `${date}.md`);
  }

  /** `YYYY-MM-DD.md` に一致するデイリーノートの日付（昇順）。ディレクトリの mtime が変わったときだけ読み直す */
  async listDates(): Promise<string[]> {
    const st = await stat(this.noteDir);
    const sig = String(st.mtimeMs);
    if (sig === this.datesSig) return this.dates;
    const out: string[] = [];
    for (const e of await readdir(this.noteDir, { withFileTypes: true })) {
      const m = e.name.match(NOTE_FILE_RE);
      if (m && e.isFile()) out.push(m[1]);
    }
    this.dates = out.sort();
    this.datesSig = sig;
    return this.dates;
  }

  /** mtime と size が同じならキャッシュを返す */
  async readNote(date: string): Promise<NoteFile> {
    const path = this.notePath(date);
    const st = await stat(path);
    const cached = this.noteCache.get(date);
    if (cached && cached.mtime === st.mtimeMs && Buffer.byteLength(cached.content) === st.size) return cached;
    const content = await readFile(path, 'utf8');
    const note = { date, content, lines: splitLines(content), mtime: st.mtimeMs };
    this.noteCache.set(date, note);
    return note;
  }

  /** ノートの mtime。無ければ null（履歴キャッシュの検証用。中身は読まない） */
  async noteMtime(date: string): Promise<number | null> {
    try {
      return (await stat(this.notePath(date))).mtimeMs;
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
      throw e;
    }
  }

  /** 今日以前で `## Todo` にブロックがある最も新しいノート（新しい順に lookback 件まで見る） */
  async findLatest(today: string, lookback = 7): Promise<string | null> {
    const dates = (await this.listDates())
      .filter((d) => d <= today)
      .reverse()
      .slice(0, lookback);
    for (const d of dates) {
      const note = await this.readNote(d);
      if (todoBlocks(note.lines).length > 0) return d;
    }
    return null;
  }

  /** carry-todos と同じ `<date>.<timestamp>.md`。同じ秒に複数回書くときは連番を足し、既存のバックアップを上書きしない */
  private async backup(date: string, content: string): Promise<string> {
    await mkdir(this.backupDir, { recursive: true });
    const ts = timestamp();
    for (let n = 0; ; n++) {
      const path = join(this.backupDir, n === 0 ? `${date}.${ts}.md` : `${date}.${ts}-${n}.md`);
      try {
        await writeFile(path, content, { flag: 'wx' });
        return path;
      } catch (e) {
        if (!isExists(e)) throw e;
      }
    }
  }

  /** 読んだ時点から変わっていないことを書く直前に確かめる（Obsidian の保存と重なったときに上書きしない） */
  private async assertUnchanged(path: string, content: string): Promise<void> {
    if ((await readFile(path, 'utf8')) !== content) {
      throw new ConflictError('ノートが外部で変更されています。再読み込みしてください');
    }
  }

  /** 行番号と元の行の全文で対象を特定して 1 行だけ書き換える。一致しなければ ConflictError */
  async replaceLine(date: string, lineNo: number, original: string, next: string): Promise<void> {
    if (hasLineBreak(next)) throw new Error('改行を含む行は書けません');
    const path = this.notePath(date);
    const content = await readFile(path, 'utf8');
    const doc = parseLines(content);
    const { lines } = doc;
    if (!Number.isInteger(lineNo) || lineNo < 0 || lineNo >= lines.length || lines[lineNo] !== original) {
      throw new ConflictError('ノートが外部で変更されています。再読み込みしてください');
    }
    if (original === next) return;
    const nextLines = [...lines];
    nextLines[lineNo] = next;
    await this.writeIfChanged(date, path, content, { lines: nextLines, seps: doc.seps });
  }

  /**
   * 行番号と元の行の全文で対象を特定し、そのタスク行とサブ項目を消す。
   * サブ項目も画面で見た内容（children）と一致しなければ ConflictError（見ていない行を消さないため）
   */
  async deleteTask(date: string, lineNo: number, original: string, children: string[]): Promise<void> {
    const path = this.notePath(date);
    const content = await readFile(path, 'utf8');
    const doc = parseLines(content);
    const { lines } = doc;
    if (!Number.isInteger(lineNo) || lineNo < 0 || lineNo >= lines.length || lines[lineNo] !== original) {
      throw new ConflictError('ノートが外部で変更されています。再読み込みしてください');
    }
    if (!original.startsWith('- [')) throw new Error('タスク行ではありません');
    const [start, end] = blockSpan(lines, lineNo);
    const current = lines.slice(start + 1, end).filter((l) => l.trim() !== '');
    if (current.length !== children.length || current.some((l, i) => l !== children[i])) {
      throw new ConflictError('サブ項目が外部で変更されています。再読み込みしてください');
    }
    await this.writeIfChanged(date, path, content, deleteLines(doc, start, end));
  }

  /**
   * 画面で選んだ複数のタスクを、サブ項目ごと 1 回の書き込みで消す（バックアップも 1 回）。
   * blocks は消すブロックだけ（画面で見た行番号・全文・空行を除いたサブ項目）。空・行番号の重複・
   * ノートの `## Todo` のブロック数より多い指定は InvalidInputError。書く直前に読み直し、各ブロックが `## Todo` の
   * タスク行で、全文とサブ項目まで一致しなければ（1 つでも）ConflictError にして何も書かない。
   * 行番号は後ろのブロックから消す（前のブロックの行番号がずれない）。間の空行・地の文・小見出しは残す
   */
  async deleteTasks(date: string, blocks: BlockRef[]): Promise<void> {
    if (blocks.length === 0) throw new InvalidInputError('消すタスクがありません');
    const lineSet = new Set(blocks.map((b) => b.line));
    if (lineSet.size !== blocks.length) throw new InvalidInputError('同じタスクが重複しています');
    const path = this.notePath(date);
    const content = await readFile(path, 'utf8');
    const doc = parseLines(content);
    const { lines } = doc;
    const taskLines = new Set(todoBlocks(lines).map((b) => b.line));
    if (blocks.length > taskLines.size) throw new InvalidInputError('消すタスクが多すぎます');
    if (blocks.some((b) => !taskLines.has(b.line) || !sameBlock(lines, b))) {
      throw new ConflictError('ノートが外部で変更されています。再読み込みしてください');
    }
    const spans = blocks.map((b) => blockSpan(lines, b.line)).sort((a, b) => b[0] - a[0]);
    const next = spans.reduce((d, [start, end]) => deleteLines(d, start, end), doc);
    await this.writeIfChanged(date, path, content, next);
  }

  /**
   * タスクのブロック（タスク行とサブ項目）を、todoBlocks 上で隣のブロックと入れ替える。
   * 動かすタスクと隣のタスクの両方が、画面で見た内容（行・サブ項目）と一致し、隣り合っていなければ ConflictError。
   * 入れ替えるのは 2 つのブロックの中身だけで、間の空行・地の文・小見出しなどは元の位置に残す（reorderLines と同じ書き換え）
   */
  async moveTask(date: string, direction: 'up' | 'down', task: BlockRef, neighbor: BlockRef): Promise<void> {
    const path = this.notePath(date);
    const content = await readFile(path, 'utf8');
    const { lines, seps } = parseLines(content);
    const blocks = todoBlocks(lines);
    const idx = blocks.findIndex((b) => b.line === task.line);
    if (idx < 0 || !sameBlock(lines, task)) {
      throw new ConflictError('ノートが外部で変更されています。再読み込みしてください');
    }
    const j = direction === 'up' ? idx - 1 : idx + 1;
    if (j < 0 || j >= blocks.length) {
      throw new InvalidInputError(
        direction === 'up' ? '先頭のタスクは上へ動かせません' : '末尾のタスクは下へ動かせません',
      );
    }
    if (blocks[j].line !== neighbor.line || !sameBlock(lines, neighbor)) {
      throw new ConflictError('隣のタスクが外部で変更されています。再読み込みしてください');
    }
    const order = blocks.map((_, i) => i);
    [order[idx], order[j]] = [order[j], order[idx]];
    await this.writeIfChanged(date, path, content, { lines: reorderLines(lines, order), seps });
  }

  /**
   * `## Todo` のブロック全体を order の順に並べ替える。order[k] は「k 番目のスロットに入れる元のブロックの添字」。
   * blocks は画面で見ていた全ブロック（並び順のまま）。書く直前に読み直した todoBlocks と、件数・行番号・行の全文・
   * サブ項目まで完全に一致しなければ ConflictError。order が 0..n-1 の並べ替えでなければ InvalidInputError。
   * 並びが変わらなければ何も書かない（バックアップも取らない）
   */
  async reorderTasks(date: string, blocks: BlockRef[], order: number[]): Promise<void> {
    assertPermutation(order, blocks.length);
    const path = this.notePath(date);
    const content = await readFile(path, 'utf8');
    const { lines, seps } = parseLines(content);
    if (!sameBlocks(todoBlocks(lines), blocks)) {
      throw new ConflictError('ノートが外部で変更されています。再読み込みしてください');
    }
    // 行数は変わらないので、改行コードは位置ごとに元のまま（混在ファイルでは改行コードは行ではなく位置に残る）
    await this.writeIfChanged(date, path, content, { lines: reorderLines(lines, order), seps });
  }

  /**
   * plan のとおり、タスク行に `[id:: ]` を足す（ID 以外の部分は変えない）。
   * blocks は画面で見ていた全ブロック。reorderTasks と同じく、書く直前に読み直した todoBlocks と完全に一致しなければ
   * ConflictError。plan の行が blocks に無い、またはすでに ID がある行なら InvalidInputError。
   * 何も変わらなければ書かない（バックアップも取らない）
   */
  async applyTaskIds(date: string, blocks: BlockRef[], plan: TaskIdPlan[]): Promise<void> {
    const path = this.notePath(date);
    const content = await readFile(path, 'utf8');
    const { lines, seps } = parseLines(content);
    if (!sameBlocks(todoBlocks(lines), blocks)) {
      throw new ConflictError('ノートが外部で変更されています。再読み込みしてください');
    }
    const next = [...lines];
    for (const p of plan) {
      const b = blocks.find((x) => x.line === p.line);
      if (!b || taskIdOf(b.original) !== null)
        throw new InvalidInputError(`${p.line + 1} 行目には ID を付けられません`);
      next[p.line] = withTaskId(b.original, p.id);
    }
    await this.writeIfChanged(date, path, content, { lines: next, seps });
  }

  /**
   * 過去のノートの遡り付与（`pnpm assign-ids -- --backfill`）用。読んだ時点の内容（expected）から、
   * `## Todo` のトップレベルのタスク行だけを edits のとおり書き換え、1 回で書く。
   * 今のファイルが expected と違えば ConflictError（呼び出し側で「変更されていたため飛ばした」として数える）。
   * 編集の対象がトップレベルのタスク行でない・元の行と違う・改行を含むなら InvalidInputError。
   * 何も変わらなければ書かない（バックアップも取らない）
   */
  async rewriteTaskLines(
    date: string,
    expected: string,
    edits: { line: number; original: string; next: string }[],
  ): Promise<void> {
    const path = this.notePath(date);
    const content = await readFile(path, 'utf8');
    if (content !== expected) throw new ConflictError('ノートが外部で変更されています');
    const { lines, seps } = parseLines(content);
    const taskLines = new Set(todoBlocks(lines).map((b) => b.line));
    const next = [...lines];
    for (const e of edits) {
      if (!taskLines.has(e.line) || lines[e.line] !== e.original || hasLineBreak(e.next)) {
        throw new InvalidInputError(`${e.line + 1} 行目は書き換えられません`);
      }
      next[e.line] = e.next;
    }
    await this.writeIfChanged(date, path, content, { lines: next, seps });
  }

  /**
   * 全デイリーノートに書かれている `[id:: ]` の値（重複の確認用。Todo の範囲に限らない）。
   * 温め（warmTaskIds）が実行中ならその完了を待ち、そのあと自分でも走査する。温めは呼び出しより前に始まっており、
   * その後の書き込みを見落とし得るため、結果は共有しない（温めでキャッシュが埋まるので、2 回目の走査は stat だけで済む）
   */
  async taskIdsInNotes(): Promise<Set<string>> {
    if (this.warming) await this.warming.catch(() => undefined);
    return this.scanTaskIds();
  }

  /**
   * taskIdsInNotes のキャッシュを裏で温める（サーバーの起動直後に 1 回呼ぶ）。実行中ならその Promise を返し、二重に読まない。
   * 失敗は呼び出し側で扱う（次の呼び出しには影響を残さない）
   */
  warmTaskIds(): Promise<void> {
    this.warming ??= this.scanTaskIds()
      .then(() => undefined)
      .finally(() => (this.warming = null));
    return this.warming;
  }

  /** ノートを同時に TASK_ID_SCAN_CONCURRENCY 件まで並列に読み（stat と、変わったものだけ readFile）、ID を集める */
  private async scanTaskIds(): Promise<Set<string>> {
    const notes = await mapLimit(await this.listDates(), TASK_ID_SCAN_CONCURRENCY, (d) => this.readNote(d));
    const out = new Set<string>();
    for (const note of notes) {
      let ids = this.idCache.get(note);
      if (!ids) {
        ids = extractTaskIds(note.content);
        this.idCache.set(note, ids);
      }
      for (const id of ids) out.add(id);
    }
    return out;
  }

  /**
   * 書き換え後の行を元の区切り（改行コード）で繋ぎ、元と同じなら何もしない。
   * 違えばバックアップを取り、読んだ時点から変わっていないことを確かめて書く
   */
  private async writeIfChanged(date: string, path: string, content: string, next: NoteLines): Promise<void> {
    const text = joinLines(next);
    if (text === content) return;
    await this.backup(date, content);
    await this.assertUnchanged(path, content);
    await writeFile(path, text);
    this.noteCache.delete(date);
  }

  /** `## Todo` のリスト末尾（carry-todos と同じ位置）に 1 行追加する */
  async insertTask(date: string, line: string): Promise<number> {
    if (hasLineBreak(line)) throw new Error('改行を含む行は書けません');
    const path = this.notePath(date);
    const content = await readFile(path, 'utf8');
    const doc = parseLines(content);
    const at = insertIndex(doc.lines);
    if (at === null) throw new NotFoundError('「## Todo」見出しがありません');
    await this.writeIfChanged(date, path, content, insertLines(doc, at, [line]));
    return at;
  }

  private async buildIndex(): Promise<void> {
    const index = new Map<string, string[]>();
    const walk = async (dir: string): Promise<void> => {
      for (const e of await readdir(dir, { withFileTypes: true })) {
        if (e.name.startsWith('.')) continue;
        const abs = join(dir, e.name);
        if (e.isDirectory()) await walk(abs);
        else if (e.isFile() && e.name.endsWith('.md')) {
          const base = e.name.slice(0, -3).toLowerCase();
          index.set(base, [...(index.get(base) ?? []), relative(this.root, abs)]);
        }
      }
    };
    await walk(this.root);
    this.fileIndex = index;
    this.fileIndexAt = Date.now();
  }

  private async ensureIndex(force: boolean): Promise<void> {
    const stale = !this.fileIndex || (force && Date.now() - this.fileIndexAt > INDEX_TTL_MS);
    if (!stale) return;
    this.indexing ??= this.buildIndex().finally(() => (this.indexing = null));
    await this.indexing;
  }

  /** ファイルが存在し、シンボリックリンクを解決しても Vault 配下にあるか */
  private async isFile(abs: string): Promise<boolean> {
    try {
      if (!(await stat(abs)).isFile()) return false;
      const real = await realpath(abs);
      const rootReal = await realpath(this.root);
      return real.startsWith(rootReal + sep);
    } catch {
      return false;
    }
  }

  /**
   * wikilink のリンク先を Vault ルートからの相対パスにする。解決できなければ null。
   * `|alias` と `#heading` を落とし、パス指定（.md の有無）→ ファイル名だけの指定、の順に探す
   */
  async resolveLink(target: string, fromDir = 'daily_note'): Promise<string | null> {
    const name = target.split('|')[0].split('#')[0].trim();
    if (!name) return null;
    const withExt = name.endsWith('.md') ? name : `${name}.md`;
    for (const rel of [withExt, join(fromDir, withExt)]) {
      const abs = this.safePath(rel);
      if (abs && (await this.isFile(abs))) return relative(this.root, abs);
    }
    if (name.includes('/')) return null;
    const base = withExt.slice(0, -3).toLowerCase();
    await this.ensureIndex(false);
    let hits = this.fileIndex?.get(base);
    if (!hits) {
      await this.ensureIndex(true);
      hits = this.fileIndex?.get(base);
    }
    if (!hits || hits.length === 0) return null;
    // パスが短いものを優先する
    return [...hits].sort((a, b) => a.length - b.length || a.localeCompare(b))[0];
  }

  async readVaultNote(rel: string): Promise<string> {
    const abs = this.safePath(rel);
    if (!abs?.endsWith('.md') || !(await this.isFile(abs))) throw new NotFoundError(`ノートがありません: ${rel}`);
    // 表示用。画面（frontmatter の除去など）は LF 前提なので、CRLF を LF にして返す
    return splitLines(await readFile(abs, 'utf8')).join('\n');
  }

  async statVaultNote(rel: string): Promise<number | null> {
    const abs = this.safePath(rel);
    if (!abs) return null;
    try {
      return (await stat(abs)).mtimeMs;
    } catch {
      return null;
    }
  }
}
