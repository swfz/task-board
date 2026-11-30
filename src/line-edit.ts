// タスク行を 1 行書き換えて、紐付いていたコンテキストを追従させる処理（本文の編集・タグの変更で共通）。
// server.ts は import した時点でサーバーを起動するので、テストから呼べるようにここへ切り出している。

import type { ContextStore } from './context.ts';
import { contextToFollow } from './match.ts';
import { normalizeKey, taskIdOf } from './todo.ts';
import type { Vault } from './vault.ts';

export interface LineTarget {
  date: string;
  line: number;
  original: string;
}

export interface LineEditDeps {
  vault: Vault;
  store: ContextStore;
  /** 今の一覧（board.current()?.tasks）。紐付いていたコンテキストを引くのに使う */
  tasks: { line: number; raw: string; contextId: string | null }[] | undefined;
  /** 新しい行 ID を 1 つ採る（直列キューの中で呼ぶ） */
  nextId: () => Promise<string>;
}

/**
 * build(newId) で作った行に書き換える。行に ID が無ければ新しい ID を渡す（build がその ID を付ける）。
 * build が元の行をそのまま返したとき（変更なし）は、照合（409）だけ行い、ID は付けず書き込まない。
 * ノートの書き込みが成功してから、照合キーが変わった・ID を新しく付けたときに、
 * 紐付いていたコンテキストの task（と新しく付けた ID）を更新する。書いた行を返す
 */
export const applyLineEdit = async (
  deps: LineEditDeps,
  t: LineTarget,
  build: (newId?: string) => string,
): Promise<string> => {
  if (build() === t.original) {
    await deps.vault.replaceLine(t.date, t.line, t.original, t.original);
    return t.original;
  }
  const newId = taskIdOf(t.original) === null ? await deps.nextId() : undefined;
  const next = build(newId);
  await deps.vault.replaceLine(t.date, t.line, t.original, next);
  const oldKey = normalizeKey(t.original);
  const newKey = normalizeKey(next);
  if (oldKey === newKey && !newId) return next;
  const linkedId = contextToFollow(deps.tasks, t.line, t.original, await deps.store.list(), oldKey);
  if (linkedId) await deps.store.update(linkedId, { task: newKey, ...(newId ? { taskId: newId } : {}) });
  return next;
};
