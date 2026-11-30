// 既存のタスクにまとめて ID（`[id:: ]`）を付ける CLI。
//
//   pnpm assign-ids -- --date 2026-11-30 --dry-run   # 付ける予定の「行番号: ID」と件数だけを出す
//   pnpm assign-ids -- --date 2026-11-30             # 書き込む
//
// - 対象は指定したノートの `## Todo` で、ID の無いトップレベルの未完了行（`- [ ] `）だけ。サブ項目・完了行・[/] などは触らない
// - 書き込みはボードと同じ仕組み（書く直前の読み直しと 409 相当の中止、TASK_BOARD_BACKUP_DIR へのバックアップ、LF の維持）
// - 採番はボードと同じ。Vault の全デイリーノートとコンテキスト（TASK_CONTEXT_DIR）の既存 ID と重複させない
// - 出力に本文は出さない（実 Vault の Todo には人名や社内案件名が入るため）
// 環境変数はボードと同じ（OBSIDIAN_VAULT / TASK_CONTEXT_DIR / TASK_BOARD_BACKUP_DIR）。

import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { ContextStore } from './context.ts';
import { taskIdGenerator } from './taskid.ts';
import { DATE_RE, todoBlocks } from './todo.ts';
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

const main = async (): Promise<void> => {
  // pnpm assign-ids -- ... では先頭に `--` が渡ることがあるので落とす
  const argv = process.argv.slice(2).filter((a, i) => !(i === 0 && a === '--'));
  const { values } = parseArgs({
    args: argv,
    options: { date: { type: 'string' }, 'dry-run': { type: 'boolean', default: false } },
  });
  const date = values.date;
  if (!date || !DATE_RE.test(date)) {
    console.error('usage: pnpm assign-ids -- --date YYYY-MM-DD [--dry-run]');
    process.exit(2);
  }
  const env = process.env;
  const vault = new Vault(
    env.OBSIDIAN_VAULT ?? '/path/to/obsidian-vault',
    env.TASK_BOARD_BACKUP_DIR ?? join(homedir(), 'tmp/task-board'),
  );
  const store = new ContextStore(env.TASK_CONTEXT_DIR ?? join(homedir(), '.local/share/task-context'));
  const dryRun = values['dry-run'];
  const plan = await assignIds(vault, store, date, dryRun);
  console.log(`vault: ${vault.root}`);
  console.log(`${date}: ${dryRun ? 'ID を付ける予定（dry-run。書き込みません）' : 'ID を付けました'}`);
  // 行番号は 1 始まり（エディタの表示に合わせる）。本文は出さない
  for (const p of plan) console.log(`${p.line + 1}: ${p.id}`);
  console.log(`件数: ${plan.length}`);
  if (!dryRun && plan.length > 0) console.log(`バックアップ: ${vault.backupDir}`);
};

if (import.meta.main) {
  main().catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
