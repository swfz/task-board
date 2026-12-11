// 完了の実績（日ごとに何件のタスクを完了にしたか）と、同じ走査で数える追加・未完了の件数。
// 一覧の上の件数の行（直近 14 日）と、完了の長期の推移（GET /api/done）に出す
import { shiftDate } from './todo.ts';

export interface DoneDay {
  date: string;
  /** その日に完了にした件数 */
  count: number;
  /** その日にデイリーノートへ初めて現れたタスクの件数 */
  added: number;
  /** その日の終わりの未完了の件数（`## Todo` のトップレベルの行で、完了・取り消しを除く）。前に中身のあるノートが無ければ null */
  open: number | null;
}

export interface DoneStats {
  /** 古い順。今日を含む直近 DONE_DAYS 日 */
  days: DoneDay[];
  /** 今日完了にした件数 */
  today: number;
  /** 今日を含む直近 7 日の件数 */
  week: number;
}

/** グラフに出す日数 */
export const DONE_DAYS = 14;
/** グラフより前に遡って読む日数。期間の頭の日に、それ以前に完了済みの行を「その日の完了」と数えないため */
export const DONE_LOOKBACK_DAYS = 14;
/**
 * 遡りの日数の中にノートが少ないとき（長い休みの後など）に、期間より前のノートをさらに読む件数。
 * 期間の前から残っているタスクを期間の初日の「追加」と数えず、初日の未完了の件数を前のノートから引き継ぐため
 */
export const DONE_LOOKBACK_NOTES = 10;
/**
 * 同じ本文（または ID）の行が、中身のあるノートでこの件数続けて無ければ、次に現れたものは別のタスクとして「追加」に数える。
 * 行の「N日前」（src/history.ts の MAX_MISSES）と同じ区切り
 */
export const ADDED_MAX_MISSES = 7;

export interface NoteTasks {
  date: string;
  tasks: { status: string; key: string; taskId: string | null }[];
}

const isDone = (status: string) => status === 'x' || status === 'X';
const isOpen = (status: string) => !isDone(status) && status !== '-';

/**
 * ノートを古い順にたどり、日ごとに完了・追加・未完了を数える。
 *
 * 完了: タスクが初めて完了（x / X）の状態で現れた日を「完了した日」として数える。
 * 同じタスクは行の ID で見分ける。ID の無い行は照合キー（本文）で見分ける。
 * - ID のある行: 同じ ID を見ていれば数えない。ID が無いまま同じキーで完了していた行があれば、ID を後から付けたものとみなして数えない
 *   （そのキーはその ID に引き継いだので、以後の別 ID の同じ本文（毎日の「日報」など）は別のタスクとして数える）
 * - ID の無い行: ID の無いまま同じキーで完了していた行があれば数えない（ID の無い同じ本文の繰り返しは 1 回しか数えられない）
 * 完了したタスクは carry-todos で繰り越されないので、ふつうは完了にした日のノートにだけ完了の行がある
 *
 * 追加: タスクが初めてノートに現れた日（状態は問わない。初めから完了・取り消しの行も数える）。見分け方は完了と同じ（行の ID、無ければ本文。
 * ID を後から付けた行は同じタスク）だが、行の「N日前」（src/history.ts）に合わせて次の 2 点が違う。
 * - 中身のあるノート（`## Todo` に行があるもの）で ADDED_MAX_MISSES 件続けて現れなかったものは、次に現れたとき別のタスクとして数える
 * （完了して消えた「週次レビュー」を翌月また書いた、など。行の「N日前」の遡りと同じ区切り）。
 * - ID の無い行は、直近に同じ本文の ID 付きの行があれば同じタスク（ID を消した行など。行の「N日前」も ID の無い行は本文で ID 付きの行にも一致させる）。
 * 同じノートに同じ本文の ID の無い行が 2 行あっても 1 件と数える（完了と同じ制約）
 * from より前のノートは「前からあるタスク」を覚えるためだけに読み、数えない
 *
 * 未完了: その日のノートの未完了の行（完了・取り消しを除く）の数。行が 1 件も無いノート（休日など）とノートの無い日は、
 * 直前の中身のあるノートの値を引き継ぐ（期間の前のノートからも引き継ぐ）。それも無ければ null
 */
export const doneStats = (notes: NoteTasks[], today: string, days = DONE_DAYS): DoneStats => {
  const from = shiftDate(today, -(days - 1));
  const counts = new Map<string, number>();
  const added = new Map<string, number>();
  const open = new Map<string, number>();
  const seenIds = new Set<string>();
  // ID の無い行で完了を見たキー
  const seenBareKeys = new Set<string>();
  // 追加: ID / ID の無い行のキー → 最後に見た「中身のあるノート」の番号
  const lastId = new Map<string, number>();
  const lastBareKey = new Map<string, number>();
  // ID のある行の本文のキー → 最後に見た番号（ID を消した行を同じタスクとみなすため。行の「N日前」も ID の無い行は ID 付きの行の本文にも一致させる）
  const lastIdKey = new Map<string, number>();
  let idx = -1;
  const recent = (m: Map<string, number>, k: string) => {
    const last = m.get(k);
    return last !== undefined && idx - last - 1 < ADDED_MAX_MISSES;
  };
  for (const note of [...notes].sort((a, b) => a.date.localeCompare(b.date))) {
    if (note.date > today) continue;
    if (note.tasks.length === 0) continue;
    idx++;
    const inRange = note.date >= from;
    let openCount = 0;
    let addedCount = 0;
    for (const t of note.tasks) {
      if (isOpen(t.status)) openCount++;
      // 追加
      let isNew: boolean;
      if (t.taskId) {
        if (recent(lastId, t.taskId)) isNew = false;
        else if (recent(lastBareKey, t.key)) {
          // ID を後から付けた行（直前まで ID の無い同じ本文があった）は同じタスク
          isNew = false;
          lastBareKey.delete(t.key);
        } else isNew = true;
        lastId.set(t.taskId, idx);
        lastIdKey.set(t.key, idx);
      } else {
        isNew = !recent(lastBareKey, t.key) && !recent(lastIdKey, t.key);
        lastBareKey.set(t.key, idx);
      }
      if (isNew) addedCount++;
      // 完了
      if (!isDone(t.status)) continue;
      if (t.taskId) {
        if (seenIds.has(t.taskId)) continue;
        seenIds.add(t.taskId);
        if (seenBareKeys.delete(t.key)) continue;
      } else {
        if (seenBareKeys.has(t.key)) continue;
        seenBareKeys.add(t.key);
      }
      if (inRange) counts.set(note.date, (counts.get(note.date) ?? 0) + 1);
    }
    open.set(note.date, openCount);
    if (inRange && addedCount) added.set(note.date, addedCount);
  }
  // 未完了の引き継ぎ: 期間の前の最後の値から始める
  let carry: number | null = null;
  for (const [date, n] of [...open].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (date >= from) break;
    carry = n;
  }
  const list: DoneDay[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const date = shiftDate(today, -i);
    carry = open.get(date) ?? carry;
    list.push({ date, count: counts.get(date) ?? 0, added: added.get(date) ?? 0, open: carry });
  }
  return {
    days: list,
    today: counts.get(today) ?? 0,
    week: list.slice(-7).reduce((n, d) => n + d.count, 0),
  };
};
