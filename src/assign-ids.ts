// 既存のタスクにまとめて ID（`[id:: ]`）を付ける CLI。
//
//   pnpm assign-ids -- --date 2026-11-30 --dry-run   # 付ける予定の「行番号: ID」と件数だけを出す
//   pnpm assign-ids -- --date 2026-11-30             # 書き込む
//   pnpm assign-ids -- --date 2026-11-30 --backfill [--dry-run]   # 過去のノートの同じタスクにも同じ ID を遡って書く
//
// - 対象は指定したノートの `## Todo` で、ID の無いトップレベルの未完了行（`- [ ] `）だけ。サブ項目・完了行・[/] などは触らない
// - 書き込みはボードと同じ仕組み（書く直前の読み直しと 409 相当の中止、TASK_BOARD_BACKUP_DIR へのバックアップ、改行コードの維持）
// - 採番はボードと同じ。Vault の全デイリーノートとコンテキスト（TASK_CONTEXT_DIR）の既存 ID と重複させない
// - 出力に本文は出さない（実 Vault の Todo には人名や社内案件名が入るため）
// - --backfill: 今日のノートを書いた後に、過去のノートを遡って同じ ID を書く（backfill.ts）。
//   今日を先に書くのは、途中で失敗しても再実行で続きを埋められるようにするため（過去を先に書いて今日の書き込みが
//   失敗すると、再実行で今日の行に別の ID が振られ、過去に書いた ID が孤立する）
// 環境変数はボードと同じ（OBSIDIAN_VAULT / TASK_CONTEXT_DIR / TASK_BOARD_BACKUP_DIR）。

import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { ContextStore } from './context.ts';
import { vaultRoot } from './env.ts';
import { taskIdGenerator } from './taskid.ts';
import type { BackfillPlan, BackfillResult } from './backfill.ts';
import { applyBackfill, formatBackfill, planBackfill } from './backfill.ts';
import { DATE_RE, todoBlocks, withTaskId } from './todo.ts';
import type { TaskIdPlan } from './vault.ts';
import { planTaskIds, Vault } from './vault.ts';

/** 対象: ID の無いトップレベルの未完了行 */
export const isOpenTask = (raw: string): boolean => raw.startsWith('- [ ] ');

/** date のノートで ID を付ける予定を作り、dryRun でなければ書き込む */
export const assignIds = async (
  vault: Vault,
  store: ContextStore,
  date: string,
  dryRun: boolean,
): Promise<TaskIdPlan[]> => {
  const note = await vault.readNote(date);
  const blocks = todoBlocks(note.lines).map((b) => ({ line: b.line, original: b.raw, children: b.children }));
  const plan = planTaskIds(blocks, isOpenTask, await taskIdGenerator({ vault, store }));
  if (!dryRun && plan.length > 0) await vault.applyTaskIds(date, blocks, plan);
  return plan;
};

export interface AssignResult {
  plan: TaskIdPlan[];
  backfill: BackfillPlan;
  /** dry-run では null */
  applied: BackfillResult | null;
}

/**
 * --backfill つき。今日のノートに ID を付け（dry-run では予定した ID をメモリ上で足すだけ）、
 * その後で過去のノートを遡って同じ ID を書く。今日のノートの書き込みが失敗したら、過去のノートには触らずに止まる
 */
export const assignIdsWithBackfill = async (
  vault: Vault,
  store: ContextStore,
  date: string,
  dryRun: boolean,
): Promise<AssignResult> => {
  const note = await vault.readNote(date);
  const blocks = todoBlocks(note.lines).map((b) => ({ line: b.line, original: b.raw, children: b.children }));
  const plan = planTaskIds(blocks, isOpenTask, await taskIdGenerator({ vault, store }));
  const todayLines = [...note.lines];
  for (const p of plan) todayLines[p.line] = withTaskId(todayLines[p.line], p.id);
  if (!dryRun && plan.length > 0) await vault.applyTaskIds(date, blocks, plan);
  const backfill = await planBackfill(vault, date, todayLines);
  const applied = dryRun ? null : await applyBackfill(vault, backfill);
  return { plan, backfill, applied };
};

const main = async (): Promise<void> => {
  // pnpm assign-ids -- ... では先頭に `--` が渡ることがあるので落とす
  const argv = process.argv.slice(2).filter((a, i) => !(i === 0 && a === '--'));
  const { values } = parseArgs({
    args: argv,
    options: {
      date: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      backfill: { type: 'boolean', default: false },
    },
  });
  const date = values.date;
  if (!date || !DATE_RE.test(date)) {
    console.error('usage: pnpm assign-ids -- --date YYYY-MM-DD [--backfill] [--dry-run]');
    process.exit(2);
  }
  const env = process.env;
  const vault = new Vault(
    vaultRoot(env),
    env.TASK_BOARD_BACKUP_DIR ?? join(homedir(), 'tmp/task-board'),
  );
  const store = new ContextStore(env.TASK_CONTEXT_DIR ?? join(homedir(), '.local/share/task-context'));
  const dryRun = values['dry-run'];
  const r = values.backfill
    ? await assignIdsWithBackfill(vault, store, date, dryRun)
    : { plan: await assignIds(vault, store, date, dryRun), backfill: null, applied: null };
  const plan = r.plan;
  console.log(`vault: ${vault.root}`);
  console.log(`${date}: ${dryRun ? 'ID を付ける予定（dry-run。書き込みません）' : 'ID を付けました'}`);
  // 行番号は 1 始まり（エディタの表示に合わせる）。本文は出さない
  for (const p of plan) console.log(`${p.line + 1}: ${p.id}`);
  console.log(`件数: ${plan.length}`);
  if (!dryRun && plan.length > 0) console.log(`バックアップ: ${vault.backupDir}`);
  if (r.backfill) for (const l of formatBackfill(r.backfill, r.applied, vault.backupDir)) console.log(l);
};

if (import.meta.main) {
  main().catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
