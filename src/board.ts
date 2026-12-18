// 画面に出す状態を組み立てる。内容が変わったときだけ version を進める。
// 書き込みと状態の再構築は同じ直列キューで実行し、途中の状態で照合しないようにする。

import type { ContextStore, TaskContext } from './context.ts';
import type { EpicContext, EpicContextStore } from './epic-context.ts';
import type { ClaudeSession } from './sessions.ts';
import type { DueGroup } from './todo.ts';
import type { PastDone } from './match.ts';
import { reconcile, topCandidates } from './match.ts';
import { dueGroup, localDate, parseTask, shiftDate, todoBlocks } from './todo.ts';
import type { NoteFile, Vault } from './vault.ts';
import type { DoneStats } from './stats.ts';
import type { NoteTasks } from './stats.ts';
import { DONE_DAYS, DONE_LOOKBACK_DAYS, DONE_LOOKBACK_NOTES, doneStats } from './stats.ts';
import { mapLimit } from './pool.ts';
import type { EpicMembers, EpicSummary } from './epics.ts';
import { epicMembers, summarizeEpics } from './epics.ts';

/** 画面に渡すセッション一覧。sessions が読めなければ空にして sessionsBroken を立てる（画面は追加・削除を止めて理由を出す） */
const sessionsView = (c: {
  sessions?: ClaudeSession[];
  sessionsRaw?: string;
}): { sessions: ClaudeSession[]; sessionsBroken?: true } =>
  c.sessionsRaw !== undefined ? { sessions: [], sessionsBroken: true } : { sessions: c.sessions ?? [] };

export const PAST_DONE_DAYS = 14;
/** 完了の件数を数えるときに同時に読むノートの数 */
const DONE_READ_CONCURRENCY = 8;
/** 完了の推移で受け付ける最長の日数（1 年と少し） */
export const DONE_HISTORY_MAX_DAYS = 400;
/** エピックの進み具合を数えるときに遡るノートの上限（作業の時系列の MAX_NOTES と同じ） */
export const EPIC_MAX_NOTES = 400;
const LINK_CACHE_MS = 30_000;

export interface LinkInfo {
  target: string;
  path: string | null;
  mtime: number | null;
}

export interface TaskView {
  /** 選択状態の保持用。キー + 同じキーの中での出現順 */
  id: string;
  line: number;
  raw: string;
  status: string;
  checked: boolean;
  body: string;
  key: string;
  due: string | null;
  group: DueGroup;
  /** 行の `[id:: ]`。無ければ null */
  taskId: string | null;
  /** 行の `[epic:: ]`。無ければ null */
  epic: string | null;
  /** 同じ ID が 2 行以上に書かれている（先頭の行だけを ID で紐付ける） */
  duplicateId: boolean;
  blockId: string | null;
  links: LinkInfo[];
  tags: string[];
  children: string[];
  contextId: string | null;
}

export interface OrphanView {
  id: string;
  task: string;
  updated: string;
  candidates: { taskId: string; body: string; score: number }[];
}

export interface BoardState {
  version: number;
  today: string;
  vaultName: string;
  note: { date: string; obsidianUrl: string } | null;
  tasks: TaskView[];
  orphans: OrphanView[];
  contexts: Record<
    string,
    Pick<TaskContext, 'id' | 'task' | 'taskId' | 'status' | 'updated' | 'body' | 'log'> & {
      sessions: ClaudeSession[];
      sessionsBroken?: true;
    }
  >;
  unresolvedLinks: number;
  /** ID の無いタスクの件数（「ID を振る」の対象） */
  missingIds: number;
  /** 2 行以上に書かれている ID */
  duplicateIds: string[];
  /** 日ごとの完了の件数（一覧の上の件数の行に出す） */
  done: DoneStats;
  /** エピックのコンテキスト（背景・目的、作業ログ、以前の名前）。エピック名の順 */
  epicContexts: (Pick<EpicContext, 'id' | 'name' | 'aliases' | 'updated' | 'body' | 'log'> & {
    sessions: ClaudeSession[];
    sessionsBroken?: true;
  })[];
}

/** 照合でコンテキストが付きうる行か（同じキーの先頭の行、または行の ID の先頭の行） */
export const isBindable = (tasks: TaskView[], t: TaskView): boolean =>
  tasks.find((x) => x.key === t.key) === t || (!!t.taskId && tasks.find((x) => x.taskId === t.taskId) === t);

export class Board {
  private queue: Promise<unknown> = Promise.resolve();
  private state: BoardState | null = null;
  private lastJson = '';
  private version = 0;
  private linkCache = new Map<string, { path: string | null; at: number }>();

  readonly vault: Vault;
  readonly store: ContextStore;
  readonly vaultName: string;
  readonly today: () => string;
  /** エピックのコンテキスト。無ければ（テストなど）エピックのコンテキストは空として扱う */
  readonly epicStore: EpicContextStore | null;

