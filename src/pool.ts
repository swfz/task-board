// 同時に動く数を絞った並列実行。/mnt/c（9p）上の Vault は 1 件ごとの stat / readFile が遅いため、
// 全件を順番に回すと待ちが長く、全件を一度に投げると開くファイルが多すぎる。その間を取る。

/**
 * items の各要素に fn を、同時に最大 limit 件まで実行する。結果は items と同じ順で返す。
 * どれかが失敗したら新しい要素の投入をやめ、実行中のものが終わるのを待ってから最初のエラーで reject する
 */
export const mapLimit = async <T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> => {
  if (!Number.isInteger(limit) || limit < 1) throw new RangeError(`limit は 1 以上の整数: ${limit}`);
  const out = new Array<R>(items.length);
  let next = 0;
  let failed = false;
  let error: unknown;
  const worker = async (): Promise<void> => {
    while (!failed && next < items.length) {
      const i = next++;
      try {
        out[i] = await fn(items[i], i);
      } catch (e) {
        if (!failed) error = e;
        failed = true;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  if (failed) throw error;
  return out;
};
