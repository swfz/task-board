// 振り返り材料（retrospective スキルの出力）から、タスクの経緯（目的・背景・完了の定義・参考）と作業ログを、
// ローカルのコンテキスト（TASK_CONTEXT_DIR）へ取り込む CLI。
//
//   pnpm import-retro -- --dry-run                   # 件数だけを出す（何も書かない）
//   pnpm import-retro                                # 書き込む
//   pnpm import-retro -- --from 2026-11-01           # 終了日が 2026-11-01 以降の振り返り材料だけ
//   pnpm import-retro -- --dry-run --show-unmatched  # 不一致・曖昧・類似一致の本文もターミナルに出す
//
// - Vault のノートは読むだけで書かない。書くのはコンテキストだけ
// - 照合は「完全一致 → 文字 bigram の Jaccard 係数 0.75 以上」。1 位と 2 位の差が 0.05 未満なら曖昧として取り込まない
// - 候補の期間は、振り返り材料の開始日の 3 日前から終了日の 14 日後まで
//     - アクションアイテム: その期間に「初めて現れた」行
//     - 更新候補・除外: その期間に「ある」行（既存の Todo を指すので、初めて現れたのは期間より前のことが多い）
// - タスクは行の ID（`[id:: ]`）で特定する。ID の無い行は飛ばして数える
// - 書き込みは計画（planImport）と適用（applyImport）に分ける。dry-run は適用を飛ばすだけ
// - 既定の出力に本文は出さない（振り返り材料と Todo には人名や社内案件名が入るため）
// 環境変数はボードと同じ（OBSIDIAN_VAULT / TASK_CONTEXT_DIR / TASK_BOARD_BACKUP_DIR）と RETRO_DIR。

import { copyFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import type { TaskContext } from './context.ts';
import type { ActionItem, ExcludedItem, RetroFile, UpdateItem } from './retro.ts';
import { ContextStore, newId, newLogEntry, parse as parseContext, serialize } from './context.ts';
import { vaultRoot } from './env.ts';
import { similarity } from './match.ts';
import { meetingOf, parseRetro, parseRetroName } from './retro.ts';
import { DATE_RE, localDate, normalizeKey, parseTask, shiftDate, todoBlocks } from './todo.ts';
import { Vault } from './vault.ts';

export const SIMILARITY_THRESHOLD = 0.75;
export const AMBIGUOUS_MARGIN = 0.05;
export const WINDOW_BEFORE_DAYS = 3;
export const WINDOW_AFTER_DAYS = 14;

// ---------------------------------------------------------------------------
// Vault の索引

/** デイリーノートの Todo のトップレベルの 1 行 */
/**
 * import-retro の照合だけで使うキー。normalizeKey の結果から `[[...]]`（エイリアス付きも）と `#タグ` を除き、
 * 空白をまとめる。Todo を貼った後で行末にリンクやタグを足していても、振り返り材料の本文と一致させるため。
 * ボードの照合（normalizeKey）は変えない
 */
export const retroKey = (line: string): string =>
  normalizeKey(line)
    .replace(/\[\[[^\]]*\]\]/g, ' ')
    .replace(/(^|\s)#[^\s#[\]]+/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();

export interface Occurrence {
  date: string;
  /** ボードの照合キー（normalizeKey）。コンテキストの task に使う */
  key: string;
  /** 照合に使うキー（retroKey） */
  matchKey: string;
  taskId: string | null;
  checked: boolean;
}

export interface VaultIndex {
  /** 照合キー（retroKey） → 現れた行（日付の古い順、同じ日はノートの上から） */
  byKey: Map<string, Occurrence[]>;
  /** ID → 現れた行（日付の古い順） */
  byId: Map<string, Occurrence[]>;
  /** ボードが表示するノート（vault.findLatest(today)）。無ければ null */
  latest: string | null;
}

/** 全デイリーノートの Todo を読む（書き込みはしない） */
export const buildIndex = async (vault: Vault, today: string): Promise<VaultIndex> => {
  const byKey = new Map<string, Occurrence[]>();
  const byId = new Map<string, Occurrence[]>();
  for (const date of await vault.listDates()) {
    const note = await vault.readNote(date);
    for (const b of todoBlocks(note.lines)) {
      const t = parseTask(b.raw);
      const mk = retroKey(b.raw);
      const o: Occurrence = { date, key: t.key, matchKey: mk, taskId: t.taskId, checked: t.checked };
      byKey.set(mk, [...(byKey.get(mk) ?? []), o]);
      if (t.taskId) byId.set(t.taskId, [...(byId.get(t.taskId) ?? []), o]);
    }
  }
  return { byKey, byId, latest: await vault.findLatest(today) };
};

// ---------------------------------------------------------------------------
// 照合

export type MatchKind = 'exact' | 'similar' | 'ambiguous' | 'unmatched' | 'noId';

export interface MatchResult {
  kind: MatchKind;
  /** exact / similar のときのタスクの ID */
  taskId?: string;
  /** 照合したキー（exact / similar / noId） */
  key?: string;
  score?: number;
}

export interface Window {
  from: string;
  to: string;
}

export const windowOf = (r: { start: string; end: string }): Window => ({
  from: shiftDate(r.start, -WINDOW_BEFORE_DAYS),
  to: shiftDate(r.end, WINDOW_AFTER_DAYS),
});

const inWindow = (d: string, w: Window): boolean => d >= w.from && d <= w.to;

/**
 * キーの候補の行（mode=first: 初めて現れた日が期間内なら、その日以降の行。mode=present: 期間内の行）。
 * 候補にならなければ null
 */
const candidateLines = (occ: Occurrence[], w: Window, mode: 'first' | 'present'): Occurrence[] | null => {
  if (mode === 'first') return inWindow(occ[0].date, w) ? occ : null;
  const inside = occ.filter((o) => inWindow(o.date, w));
  return inside.length ? inside : null;
};

/**
 * text（照合キー）を Vault の Todo と照合する。
 * - 完全一致を優先し、無ければ Jaccard 係数が SIMILARITY_THRESHOLD 以上のもの
 * - キーはその行の ID に置き換えて比べる（同じタスクの言い直し前後のキーは 1 つにまとめる）。
 *   1 位と 2 位の差が AMBIGUOUS_MARGIN 未満なら曖昧
 * - 候補の行に ID が無ければ noId
 */
export const matchKey = (key: string, index: VaultIndex, w: Window, mode: 'first' | 'present'): MatchResult => {
  const resolve = (k: string): { id: string | null } | null => {
    const occ = index.byKey.get(k);
    if (!occ) return null;
    const lines = candidateLines(occ, w, mode);
    if (!lines) return null;
    return { id: lines.find((o) => o.taskId)?.taskId ?? null };
  };

  const exact = resolve(key);
  if (exact) {
    return exact.id ? { kind: 'exact', taskId: exact.id, key, score: 1 } : { kind: 'noId', key, score: 1 };
  }
  // 同じキーの行が期間の外にだけあるなら、新規でない（または期間外の）タスクなので、ほかのタスクへの類似一致に流さない
  if (index.byKey.has(key)) return { kind: 'unmatched' };

  // 候補ごとの最高点。ID の無いキーはキーごとに別の候補とする
  const best = new Map<string, { id: string | null; key: string; score: number }>();
  for (const k of index.byKey.keys()) {
    const score = similarity(key, k);
    if (score < SIMILARITY_THRESHOLD) continue;
    const r = resolve(k);
    if (!r) continue;
    const slot = r.id ? `id:${r.id}` : `key:${k}`;
    const cur = best.get(slot);
    if (!cur || score > cur.score) best.set(slot, { id: r.id, key: k, score });
  }
  const ranked = [...best.values()].sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));
  if (ranked.length === 0) return { kind: 'unmatched' };
  if (ranked.length >= 2 && ranked[0].score - ranked[1].score < AMBIGUOUS_MARGIN) {
    return { kind: 'ambiguous', score: ranked[0].score };
  }
  const top = ranked[0];
  return top.id
    ? { kind: 'similar', taskId: top.id, key: top.key, score: top.score }
    : { kind: 'noId', key: top.key, score: top.score };
};

// ---------------------------------------------------------------------------
// 計画

/** 照合した項目 1 件（出力・--show-unmatched 用） */
export interface ItemResult {
  file: string;
  /** 'action' の通し番号は冪等の印にも使う */
  kind: 'action' | 'update' | 'excluded';
  no: number;
  /** 照合に使った本文（アクションアイテムは Todo の行、更新候補・除外はバッククォート内の本文） */
  text: string;
  match: MatchResult;
}

