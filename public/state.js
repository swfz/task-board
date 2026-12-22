// ポーリング結果のマージと作業の時系列の表示（public/app.js から使う。型は state.d.ts、テストは src/state.test.ts）

import { CANCELED, COLUMNS } from './kanban.js';

// Obsidian の [[target|alias]] を表示用の文字列にする
export const wikiText = (s) => s.replace(/\[\[([^\]|]+?)(?:\|([^\]]+))?\]\]/g, (_, t, a) => a ?? t.split('/').pop());

export const sameJson = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);

/** 内容が同じものは前の参照を使い回す */
export const mergeState = (prev, next) => {
  if (!prev) return next;
  const oldTasks = new Map(prev.tasks.map((t) => [t.id, t]));
  const tasks = next.tasks.map((t) => {
    const o = oldTasks.get(t.id);
    return o && sameJson(o, t) ? o : t;
  });
  const contexts = {};
  for (const [id, c] of Object.entries(next.contexts)) {
    contexts[id] = prev.contexts[id] && sameJson(prev.contexts[id], c) ? prev.contexts[id] : c;
  }
  const orphans = sameJson(prev.orphans, next.orphans) ? prev.orphans : next.orphans;
  const duplicateIds = sameJson(prev.duplicateIds, next.duplicateIds) ? prev.duplicateIds : next.duplicateIds;
  const done = sameJson(prev.done, next.done) ? prev.done : next.done;
  const oldEpics = new Map((prev.epicContexts ?? []).map((c) => [c.id, c]));
  const epicContexts = (next.epicContexts ?? []).map((c) => {
    const o = oldEpics.get(c.id);
    return o && sameJson(o, c) ? o : c;
  });
  return { ...next, tasks, contexts, orphans, duplicateIds, done, epicContexts };
};

// ---- 作業の時系列 ----

// 列の記号と名前は kanban.js の表に合わせる
export const STATUS_LABEL = {
  ...Object.fromEntries(COLUMNS.map((c) => [c.status, c.label])),
  X: '完了',
  [CANCELED]: '取り消し',
};
export const statusLabel = (c) => STATUS_LABEL[c] ?? `[${c}]`;

export const eventText = (e) => {
  switch (e.type) {
    case 'added':
      return `Todo に追加（${statusLabel(e.status)}${e.due ? `、期限 ${e.due}` : ''}）`;
    case 'due_changed':
      return e.from === null
        ? `期限を設定: ${e.to}`
        : e.to === null
          ? `期限を削除（${e.from}）`
          : `期限を変更: ${e.from} → ${e.to}`;
    case 'status_changed':
      return `状態: ${statusLabel(e.from)} → ${statusLabel(e.to)}`;
    case 'children_changed':
      return [...e.added.map((c) => `＋ ${wikiText(c)}`), ...e.removed.map((c) => `－ ${wikiText(c)}`)].join('\n');
    default:
      return e.type;
  }
};

export const EVENT_TITLE = {
  added: '追加',
  due_changed: '期限',
  status_changed: '状態',
  children_changed: 'サブ項目',
};

/** 自動イベントと作業ログを 1 本にまとめる（新しい順）。同じ日の中では作業ログを先に出す */
export const mergeTimeline = (history, log) => {
  // Only show known event types (e.g. drop `gap` from an older server process)
  const auto = (history?.events ?? [])
    .filter((e) => e.type in EVENT_TITLE)
    .map((e, i) => ({ kind: 'auto', date: e.date, order: i, event: e }));
  const manual = (log ?? []).map((l, i) => ({ kind: 'log', date: l.date, order: i, entry: l }));
  return [...auto, ...manual].sort(
    (a, b) => b.date.localeCompare(a.date) || (a.kind === b.kind ? b.order - a.order : a.kind === 'log' ? -1 : 1),
  );
};
