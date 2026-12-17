// タスク 1 件の内容をまとめて返す（GET /api/task?id=）。Claude Code のスキル（task-pickup）が、タスク ID だけから
// 何をするタスクか・経緯・作業ログ・参照リンク・紐づいたセッションを読むために使う。
// server.ts は import した時点でサーバーを起動するので、テストから呼べるようにここへ切り出している。

import { collectLinks } from '../public/link.js';
import type { BoardState, LinkInfo } from './board.ts';
import type { ContextStore, TaskContext, WorkLogEntry } from './context.ts';
import type { EpicContextStore } from './epic-context.ts';
import type { HistoryService } from './history.ts';
import type { ClaudeSession } from './sessions.ts';
import { TASK_ID_CHARS, TASK_ID_LEN } from './taskid.ts';
import { InvalidInputError, parseTask } from './todo.ts';
import type { Vault } from './vault.ts';
import { ConflictError, NotFoundError } from './vault.ts';

/** 行の ID の形（採番と同じ 31 文字 × 6 文字） */
export const TASK_ID_RE = new RegExp(`^[${TASK_ID_CHARS}]{${TASK_ID_LEN}}$`);

export interface TaskDetail {
  /** current: 表示中のノートの行 / past: 表示中のノートに無く、過去のノートで見つかった（完了して繰り越されなかったなど） */
  found: 'current' | 'past';
  /** 表示中のノートの日付 */
  noteDate: string;
  /** 行が書かれていたノートの日付（past なら最後に見つかったノート） */
  date: string;
  task: {
    taskId: string;
    /** ファイルの行番号（0 始まり） */
    line: number;
    raw: string;
    body: string;
    status: string;
    checked: boolean;
    due: string | null;
    epic: string | null;
    tags: string[];
    children: string[];
    /** リンク先ノート（`[[...]]`）。path は Vault の中のパス（解決できなければ null） */
    links: { target: string; path: string | null }[];
  };
  context: {
    id: string;
    status: TaskContext['status'];
    updated: string;
    body: string;
    log: WorkLogEntry[];
    sessions: ClaudeSession[];
    sessionsBroken?: true;
  } | null;
  /** タスクのエピックのコンテキスト（背景・目的）。エピックが無い・まだ書かれていなければ null */
  epicContext: { id: string; name: string; updated: string; body: string } | null;
  /** 参照リンク（画面の「参照リンク」と同じ集め方。サブ項目 → Todo → コンテキスト → 作業ログ。表示名はコンテキストのものを優先） */
  refLinks: { url: string; name: string; sources: string[] }[];
}

export interface TaskDetailDeps {
  state: BoardState;
  history: HistoryService;
  vault: Vault;
  store: ContextStore;
  epicStore: EpicContextStore;
}

export const taskIdParam = (v: string | null): string => {
  const id = (v ?? '').trim();
  if (!TASK_ID_RE.test(id)) throw new InvalidInputError(`id はタスク ID（${TASK_ID_LEN} 文字）で指定してください`);
  return id;
};

const childText = (line: string): string => line.trim().replace(/^- /, '');

export const taskDetail = async (deps: TaskDetailDeps, taskId: string): Promise<TaskDetail> => {
  const { state } = deps;
  if (!state.note) throw new NotFoundError('表示できるデイリーノートがありません');
  const noteDate = state.note.date;
  const rows = state.tasks.filter((t) => t.taskId === taskId);
  if (rows.length > 1)
    throw new ConflictError(`ID ${taskId} が複数の行に書かれています。重複した行の [id:: ] を直してください`);

  let found: TaskDetail['found'];
  let date: string;
  let task: TaskDetail['task'];
  let context: TaskContext | null = null;
  if (rows.length === 1) {
    const t = rows[0];
    found = 'current';
    date = noteDate;
    task = {
      taskId,
      line: t.line,
      raw: t.raw,
      body: t.body,
      status: t.status,
      checked: t.checked,
      due: t.due,
      epic: t.epic,
      tags: t.tags,
      children: t.children.map(childText),
      links: t.links.map(({ target, path }: LinkInfo) => ({ target, path })),
    };
    if (t.contextId) context = await deps.store.get(t.contextId);
  } else {
    const hit = await deps.history.findById(taskId, noteDate);
    if (!hit) throw new NotFoundError(`ID ${taskId} のタスクが見つかりません（表示中のノートと過去のノート）`);
    const p = parseTask(hit.block.raw);
    found = 'past';
    date = hit.date;
    const links: TaskDetail['task']['links'] = [];
    for (const target of p.links) links.push({ target, path: await deps.vault.resolveLink(target) });
    task = {
      taskId,
      line: hit.block.line,
      raw: hit.block.raw,
      body: p.body,
      status: p.status,
      checked: p.checked,
      due: p.due,
      epic: p.epic,
      tags: p.tags,
      children: hit.block.children.map(childText),
      links,
    };
  }
  // 表示中のノートに無い（照合で紐付いていない）ときも、ID を記録したコンテキストがあれば読む
  context ??= (await deps.store.list()).find((c) => c.taskId === taskId && c.status !== 'deleted') ?? null;

  const epic = task.epic ? await deps.epicStore.getByName(task.epic) : null;
  const refLinks = collectLinks(
    [
      { source: 'サブ項目', texts: task.children },
      { source: 'Todo', texts: [task.body] },
      { source: 'コンテキスト', texts: [context?.body ?? ''] },
      { source: '作業ログ', texts: (context?.log ?? []).map((l) => l.text) },
    ],
    'コンテキスト',
  ); // 画面と同じく、コンテキストで直した表示名を優先する
  return {
    found,
    noteDate,
    date,
    task,
    context: context
      ? {
          id: context.id,
          status: context.status,
          updated: context.updated,
          body: context.body,
          log: context.log,
          ...(context.sessionsRaw !== undefined
            ? { sessions: [], sessionsBroken: true as const }
            : { sessions: context.sessions ?? [] }),
        }
      : null,
    epicContext: epic ? { id: epic.id, name: epic.name, updated: epic.updated, body: epic.body } : null,
    refLinks,
  };
};
