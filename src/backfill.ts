// 過去のデイリーノートへ、今日のノートと同じ ID（`[id:: ]`）を遡って書く（`pnpm assign-ids -- --backfill`）。
// BigQuery（Dataform）で過去の行も ID で同じタスクとして集計できるようにするため。
//
// 遡り方は履歴（history.ts）と同じ。scan / indexNote / findBlock を再利用し、挙動がずれないようにしている。
// - ID で探し、無ければ本文のキー（それまでに見えたキー）で探す。各ノートでは同じキーの先頭ブロックだけを使う
// - 見つからないノートが MAX_MISSES 件続いたら止める。上限は MAX_NOTES 件
// 書き込みは計画（planBackfill）と適用（applyBackfill）に分ける。dry-run は適用を飛ばすだけ。
// CRLF・混在のノートも同じに読み、書くときは各行の改行コードを保つ（vault.ts の rewriteTaskLines、eol.ts）。
// 出力（formatBackfill）には本文を出さない（実 Vault の Todo には人名や社内案件名が入るため）。

import type { TodoBlock } from './todo.ts';
import type { Vault } from './vault.ts';
import { findBlock, indexNote, MAX_MISSES, MAX_NOTES, NO_TODO, scan, snapshotOf } from './history.ts';
import { extractTaskIds } from './taskid.ts';
import { parseTask, taskIdOf, todoBlocks, withTaskId } from './todo.ts';
import { ConflictError } from './vault.ts';

export interface BackfillEdit {
  /** 0 始まりの行番号 */
  line: number;
  original: string;
  next: string;
  id: string;
}

export interface BackfillNote {
  date: string;
  /** 計画を作ったときに読んだ内容（書く直前にこれと比べる） */
  content: string;
  edits: BackfillEdit[];
}

export interface BackfillConflict {
  id: string;
  date: string;
}

export interface BackfillPlan {
  /** 書き換えるノート（日付の新しい順） */
  notes: BackfillNote[];
  /** 書かなかった行（別の ID を持つ行に当たった / 今日の 2 つのタスクから別々の ID を書こうとした / 同じ ID がノートのほかの場所にある） */
  conflicts: BackfillConflict[];
  /** 今日のノートで同じ ID の 2 行目以降。重複を過去へ広げないよう遡らない */
  duplicateSkipped: number;
}

interface Claim {
  raw: string;
  ids: Set<string>;
}

/**
 * date のノート（todayLines。dry-run では予定した ID を足した内容）で ID を持つトップレベルの各タスクについて、
 * date より前のノートを遡り、書き込む予定を作る（書き込みはしない）
 */
export const planBackfill = async (
  vault: Vault,
  date: string,
  todayLines: string[],
  maxMisses = MAX_MISSES,
  maxNotes = MAX_NOTES,
): Promise<BackfillPlan> => {
  const tasks: { id: string; key: string }[] = [];
  const seenIds = new Set<string>();
  let duplicateSkipped = 0;
  for (const b of todoBlocks(todayLines)) {
    const t = parseTask(b.raw);
    if (!t.taskId) continue;
    if (seenIds.has(t.taskId)) {
      duplicateSkipped++;
      continue;
    }
    seenIds.add(t.taskId);
    tasks.push({ id: t.taskId, key: t.key });
  }

  const dates = (await vault.listDates()).filter((d) => d < date).reverse();
  // ノートの読み込みと索引は実行中 1 回だけ
  const notes = new Map<string, { content: string; index: ReturnType<typeof indexNote> }>();
  const load = async (d: string) => {
    let n = notes.get(d);
    if (!n) {
      const note = await vault.readNote(d);
      n = { content: note.content, index: indexNote(todoBlocks(note.lines)) };
      notes.set(d, n);
    }
    return n;
  };

  const claims = new Map<string, Map<number, Claim>>();
  const conflicts: BackfillConflict[] = [];
  const claim = (d: string, b: TodoBlock, id: string): void => {
    const perNote = claims.get(d) ?? new Map<number, Claim>();
    claims.set(d, perNote);
    const c = perNote.get(b.line) ?? { raw: b.raw, ids: new Set<string>() };
    c.ids.add(id);
    perNote.set(b.line, c);
  };

  for (const task of tasks) {
    // history.ts の HistoryService.get と同じく、見つかったブロックのキーを後ろへ積む
    const keys = [task.key];
    await scan(
      dates,
      async (d) => {
        const { index } = await load(d);
        if (index.byKey.size === 0) return NO_TODO;
        const b = findBlock(index, task.id, keys);
        if (!b) {
          // 同じキーの行はあるが、別の ID を持つため飛ばした（今日のノートのほかのタスクの ID なら正しく付いているだけ）
          const blocked = keys.some((k) =>
            index.byKey.get(k)?.some((x) => x.taskId !== null && x.taskId !== task.id && !seenIds.has(x.taskId)),
          );
          if (blocked) conflicts.push({ id: task.id, date: d });
          return null;
        }
        const k = parseTask(b.raw).key;
        if (keys[keys.length - 1] !== k) keys.push(k);
        claim(d, b, task.id);
        return snapshotOf(b);
      },
      maxMisses,
      maxNotes,
    );
  }

  const out: BackfillNote[] = [];
  for (const d of dates) {
    const perNote = claims.get(d);
    if (!perNote) continue;
    const { content } = await load(d);
    // Todo のトップレベル以外（サブ項目・ほかの見出しの下）に書かれている ID も含める
    const idsInNote = new Set(extractTaskIds(content));
    const edits: BackfillEdit[] = [];
    for (const [line, c] of [...perNote].sort((a, b) => a[0] - b[0])) {
      if (c.ids.size > 1) {
        for (const id of c.ids) conflicts.push({ id, date: d });
        continue;
      }
      const [id] = c.ids;
      // findBlock は同じ ID の行か ID の無い行だけを返すので、ID があれば同じ ID（何もしない）
      if (taskIdOf(c.raw) !== null) continue;
      // 同じ ID がノートのほかの場所にあると、足せば 1 つのノートに同じ ID が 2 か所になる
      if (idsInNote.has(id)) {
        conflicts.push({ id, date: d });
        continue;
      }
      edits.push({ line, original: c.raw, next: withTaskId(c.raw, id), id });
    }
    if (edits.length === 0) continue;
    out.push({ date: d, content, edits });
  }
  conflicts.sort((a, b) => a.id.localeCompare(b.id) || b.date.localeCompare(a.date));
  return { notes: out, conflicts, duplicateSkipped };
};

