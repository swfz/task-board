// Todo の行に書く ID（`[id:: k7m2qx]`）の採番。bin/carry-todos（Ruby）と同じ規則にしている。
// - 6 文字のランダムな文字列。見間違えやすい 0 o 1 l i を除いた 31 文字から選ぶ
// - Vault の全デイリーノートと、ローカルのコンテキストに出てくる既存の ID と重複しないようにする

import { randomInt } from 'node:crypto';

export const TASK_ID_CHARS = 'abcdefghjkmnpqrstuvwxyz23456789';
export const TASK_ID_LEN = 6;
const MAX_TRIES = 1000;

/** テキスト中の `[id:: x]` の値をすべて拾う（Todo の範囲に限らない。重複の確認用） */
export const extractTaskIds = (text: string): string[] =>
  [...text.matchAll(/\[id::\s*([^\]]*?)\s*\]/g)].map((m) => m[1]).filter((v) => v !== '');

/**
 * taken に無い ID を 1 つ作り、taken に足して返す（同じ処理の中で続けて採番しても重複しない）。
 * pick は添字を返す乱数（テスト用に差し替えられる）
 */
export const generateTaskId = (taken: Set<string>, pick: (n: number) => number = randomInt): string => {
  for (let i = 0; i < MAX_TRIES; i++) {
    let id = '';
    for (let k = 0; k < TASK_ID_LEN; k++) id += TASK_ID_CHARS[pick(TASK_ID_CHARS.length)];
    if (!taken.has(id)) {
      taken.add(id);
      return id;
    }
  }
  throw new Error('重複しない ID を作れませんでした');
};

/** 使用済みの ID を集める元。Vault のノートとコンテキスト */
export interface TaskIdSources {
  vault: { taskIdsInNotes(): Promise<Set<string>> };
  store: { list(): Promise<{ taskId?: string }[]> };
}

/** 使用済みの ID（全デイリーノート + コンテキストの taskId） */
export const takenTaskIds = async ({ vault, store }: TaskIdSources): Promise<Set<string>> => {
  const taken = new Set(await vault.taskIdsInNotes());
  for (const c of await store.list()) if (c.taskId) taken.add(c.taskId);
  return taken;
};

/** 使用済みを集めて、続けて採番できる関数を返す */
export const taskIdGenerator = async (src: TaskIdSources): Promise<() => string> => {
  const taken = await takenTaskIds(src);
  return () => generateTaskId(taken);
};