/** コンテキスト 1 件への変更 */
export interface ContextChange {
  /** 書き込み後のコンテキスト */
  next: TaskContext;
  /** 新しく作るか */
  created: boolean;
  /** 計画を作ったときに読んだファイルの内容（新規なら null）。書く直前にこれと比べる */
  original: string | null;
  sections: number;
  logs: number;
}

export interface ImportPlan {
  files: number;
  /** コードブロックの外から読んだアクションアイテムの数（古い形式の振り返り材料） */
  outsideCodeItems: number;
  items: ItemResult[];
  changes: ContextChange[];
  /** 印がすでにあり、飛ばした節の数 */
  skippedSections: number;
  /** 同じ日付・同じ文がすでにあり、飛ばした作業ログの数 */
  skippedLogs: number;
  /** log が読めないコンテキストに足さなかった作業ログの数 */
  unreadableLogs: number;
}

/** 冪等の印 */
export const markerOf = (file: string, no: number): string => `<!-- retro:${file}#${no} -->`;

/** 経緯の節（印を含む） */
const sectionContent = (end: string, item: ActionItem): string =>
  `${[`## 経緯（振り返り ${end}）`, ...item.lines].join('\n')}\n`;

export const sectionOf = (file: string, end: string, item: ActionItem): string =>
  `${markerOf(file, item.no)}\n${sectionContent(end, item)}`;

/** ユーザーの本文を変えずに末尾へ節を足す */
export const appendSection = (body: string, section: string): string => {
  if (body.trim() === '') return section;
  const base = body.endsWith('\n') ? body : `${body}\n`;
  return `${base}\n${section}`;
};

export const actionLogText = (item: ActionItem): string => {
  const meeting = meetingOf(parseTask(item.raw).body);
  return meeting ? `振り返りで Todo 化（${meeting}）` : '振り返りで Todo 化';
};
export const updateLogText = (item: UpdateItem): string => `振り返りの更新候補: ${oneLine(item.proposal)}`;
export const excludedLogText = (item: ExcludedItem): string => `振り返りで再登場: ${oneLine(item.description)}`;
const oneLine = (s: string): string => s.replace(/[\r\n]+/g, ' ').trim();

/** 新しく作るコンテキストの status。ボードの照合（reconcile）と同じ結果になるようにする */
export const initialStatus = (lines: Occurrence[], latest: string | null): TaskContext['status'] => {
  const last = lines[lines.length - 1];
  if (last.checked) return 'done';
  if (latest !== null && lines.some((o) => o.date === latest)) return 'active';
  // 途中で消えたタスク。orphan にすると「未紐付け」一覧を埋めるので deleted にする
  return 'deleted';
};

interface Draft {
  ctx: TaskContext;
  created: boolean;
  original: string | null;
  sections: number;
  logs: number;
}

export interface PlanOptions {
  /** ボードの「今日」（最新のデイリーノートの選択に使う） */
  today: string;
  /** 終了日がこの日以降の振り返り材料だけを読む */
  from?: string;
}

/** 振り返り材料のディレクトリから読む対象のファイル名（期間の古い順） */
export const listRetroFiles = async (dir: string, from?: string): Promise<string[]> =>
  (await readdir(dir, { withFileTypes: true }))
    .filter((e) => e.isFile() && parseRetroName(e.name) !== null)
    .map((e) => e.name)
    .filter((n) => !from || parseRetroName(n)!.end >= from)
    .sort();