  constructor(
    vault: Vault,
    store: ContextStore,
    vaultName: string,
    today: () => string = () => localDate(),
    epicStore: EpicContextStore | null = null,
  ) {
    this.vault = vault;
    this.store = store;
    this.vaultName = vaultName;
    this.today = today;
    this.epicStore = epicStore;
  }

  /** 書き込みや再構築を直列に実行する */
  run<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.queue.then(fn, fn);
    this.queue = p.catch(() => {});
    return p;
  }

  current(): BoardState | null {
    return this.state;
  }

  refresh(): Promise<BoardState> {
    return this.run(() => this.rebuild());
  }

  private async resolve(target: string): Promise<LinkInfo> {
    const now = Date.now();
    let hit = this.linkCache.get(target);
    if (!hit || now - hit.at > LINK_CACHE_MS) {
      hit = { path: await this.vault.resolveLink(target), at: now };
      this.linkCache.set(target, hit);
    }
    const mtime = hit.path ? await this.vault.statVaultNote(hit.path) : null;
    return { target, path: hit.path, mtime };
  }

  /** 過去 PAST_DONE_DAYS 日分のデイリーノートにある完了行のキーと ID */
  private async pastDone(today: string): Promise<PastDone> {
    const from = shiftDate(today, -PAST_DONE_DAYS);
    const dates = (await this.vault.listDates()).filter((d) => d >= from && d <= today);
    const keys = new Set<string>();
    const ids = new Set<string>();
    for (const d of dates) {
      const note = await this.vault.readNote(d);
      for (const b of todoBlocks(note.lines)) {
        const t = parseTask(b.raw);
        if (t.status !== 'x' && t.status !== 'X') continue;
        keys.add(t.key);
        if (t.taskId) ids.add(t.taskId);
      }
    }
    return { keys, ids };
  }

  /** ノートごとの doneStats 用の行（状態・キー・ID）。readNote が同じオブジェクトを返す間（mtime が同じ間）だけ使い回す */
  private noteTasksCache = new WeakMap<NoteFile, NoteTasks['tasks']>();

  /**
   * 直近 days 日の完了・追加・未完了の件数。それより DONE_LOOKBACK_DAYS 日前から読む（期間の前に完了済みの行・前からあるタスクを数えないため）。
   * その日数の中のノートが DONE_LOOKBACK_NOTES 件に満たなければ（長い休みの後など）、期間より前のノートを DONE_LOOKBACK_NOTES 件まで足す。
   * readNote は mtime が同じ間はキャッシュを返し、行のパースも同じ間は使い回すので、毎回の再構築で読み直しても重くない
   */
  private async doneStats(today: string, days = DONE_DAYS): Promise<DoneStats> {
    const from = shiftDate(today, -(days - 1));
    const lookFrom = shiftDate(from, -DONE_LOOKBACK_DAYS);
    const all = (await this.vault.listDates()).filter((d) => d <= today);
    const extra = all.filter((d) => d < from).slice(-DONE_LOOKBACK_NOTES)[0];
    const start = extra !== undefined && extra < lookFrom ? extra : lookFrom;
    const dates = all.filter((d) => d >= start);
    // 長い期間（最大 1 年あまり）を読むときに待ちが長くならないよう、同時に数件ずつ読む
    const notes = await mapLimit(dates, DONE_READ_CONCURRENCY, async (d) => {
      const note = await this.vault.readNote(d);
      let tasks = this.noteTasksCache.get(note);
      if (!tasks) {
        tasks = todoBlocks(note.lines).map((b) => {
          const t = parseTask(b.raw);
          return { status: t.status, key: t.key, taskId: t.taskId };
        });
        this.noteTasksCache.set(note, tasks);
      }
      return { date: d, tasks };
    });
    return doneStats(notes, today, days);
  }

  /** 完了の推移（一覧の上の棒グラフを押して開く長期の表示用）。直列キューには入れない（読むだけ） */
  doneHistory(days: number): Promise<DoneStats> {
    return this.doneStats(this.today(), days);
  }

  /**
   * エピックごとの進み具合（一覧の「エピック別」の見出し用）。数え方は epicMembers と同じ
   */
  async epics(noteDate: string): Promise<EpicSummary[]> {
    return summarizeEpics(await this.epicMembers(noteDate));
  }

  /**
   * エピックごとの対象タスク（表示中のノートの未完了と、過去を含めた完了）。表示中のノートから過去へ最大 EPIC_MAX_NOTES 件を読み、
   * epicMembers（src/epics.ts）で集める。直列キューには入れない（読むだけ）。readNote は mtime が同じ間はキャッシュを返す
   */
  async epicMembers(noteDate: string): Promise<Map<string, EpicMembers>> {
    const dates = (await this.vault.listDates())
      .filter((d) => d <= noteDate)
      .reverse()
      .slice(0, EPIC_MAX_NOTES);
    const notes = await mapLimit(dates, DONE_READ_CONCURRENCY, async (d) => {
      const note = await this.vault.readNote(d);
      return {
        date: d,
        tasks: todoBlocks(note.lines).map((b) => {
          const t = parseTask(b.raw);
          return {
            status: t.status,
            key: t.key,
            taskId: t.taskId,
            epic: t.epic,
            due: t.due,
            body: t.body,
            line: b.line,
          };
        }),
      };
    });
    // 名前を変えたエピックは、過去のノートに残る前の名前の行も今の名前として数える
    return epicMembers(notes, (await this.epicStore?.aliasMap()) ?? new Map());
  }

  /** 直列キューの中から呼ぶこと */
  async rebuild(): Promise<BoardState> {
    const today = this.today();
    const date = await this.vault.findLatest(today);
    const tasks: TaskView[] = [];
    if (date) {
      const note = await this.vault.readNote(date);
      const seen = new Map<string, number>();
      for (const b of todoBlocks(note.lines)) {
        const t = parseTask(b.raw);
        const n = seen.get(t.key) ?? 0;
        seen.set(t.key, n + 1);
        const links: LinkInfo[] = [];
        for (const target of t.links) links.push(await this.resolve(target));
        tasks.push({
          id: `${t.key}\u0000${n}`,
          line: b.line,
          raw: b.raw,
          status: t.status,
          checked: t.checked,
          body: t.body,
          key: t.key,
          due: t.due,
          group: dueGroup(t.due, today),
          taskId: t.taskId,
          epic: t.epic,
          duplicateId: false,
          blockId: t.blockId,
          links,
          tags: t.tags,
          children: b.children,
          contextId: null,
        });
      }
    }

    let contexts = await this.store.list();
    const firstPass = reconcile(tasks, contexts);
    // 未紐付けになりそうなものがあるときだけ、過去のノートを探す
    const needPast = firstPass.changes.some((c) => c.status === 'orphan') || firstPass.orphans.length > 0;
    const result = needPast ? reconcile(tasks, contexts, await this.pastDone(today)) : firstPass;
    if (result.changes.length > 0 || result.bindings.length > 0) {
      // 照合による自動更新では updated を進めない
      for (const ch of result.changes) await this.store.update(ch.id, { status: ch.status }, false);
      for (const b of result.bindings) {
        await this.store.update(
          b.id,
          {
            ...(b.task !== undefined ? { task: b.task } : {}),
            ...(b.taskId !== undefined ? { taskId: b.taskId } : {}),
          },
          false,
        );
      }
      contexts = await this.store.list();
    }
    for (const [idx, c] of result.linked) tasks[idx].contextId = c.id;
    const dupIds = new Set(result.duplicateIds);
    for (const t of tasks) t.duplicateId = !!t.taskId && dupIds.has(t.taskId);

    // 再紐付けの候補は、コンテキストの無いタスクのうち、照合で付く行（同じキーの先頭の行か、その ID の先頭の行）だけ
    const free = tasks.map((t, i) => ({ t, i })).filter(({ t }) => t.contextId === null && isBindable(tasks, t));
    const orphans: OrphanView[] = result.orphans.map((c) => ({
      id: c.id,
      task: c.task,
      updated: c.updated,
      candidates: topCandidates(
        c.task,
        free.map(({ t }) => t),
      ).map(({ index, score }) => ({
        taskId: free[index].t.id,
        body: free[index].t.body,
        score: Math.round(score * 100) / 100,
      })),
    }));

    const ctxMap: BoardState['contexts'] = {};
    for (const c of contexts) {
      ctxMap[c.id] = {
        id: c.id,
        task: c.task,
        ...(c.taskId ? { taskId: c.taskId } : {}),
        status: c.status,
        updated: c.updated,
        body: c.body,
        log: c.log,
        ...sessionsView(c),
      };
    }

    const body = {
      today,
      vaultName: this.vaultName,
      note: date
        ? {
            date,
            obsidianUrl: `obsidian://open?vault=${encodeURIComponent(this.vaultName)}&file=daily_note/${date}`,
          }
        : null,
      tasks,
      orphans,
      contexts: ctxMap,
      unresolvedLinks: tasks.reduce((n, t) => n + t.links.filter((l) => !l.path).length, 0),
      missingIds: tasks.filter((t) => !t.taskId).length,
      duplicateIds: result.duplicateIds,
      done: await this.doneStats(today),
      epicContexts: ((await this.epicStore?.list()) ?? [])
        .map((c) => ({
          id: c.id,
          name: c.name,
          aliases: c.aliases,
          updated: c.updated,
          body: c.body,
          log: c.log,
          ...sessionsView(c),
        }))
        .sort((a, b) => a.name.localeCompare(b.name, 'ja')),
    };
    const json = JSON.stringify(body);
    if (json !== this.lastJson || !this.state) {
      this.lastJson = json;
      this.version++;
      this.state = { version: this.version, ...body };
    }
    return this.state;
  }

  findTask(id: string): TaskView | undefined {
    return this.state?.tasks.find((t) => t.id === id);
  }
}