export interface BackfillResult {
  written: BackfillNote[];
  /** 読んだ内容と書く直前の内容が違ったため飛ばしたノートの日付 */
  changedSkipped: string[];
}

/** ノートごとに 1 回書く。書く直前に変わっていたノートは飛ばして続ける */
export const applyBackfill = async (vault: Vault, plan: BackfillPlan): Promise<BackfillResult> => {
  const written: BackfillNote[] = [];
  const changedSkipped: string[] = [];
  for (const n of plan.notes) {
    try {
      await vault.rewriteTaskLines(n.date, n.content, n.edits);
      written.push(n);
    } catch (e) {
      if (!(e instanceof ConflictError)) throw e;
      changedSkipped.push(n.date);
    }
  }
  return { written, changedSkipped };
};

/** ID ごとの「ノートの件数、最古の日付、最新の日付」 */
export const summarizeById = (
  notes: BackfillNote[],
): { id: string; count: number; oldest: string; newest: string }[] => {
  const byId = new Map<string, string[]>();
  for (const n of notes) for (const e of n.edits) byId.set(e.id, [...(byId.get(e.id) ?? []), n.date]);
  return [...byId]
    .map(([id, ds]) => {
      const sorted = [...new Set(ds)].sort();
      return { id, count: sorted.length, oldest: sorted[0], newest: sorted[sorted.length - 1] };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
};

/** 遡り付与の結果の出力行。ID・日付・件数だけで、本文は出さない */
export const formatBackfill = (plan: BackfillPlan, result: BackfillResult | null, backupDir: string): string[] => {
  const dryRun = result === null;
  const notes = result ? result.written : plan.notes;
  const out: string[] = [];
  out.push(dryRun ? '過去のノートへの遡り（dry-run。書き込みません）' : '過去のノートへの遡り');
  out.push(dryRun ? 'ID ごとの付ける予定（ノート数 最古〜最新）:' : 'ID ごとに付けたノート（ノート数 最古〜最新）:');
  for (const s of summarizeById(notes)) out.push(`  ${s.id}: ${s.count} 件 ${s.oldest}〜${s.newest}`);
  const lines = notes.reduce((n, x) => n + x.edits.length, 0);
  out.push(`${dryRun ? '書き換える予定' : '書き換えた'}: ${notes.length} ファイル / ${lines} 行`);
  out.push(`衝突（書かない）: ${plan.conflicts.length} 件`);
  for (const c of plan.conflicts) out.push(`  ${c.id}: ${c.date}`);
  if (result) {
    out.push(`変更されていたため飛ばした: ${result.changedSkipped.length} 件`);
    for (const d of result.changedSkipped) out.push(`  ${d}`);
  }
  out.push(`今日のノートで ID が重複していて遡らなかった行: ${plan.duplicateSkipped} 件`);
  if (result && result.written.length > 0) out.push(`バックアップ: ${backupDir}`);
  return out;
};