/** 取り込みの計画を作る（書き込みはしない） */
export const planImport = async (
  vault: Vault,
  store: ContextStore,
  retroDir: string,
  opts: PlanOptions,
): Promise<ImportPlan> => {
  const names = await listRetroFiles(retroDir, opts.from);
  const retros: RetroFile[] = [];
  for (const n of names) retros.push(parseRetro(n, await readFile(join(retroDir, n), 'utf8')));
  const index = await buildIndex(vault, opts.today);

  const contexts = await store.list();
  /** ID → 下書き。2 つの ID が同じ既存のコンテキストを指すことがあるので、下書きはコンテキストの id でも引く */
  const drafts = new Map<string, Draft>();
  const draftsByContext = new Map<string, Draft>();
  const plan: ImportPlan = {
    files: retros.length,
    outsideCodeItems: retros.reduce((n, r) => n + r.actions.filter((a) => !a.inCode).length, 0),
    items: [],
    changes: [],
    skippedSections: 0,
    skippedLogs: 0,
    unreadableLogs: 0,
  };

  /** その ID の書き込み先。ボードの照合と同じく taskId → 本文（taskId の無いもの）の順で既存を探し、無ければ作る */
  const draftFor = async (taskId: string): Promise<Draft> => {
    const hit = drafts.get(taskId);
    if (hit) return hit;
    const lines = index.byId.get(taskId)!;
    const keys = new Set(lines.map((o) => o.key));
    const found =
      contexts.find((c) => c.taskId === taskId) ?? contexts.find((c) => !c.taskId && keys.has(c.task)) ?? null;
    let d: Draft;
    const shared = found ? draftsByContext.get(found.id) : undefined;
    if (shared) {
      d = shared;
    } else if (found) {
      const original = await readFile(store.path(found.id), 'utf8');
      // list() の後に変わっていても、書く直前の比較で飛ばせるよう、読んだ内容から作り直す
      const ctx = parseContext(original) ?? found;
      d = { ctx: { ...ctx, log: [...ctx.log] }, created: false, original, sections: 0, logs: 0 };
    } else {
      const now = new Date().toISOString();
      d = {
        ctx: {
          id: newId(),
          task: lines[lines.length - 1].key,
          taskId,
          created: now,
          updated: now,
          status: initialStatus(lines, index.latest),
          body: '',
          log: [],
        },
        created: true,
        original: null,
        sections: 0,
        logs: 0,
      };
    }
    drafts.set(taskId, d);
    draftsByContext.set(d.ctx.id, d);
    return d;
  };

  const addLog = (d: Draft, date: string, text: string): void => {
    if (d.ctx.logRaw !== undefined) {
      plan.unreadableLogs++;
      return;
    }
    if (d.ctx.log.some((e) => e.date === date && e.text === text)) {
      plan.skippedLogs++;
      return;
    }
    d.ctx.log.push(newLogEntry(date, text));
    d.logs++;
  };

  for (const r of retros) {
    const w = windowOf(r);
    for (const a of r.actions) {
      const match = matchKey(retroKey(a.raw), index, w, 'first');
      plan.items.push({ file: r.name, kind: 'action', no: a.no, text: a.raw, match });
      if (!match.taskId) continue;
      const d = await draftFor(match.taskId);
      // 印があるか、同じ内容の節がすでにあれば足さない（振り返り材料を作り直して通し番号がずれても重ねない）
      if (a.lines.length === 0) {
        // サブ項目が無ければ経緯の節は足さない（作業ログだけ）
      } else if (d.ctx.body.includes(markerOf(r.name, a.no)) || d.ctx.body.includes(sectionContent(r.end, a))) {
        plan.skippedSections++;
      } else {
        d.ctx.body = appendSection(d.ctx.body, sectionOf(r.name, r.end, a));
        d.sections++;
      }
      addLog(d, r.end, actionLogText(a));
    }
    for (const u of r.updates) {
      // 1 行に複数の既存 Todo があれば、それぞれに同じ作業ログを足す
      for (const t of u.targets) {
        const match = matchKey(retroKey(t), index, w, 'present');
        plan.items.push({ file: r.name, kind: 'update', no: u.no, text: t, match });
        if (!match.taskId) continue;
        addLog(await draftFor(match.taskId), r.end, updateLogText(u));
      }
    }
    for (const x of r.excluded) {
      const match = matchKey(retroKey(x.target), index, w, 'present');
      plan.items.push({ file: r.name, kind: 'excluded', no: x.no, text: x.target, match });
      if (!match.taskId) continue;
      addLog(await draftFor(match.taskId), r.end, excludedLogText(x));
    }
  }

  for (const d of draftsByContext.values()) {
    // 取り込み済みで何も変わらないものは書かない（新規は必ず節か作業ログがある）
    if (d.sections === 0 && d.logs === 0) continue;
    plan.changes.push({ next: d.ctx, created: d.created, original: d.original, sections: d.sections, logs: d.logs });
  }
  return plan;
};

// ---------------------------------------------------------------------------
// 適用

export interface ImportResult {
  written: ContextChange[];
  /** 計画を作ってから書く直前までに変わっていたため飛ばしたコンテキストの ID */
  changedSkipped: string[];
  /** バックアップ先（バックアップしたファイルが無ければ null） */
  backupDir: string | null;
}

const timestamp = (d = new Date()): string => {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

/** contexts-<timestamp>/ を作る。同じ秒に作ったものがあれば連番を足し、既存のバックアップを上書きしない */
const newBackupDir = async (root: string, ts: string): Promise<string> => {
  await mkdir(root, { recursive: true });
  for (let n = 0; ; n++) {
    const dir = join(root, n === 0 ? `contexts-${ts}` : `contexts-${ts}-${n}`);
    try {
      await mkdir(dir);
      return dir;
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code !== 'EEXIST') throw e;
    }
  }
};

const readOrNull = async (path: string): Promise<string | null> => {
  try {
    return await readFile(path, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
    throw e;
  }
};

/**
 * 計画を書き込む。既存のコンテキストは書く前に backupRoot/contexts-<timestamp>/ へコピーする。
 * 書く直前に読み直し、計画のときと内容が違えば（ボードが同時に書いたなど）そのコンテキストは飛ばす
 */
export const applyImport = async (store: ContextStore, plan: ImportPlan, backupRoot: string): Promise<ImportResult> => {
  const written: ContextChange[] = [];
  const changedSkipped: string[] = [];
  const now = new Date();
  let backupDir: string | null = null;
  for (const ch of plan.changes) {
    const path = store.path(ch.next.id);
    const current = await readOrNull(path);
    if (current !== ch.original) {
      changedSkipped.push(ch.next.id);
      continue;
    }
    if (current !== null) {
      if (!backupDir) backupDir = await newBackupDir(backupRoot, timestamp(now));
      await copyFile(path, join(backupDir, `${ch.next.id}.md`));
    }
    const next = ch.created ? ch.next : { ...ch.next, updated: now.toISOString() };
    if (ch.created) {
      await mkdir(store.dir, { recursive: true });
      // 新規は既存のファイルを上書きしない
      await writeFile(path, serialize(next), { flag: 'wx' });
    } else {
      await store.write(next);
    }
    written.push(ch);
  }
  return { written, changedSkipped, backupDir };
};

// ---------------------------------------------------------------------------
// 出力

const KIND_LABEL: Record<ItemResult['kind'], string> = {
  action: 'アクションアイテム',
  update: '更新候補',
  excluded: '除外',
};
const MATCH_LABEL: Record<MatchKind, string> = {
  exact: '完全一致',
  similar: '類似一致',
  ambiguous: '曖昧',
  unmatched: '不一致',
  noId: 'ID なし',
};
const MATCH_ORDER: MatchKind[] = ['exact', 'similar', 'ambiguous', 'unmatched', 'noId'];

/** 既定の出力。件数だけで、本文は出さない */
export const formatImport = (plan: ImportPlan, result: ImportResult | null): string[] => {
  const dryRun = result === null;
  const out: string[] = [];
  out.push(dryRun ? '振り返り材料の取り込み（dry-run。書き込みません）' : '振り返り材料の取り込み');
  out.push(`読んだファイル: ${plan.files} 件`);
  const kinds: ItemResult['kind'][] = ['action', 'update', 'excluded'];
  // 更新候補は 1 行に既存 Todo が複数あると、その数だけ照合する
  const itemCount = (k: ItemResult['kind']) =>
    new Set(plan.items.filter((i) => i.kind === k).map((i) => `${i.file}#${i.no}`)).size;
  out.push(`項目: ${kinds.map((k) => `${KIND_LABEL[k]} ${itemCount(k)} 件`).join(' / ')}`);
  out.push(`  うちコードブロックの外から読んだアクションアイテム: ${plan.outsideCodeItems} 件`);
  out.push('照合（照合した本文の数）:');
  for (const k of kinds) {
    const items = plan.items.filter((i) => i.kind === k);
    out.push(
      `  ${KIND_LABEL[k]}: ${MATCH_ORDER.map((m) => `${MATCH_LABEL[m]} ${items.filter((i) => i.match.kind === m).length}`).join(' / ')}`,
    );
  }
  out.push(
    `  合計: ${MATCH_ORDER.map((m) => `${MATCH_LABEL[m]} ${plan.items.filter((i) => i.match.kind === m).length}`).join(' / ')}`,
  );
  const changes = result ? result.written : plan.changes;
  const verb = dryRun ? '予定' : '済み';
  out.push(`作るコンテキスト: ${changes.filter((c) => c.created).length} 件（${verb}）`);
  out.push(`更新するコンテキスト: ${changes.filter((c) => !c.created).length} 件（${verb}）`);
  out.push(`追記する節: ${changes.reduce((n, c) => n + c.sections, 0)} 件（${verb}）`);
  out.push(`足す作業ログ: ${changes.reduce((n, c) => n + c.logs, 0)} 件（${verb}）`);
  out.push(`取り込み済みで飛ばした: 節 ${plan.skippedSections} 件 / 作業ログ ${plan.skippedLogs} 件`);
  if (plan.unreadableLogs > 0)
    out.push(`log が読めないコンテキストのため足さなかった作業ログ: ${plan.unreadableLogs} 件`);
  if (result) {
    out.push(`変更されていたため飛ばしたコンテキスト: ${result.changedSkipped.length} 件`);
    for (const id of result.changedSkipped) out.push(`  ${id}`);
    if (result.backupDir) out.push(`バックアップ: ${result.backupDir}`);
  }
  return out;
};

/** --show-unmatched の出力。不一致・曖昧の本文と、類似一致の「本文 → 照合したタスクの本文と係数」 */
export const formatUnmatched = (plan: ImportPlan): string[] => {
  const out: string[] = [];
  const ref = (i: ItemResult) => `${i.file}#${i.kind === 'action' ? '' : `${KIND_LABEL[i.kind]}`}${i.no}`;
  for (const kind of ['unmatched', 'ambiguous'] as const) {
    const items = plan.items.filter((i) => i.match.kind === kind);
    out.push(`${MATCH_LABEL[kind]}: ${items.length} 件`);
    for (const i of items) out.push(`  ${ref(i)}: ${i.text}`);
  }
  const similar = plan.items.filter((i) => i.match.kind === 'similar');
  out.push(`${MATCH_LABEL.similar}: ${similar.length} 件`);
  for (const i of similar) out.push(`  ${ref(i)}: ${i.text} → ${i.match.key} (${i.match.score!.toFixed(2)})`);
  return out;
};

// ---------------------------------------------------------------------------
// CLI

export interface RunOptions {
  vault: Vault;
  store: ContextStore;
  retroDir: string;
  backupRoot: string;
  today: string;
  from?: string;
  dryRun: boolean;
  showUnmatched: boolean;
}

/** 計画 → （dry-run でなければ）適用 → 出力行。CLI とテストの共通部分 */
export const runImport = async (
  o: RunOptions,
): Promise<{ plan: ImportPlan; result: ImportResult | null; lines: string[] }> => {
  const plan = await planImport(o.vault, o.store, o.retroDir, { today: o.today, from: o.from });
  const result = o.dryRun ? null : await applyImport(o.store, plan, o.backupRoot);
  const lines = [...formatImport(plan, result), ...(o.showUnmatched ? ['', ...formatUnmatched(plan)] : [])];
  return { plan, result, lines };
};

const main = async (): Promise<void> => {
  // pnpm import-retro -- ... では先頭に `--` が渡ることがあるので落とす
  const argv = process.argv.slice(2).filter((a, i) => !(i === 0 && a === '--'));
  const { values } = parseArgs({
    args: argv,
    options: {
      'dry-run': { type: 'boolean', default: false },
      from: { type: 'string' },
      'show-unmatched': { type: 'boolean', default: false },
    },
  });
  if (values.from !== undefined && !DATE_RE.test(values.from)) {
    console.error('usage: pnpm import-retro -- [--dry-run] [--from YYYY-MM-DD] [--show-unmatched]');
    process.exit(2);
  }
  const env = process.env;
  const backupRoot = env.TASK_BOARD_BACKUP_DIR ?? join(homedir(), 'tmp/task-board');
  const vault = new Vault(vaultRoot(env), backupRoot);
  const store = new ContextStore(env.TASK_CONTEXT_DIR ?? join(homedir(), '.local/share/task-context'));
  const retroDir = env.RETRO_DIR ?? join(homedir(), 'tmp/retrospectives');
  console.log(`vault: ${vault.root}`);
  console.log(`contexts: ${store.dir}`);
  console.log(`retrospectives: ${retroDir}`);
  const { lines } = await runImport({
    vault,
    store,
    retroDir,
    backupRoot,
    today: localDate(),
    from: values.from,
    dryRun: values['dry-run'],
    showUnmatched: values['show-unmatched'],
  });
  for (const l of lines) console.log(l);
};

if (import.meta.main) {
  main().catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
