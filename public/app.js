// Task Board のフロント。ビルド不要の ESM（Preact + htm を CDN の固定バージョンで読む）。
// ちらつき対策:
//   - ポーリング結果が前回と同じなら state を更新しない（サーバー側の version で判定）
//   - 変わったときも、内容が同じタスク・コンテキストは前の参照を使い回し、行コンポーネントは再描画しない
//   - 子に渡すハンドラは 1 度だけ作った actions オブジェクトにまとめる
import {
  Component,
  html,
  render,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'https://unpkg.com/htm@3.1.1/preact/standalone.module.js';
import { marked } from 'https://cdn.jsdelivr.net/npm/marked@15.0.12/lib/marked.esm.js';
import DOMPurify from 'https://cdn.jsdelivr.net/npm/dompurify@3.2.6/dist/purify.es.mjs';
import {
  isIdentity,
  moveBlocksBefore,
  pickedAfterRemove,
  pickEntry,
  rangeIds,
  resolvePicked,
  stepBlocks,
  taskAfterRemove,
} from './order.js';
import {
  ADDED_WITHIN_OPTIONS,
  addedTodayCount,
  addedWithin,
  daysBetween,
  dueLabel,
  dueSummary,
  isNearDue,
  matchesAnyDueFilter,
  openCount,
  toggleDueFilter,
} from './due.js';
import { buildCalendar, calendarDates, defaultDay, monthOf, shiftMonth } from './calendar.js';
import { doneSummary, lineSegments, linePoints, openTrend, weeklyAverages, weeklyTotals } from './done.js';
import { clampListWidth, GUTTER, listBounds, MAIN_PAD } from './layout.js';
import {
  appendLink,
  collectLinks,
  extractLinks,
  linkKind,
  linkTitle,
  normalizeUrl,
  renamableUrls,
  renameLink,
} from './link.js';
import { sessionIdFrom, shortSessionId, tildePath } from './session.js';
import { buildTimeline } from './epic-timeline.js';
import { EVENT_TITLE, eventText, mergeState, mergeTimeline, sameJson, statusLabel, wikiText } from './state.js';
import { COLUMNS, columnAt, columnOf, findGrabbed, kanbanColumns, unknownMark } from './kanban.js';
import { LINK_ICONS } from './link-icons.js';

const POLL_MS = 2000;
const GROUPS = [
  { id: 'overdue', label: '期限切れ' },
  { id: 'week', label: '今週（7日以内）' },
  { id: 'later', label: 'それ以降' },
  { id: 'none', label: '期限なし' },
];

// 一覧の表示（ノート順 / 期限別 / エピック別 / カレンダー / カンバン）。localStorage が使えない環境では既定のノート順で動く
const VIEW_KEY = 'taskBoard.view';
const VIEWS = [
  { id: 'note', label: 'ノート順' },
  { id: 'due', label: '期限別' },
  { id: 'epic', label: 'エピック別' },
  { id: 'calendar', label: 'カレンダー' },
  { id: 'kanban', label: 'カンバン' },
];
const loadView = () => {
  try {
    const v = localStorage.getItem(VIEW_KEY);
    return VIEWS.some((x) => x.id === v) ? v : 'note';
  } catch {
    return 'note';
  }
};
const saveView = (v) => {
  try {
    localStorage.setItem(VIEW_KEY, v);
  } catch {
    // 覚えられなくても表示は切り替える
  }
};

// 左のエピック一覧を開いているか。既定は畳む。localStorage が使えなければ毎回畳んだ状態から
const EPIC_SIDE_KEY = 'taskBoard.epicSide';
const loadEpicSide = () => {
  try {
    return localStorage.getItem(EPIC_SIDE_KEY) === '1';
  } catch {
    return false;
  }
};
const saveEpicSide = (open) => {
  try {
    localStorage.setItem(EPIC_SIDE_KEY, open ? '1' : '0');
  } catch {
    // 覚えられなくても開閉はする
  }
};

// 一覧の幅（2 カラムのときだけ）。null は既定（一覧 1fr : 詳細 1.1fr）。localStorage が使えなくても既定で動く
const LIST_W_KEY = 'taskBoard.listWidth';
const loadListWidth = () => {
  try {
    const v = Number(localStorage.getItem(LIST_W_KEY));
    return Number.isFinite(v) && v > 0 ? v : null;
  } catch {
    return null;
  }
};
const saveListWidth = (v) => {
  try {
    if (v === null) localStorage.removeItem(LIST_W_KEY);
    else localStorage.setItem(LIST_W_KEY, String(Math.round(v)));
  } catch {
    // 覚えられなくても幅は変える
  }
};

// 縦長の画面では上に一覧、下に詳細ペインを置く（CSS の @media (orientation: portrait) と同じ条件）。
// 一覧の高さは、上下のペインに使える高さ（ヘッダ・padding・仕切りを除く）に対する比率で覚える。null は既定（一覧 1 : 詳細 1.1）。
// 表示の丸め（一覧 120px 以上・詳細 160px 以上）は CSS の clamp() でするので、ウィンドウの高さが変わっても JS で測り直さない
const PORTRAIT_MQ = '(orientation: portrait)';
const LIST_H_KEY = 'taskBoard.listHeightRatio';
// カンバンは列に高さが要るので、ほかの表示とは別に覚え、既定も高くする
const KANBAN_H_KEY = 'taskBoard.kanbanHeightRatio';
const KANBAN_RATIO = 0.65;
const LIST_H_MIN = 120;
const DETAIL_H_MIN = 160;
const loadListRatio = (key) => {
  try {
    const v = Number(localStorage.getItem(key));
    return Number.isFinite(v) && v > 0 && v < 1 ? v : null;
  } catch {
    return null;
  }
};
const saveListRatio = (key, v) => {
  try {
    if (v === null) localStorage.removeItem(key);
    else localStorage.setItem(key, v.toFixed(4));
  } catch {
    // 覚えられなくても高さは変える
  }
};
const usePortrait = () => {
  const [portrait, setPortrait] = useState(() => window.matchMedia(PORTRAIT_MQ).matches);
  useEffect(() => {
    const mq = window.matchMedia(PORTRAIT_MQ);
    const onChange = (e) => setPortrait(e.matches);
    mq.addEventListener('change', onChange);
    setPortrait(mq.matches);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return portrait;
};

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const api = {
  async state(version) {
    const res = await fetch(`/api/state?v=${version}`, { cache: 'no-store' });
    if (!res.ok) throw new ApiError(res.status, (await res.json().catch(() => ({}))).error ?? res.statusText);
    return res.json();
  },
  async note(path) {
    const res = await fetch(`/api/note?path=${encodeURIComponent(path)}`);
    if (!res.ok) throw new ApiError(res.status, (await res.json().catch(() => ({}))).error ?? res.statusText);
    return (await res.json()).content;
  },
  // タスク 1 件の内容（ID で引く）。表示中のノートに無ければサーバーが過去のノートを遡る（エピックの詳細の完了したタスク）
  async task(id) {
    const res = await fetch(`/api/task?id=${encodeURIComponent(id)}`, { cache: 'no-store' });
    if (!res.ok) throw new ApiError(res.status, (await res.json().catch(() => ({}))).error ?? res.statusText);
    return res.json();
  },
  async epics() {
    const res = await fetch('/api/epics', { cache: 'no-store' });
    if (!res.ok) throw new ApiError(res.status, (await res.json().catch(() => ({}))).error ?? res.statusText);
    return res.json();
  },
  // エピックのタイムライン（タスクごとの追加日〜完了日と、変化・作業ログ・セッションの日付）
  async epicTimeline(name) {
    const res = await fetch(`/api/epic/timeline?name=${encodeURIComponent(name)}`, { cache: 'no-store' });
    if (!res.ok) throw new ApiError(res.status, (await res.json().catch(() => ({}))).error ?? res.statusText);
    return res.json();
  },
  async added() {
    const res = await fetch('/api/task/added', { cache: 'no-store' });
    if (!res.ok) throw new ApiError(res.status, (await res.json().catch(() => ({}))).error ?? res.statusText);
    return res.json();
  },
  async done(days) {
    const res = await fetch(`/api/done?days=${days}`, { cache: 'no-store' });
    if (!res.ok) throw new ApiError(res.status, (await res.json().catch(() => ({}))).error ?? res.statusText);
    return res.json();
  },
  async history(key, taskId) {
    const q = `key=${encodeURIComponent(key)}${taskId ? `&taskId=${encodeURIComponent(taskId)}` : ''}`;
    const res = await fetch(`/api/task/history?${q}`, { cache: 'no-store' });
    if (!res.ok) throw new ApiError(res.status, (await res.json().catch(() => ({}))).error ?? res.statusText);
    return res.json();
  },
  async post(path, body) {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, data.error ?? res.statusText);
    return data;
  },
};

// Tags are shown as chips, so drop them from the one-line body (same pattern as src/todo.ts TAG_RE)
const stripTags = (s) =>
  s
    .replace(/(^|\s)#[^\s#[\]]+/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();

// Stable hue per tag so the same label always has the same color
const tagHue = (tag) => {
  let h = 0;
  for (const ch of tag) h = (h * 31 + ch.codePointAt(0)) % 360;
  return h;
};

// The × is overlaid inside the chip (absolute), so showing it on hover never changes the chip width
/** その行でタグの入力欄を開いているか（行番号と行の全文が一致するときだけ） */
const tagOpenFor = (t, p) => !!p && p.line === t.line && p.raw === t.raw;

/** Ctrl（Mac は ⌘）・Shift 付きのクリックか。行の中の部品（タグ・期限・チェックボックスなど）は、これなら自分の動作をせず行の選択に回す */
const withModifier = (e) => e.ctrlKey || e.metaKey || e.shiftKey;

/** Mac か（Backspace でも削除する）。Windows などでは Backspace を誤って押しても削除の確認を出さない */
const IS_MAC = (() => {
  try {
    return /mac|iphone|ipad/i.test(navigator.userAgentData?.platform || navigator.platform || '');
  } catch {
    return false;
  }
})();

const TagChips = ({ tags, onPick, onRemove }) =>
  tags.length === 0
    ? null
    : html`<span class="tags"
        >${tags.map(
          (t) =>
            html`<span
              class="tag-chip"
              key=${t}
              style=${`--h: ${tagHue(t)}`}
              title=${`#${t} で絞り込む`}
              data-tag=${t}
              onClick=${(e) => {
                if (withModifier(e)) return;
                e.stopPropagation();
                onPick?.(t);
              }}
              >${t}${
                onRemove
                  ? html`<button
                      type="button"
                      class="tag-x"
                      aria-label=${`#${t} を外す`}
                      title=${`#${t} を外す`}
                      data-tag-remove=${t}
                      onClick=${(e) => {
                        if (withModifier(e)) return;
                        e.stopPropagation();
                        onRemove(t);
                      }}
                    >
                      ×
                    </button>`
                  : null
              }</span
            >`,
        )}</span
      >`;

/**
 * タグの入力欄。表示中のノートで使われているタグを前方一致で候補に出し、↑↓ と Enter で選ぶ。
 * Enter で追加して欄を空にし、続けて足せる。Esc で onClose（無ければ入力を消してフォーカスを外す）。
 * 候補は actions.noteTags() で描画のたびに引く（一覧の行に候補の配列を props で渡さない）
 */
const TagInput = ({ task, actions, autoFocus = false, onClose }) => {
  const [text, setText] = useState('');
  const [hi, setHi] = useState(-1);
  const [focused, setFocused] = useState(false);
  const ref = useRef(null);
  const sending = useRef(false);
  // autoFocus は DOM に付いた時点で（effect を待たずに）フォーカスする。行が作り直されても入力を続けられるように
  const attach = useCallback((el) => {
    // 新しく作った部分木では、ref の時点でまだ DOM に入っていないことがあるので、そのときは描画の直後に回す
    if (el && autoFocus && ref.current !== el) el.isConnected ? el.focus() : queueMicrotask(() => el.focus());
    ref.current = el;
  }, []);
  const q = text.trim().replace(/^#/, '').toLowerCase();
  const cands = focused
    ? actions
        .noteTags()
        .filter((t) => !task.tags.includes(t) && t.toLowerCase().startsWith(q))
        .slice(0, 8)
    : [];
  const cur = hi < cands.length ? hi : -1;
  // ↑↓ で選んだ候補を見える位置へ
  const listRef = useRef(null);
  useEffect(() => {
    if (cur >= 0) listRef.current?.children[cur]?.scrollIntoView({ block: 'nearest' });
  }, [cur]);
  const add = async (tag) => {
    const v = tag.trim();
    if (!v || sending.current) return;
    sending.current = true;
    try {
      if (await actions.editTags(task, [v], [])) {
        setText('');
        setHi(-1);
      }
    } finally {
      sending.current = false;
    }
  };
  const onKeyDown = (e) => {
    if (e.isComposing) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!cands.length) return;
      const n = cands.length;
      setHi(e.key === 'ArrowDown' ? (cur + 1) % n : cur <= 0 ? n - 1 : cur - 1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      add(cur >= 0 ? cands[cur] : text);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (onClose) onClose();
      else {
        setText('');
        setHi(-1);
        ref.current?.blur();
      }
    }
  };
  return html`<span class="tag-input">
    <input
      type="text"
      ref=${attach}
      aria-label="タグを追加"
      placeholder="#タグ（Enter で追加）"
      autocomplete="off"
      data-tag-input
      value=${text}
      onInput=${(e) => {
        setText(e.currentTarget.value);
        setHi(-1);
      }}
      onFocus=${() => setFocused(true)}
      onBlur=${() => setFocused(false)}
      onKeyDown=${onKeyDown}
    />
    ${
      cands.length
        ? html`<ul
            class="tag-suggest"
            role="listbox"
            data-tag-suggest
            ref=${listRef}
            onMouseDown=${(e) => e.preventDefault()}
          >
            ${cands.map(
              (t, i) =>
                html`<li
                  key=${t}
                  role="option"
                  aria-selected=${i === cur}
                  class=${i === cur ? 'active' : ''}
                  data-suggest=${t}
                  onMouseDown=${(e) => e.preventDefault()}
                  onClick=${(e) => {
                    e.stopPropagation();
                    add(t);
                  }}
                >
                  #${t}
                </li>`,
            )}
          </ul>`
        : null
    }
  </span>`;
};

/** 一覧の行に重ねるタグの入力欄。外側（＋ボタンを除く）を押すと閉じる */
const TagPopover = ({ task, actions }) => {
  const root = useRef(null);
  useEffect(() => {
    const onDown = (e) => {
      if (!root.current?.parentElement?.contains(e.target)) actions.closeTags();
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, []);
  return html`<div class="tag-pop" ref=${root} data-tag-pop onClick=${(e) => e.stopPropagation()}>
    <${TagInput} task=${task} actions=${actions} autoFocus=${true} onClose=${actions.closeTags} />
  </div>`;
};

// 外部へのリンク（議事録・Slack など）は、ボードを残したまま新しいタブで開く
DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A' && /^https?:\/\//i.test(node.getAttribute('href') ?? '')) {
    node.setAttribute('target', '_blank');
    node.setAttribute('rel', 'noopener noreferrer');
  }
});

/** Obsidian の [[リンク]] は Vault の外では開けないので、コード表記で名前だけ見せる */
const wikiToCode = (src) => src.replace(/\[\[([^\]|]+?)(?:\|([^\]]+))?\]\]/g, (_, t, a) => `\`${a ?? t}\``);

const renderMarkdown = (src) =>
  DOMPurify.sanitize(marked.parse(wikiToCode(src.replace(/^---\n[\s\S]*?\n---\n?/, '')), { gfm: true, breaks: true }));

/** 1 行のテキスト（サブ項目・作業ログ）の中の Markdown リンクと URL を押せるようにする */
const renderInline = (src) => DOMPurify.sanitize(marked.parseInline(wikiToCode(src), { gfm: true }));

/** props が浅く同じなら再描画しない（preact/compat の memo の代わり） */
class Pure extends Component {
  shouldComponentUpdate(next) {
    const keys = new Set([...Object.keys(this.props), ...Object.keys(next)]);
    for (const k of keys) if (this.props[k] !== next[k]) return true;
    return false;
  }
}

/**
 * 行に重ねる期限の入力欄。Enter かフォーカスが外れたとき（作り直しで消えるときも）に、値が変わっていれば保存する。
 * Esc は取り消し。空で確定したら期限を削除する。入力途中の日付（badInput）は保存しない。確定は 1 回だけ
 */
const DueInput = ({ task, actions, onDone }) => {
  const ref = useRef(null);
  const settled = useRef(false);
  const latest = useRef(task);
  latest.current = task;
  // 消えるときは ref が先に外れることがあるので、最後に見た値を覚えておく。
  // 比べる元は「入力欄に入った値」（ISO 形式でない期限は入力欄では空になるので、触らずに閉じても消さない）
  const seen = useRef({ value: task.due ?? '', bad: false });
  const base = useRef(task.due ?? '');
  const read = () => {
    const el = ref.current;
    if (el) seen.current = { value: el.value, bad: !!el.validity?.badInput };
    return seen.current;
  };
  const finish = (save) => {
    if (settled.current) return;
    settled.current = true;
    const { value, bad } = read();
    onDone();
    if (!save || bad || value === base.current) return;
    actions.setDue(latest.current, value || null);
  };
  // 値は DOM に付いた時点で 1 度だけ入れる（入力中に行が描き直されても、入力途中の値を書き戻さない）。
  // effect は描画の後に回るので、それより先に Enter が来ても空の値と取り違えないよう ref のコールバックで入れる
  const attach = useCallback((el) => {
    if (el && ref.current !== el) {
      el.value = latest.current.due ?? '';
      base.current = el.value;
      seen.current = { value: el.value, bad: false };
      el.isConnected ? el.focus() : queueMicrotask(() => el.focus());
    }
    ref.current = el;
  }, []);
  useEffect(() => () => finish(true), []);
  return html`<input
    type="date"
    class="due-input"
    ref=${attach}
    aria-label="期限（行）"
    data-due-input
    onClick=${(e) => e.stopPropagation()}
    onInput=${read}
    onKeyDown=${(e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        finish(true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        finish(false);
      }
    }}
    onBlur=${() => finish(true)}
  />`;
};

/**
 * 行の期限の欄。日付と残り日数（「2026-12-05」「あと3日」）を別の列に出し、行をまたいで揃える（today はサーバーの日付。完了したタスクは日付だけで、残り日数の列は空のまま枠を取る）。
 * 列は固定幅で、日付の列だけが縮んで省略される（残り日数は切らない）。一覧が狭いときは CSS で日付の列を隠す。
 * クリックでその場の入力欄を重ねて出す（行の選択にはしない）。期限の無い行はホバーで「期限＋」
 */
const DueCell = ({ task, today, actions }) => {
  const [editing, setEditing] = useState(false);
  const overdue = task.group === 'overdue' && !task.checked;
  // 期限まで 7 日以内（期限別の「今週」と同じ区切り）は黄にする。完了したタスクは色を付けない
  const soon = task.group === 'week' && !task.checked;
  // 期限が今日・明日（翌営業日まで。土日・祝日をとばす）のものはオレンジ（黄の中でも差し迫ったものを見分ける）
  const near = soon && isNearDue(task.due, today);
  const label = dueLabel(task.due, today, task.checked);
  return html`<span
    class=${`due${overdue ? ' overdue' : ''}${soon ? ' soon' : ''}${near ? ' near' : ''}${label?.rel ? ' has-rel' : ''}${editing ? ' editing' : ''}`}
    data-due
    title=${label ? `${label.title}\nクリックで期限を変更` : 'クリックで期限を変更'}
    onClick=${(e) => {
      // 修飾キー付きなら行の選択に回す。ただし編集中の入力欄の中のクリックは従来どおり行に伝えない
      if (withModifier(e) && !editing) return;
      e.stopPropagation();
      setEditing(true);
    }}
  >
    ${
      label
        ? html`<span class="due-date">${label.date}</span><span class="due-rel">${label.rel}</span>`
        : html`<span class="due-add" aria-hidden="true">期限＋</span>`
    }
    ${editing ? html`<${DueInput} task=${task} actions=${actions} onDone=${() => setEditing(false)} />` : null}
  </span>`;
};

/**
 * 行のエピック。タグのチップと見分けるため、角の四角いチップに ◆ を付ける。押すとそのエピックで絞り込む（もう一度押すと解除）。
 * エピックの無い行は何も出さない（本文の幅が広がるだけで、期限などの列は動かない）
 */
const EpicChip = ({ epic, onPick }) =>
  epic
    ? html`<button
        type="button"
        class="epic-chip"
        data-epic=${epic}
        title=${`エピック: ${epic}\nクリックでこのエピックに絞り込む（もう一度押すと解除）`}
        onClick=${(e) => {
          if (withModifier(e)) return;
          e.stopPropagation();
          onPick(epic);
        }}
      >
        <span class="epic-mark" aria-hidden="true">◆</span><span class="epic-name">${epic}</span>
      </button>`
    : null;

/**
 * 追加から何日か（一覧の期限の左の列）。追加日は過去のデイリーノートを遡って最初に現れた日（詳細の「追加日」と同じ）。
 * 届く前・見つからないとき・完了したタスクも同じ幅の枠を取り、空にする
 */
const AgeCell = ({ added, truncated, today }) => {
  const n = added ? daysBetween(added, today) : NaN;
  const ok = Number.isFinite(n) && n >= 0;
  const text = !ok ? '' : n === 0 ? '今日' : `${truncated ? '>' : ''}${n}日前`;
  const title = ok
    ? `追加日 ${truncated ? '〜' : ''}${added}（${n === 0 ? '今日' : `${n} 日前`}）${truncated ? '\n遡る上限で打ち切ったので、これより前から有る可能性があります' : ''}`
    : '';
  return html`<span class=${`age${ok && n >= AGE_OLD_DAYS ? ' old' : ''}`} data-age title=${title}>${text}</span>`;
};
/** これ以上前に追加されたタスクは、経過日数を少し目立たせる（長く残っているものに気付けるように） */
const AGE_OLD_DAYS = 14;
/**
 * 行に渡す追加日。追加日（added）が届いていて、その行が無い（取り直す前に追加したばかりの）ときは今日とする
 * （一覧の上の「今日追加」の件数・追加日の絞り込みと同じ扱い）。届く前は null
 */
const addedDateOf = (added, id, today) => (added ? (added[id]?.addedDate ?? today) : null);

class TaskRow extends Pure {
  render({
    task,
    today,
    selected,
    actions,
    movable = false,
    dragging = false,
    tagOpen = false,
    added = null,
    addedTruncated = false,
  }) {
    // 今日追加したタスクは行の左端の線をシアンにする（選択中はピンクを優先。完了したものも、追加日の「今日」の絞り込みと同じく含める）
    const addedToday = !!added && !addedTruncated && added === today;
    return html`<div
      class=${`row${selected ? ' selected' : ''}${task.checked ? ' done' : ''}${dragging ? ' dragging' : ''}${addedToday ? ' added-today' : ''}`}
      data-task-id=${task.id}
      onMouseDown=${(e) => {
        // Shift+クリックで本文の文字が範囲選択されないようにする（行の中で開いたタグ・期限の入力欄は除く）
        if (e.shiftKey && !e.target.closest?.('input, textarea')) e.preventDefault();
      }}
      onClick=${(e) => actions.select(task.id, e)}
    >
      <span
        class=${`grip${movable ? '' : ' off'}`}
        data-grip
        aria-hidden="true"
        title=${movable ? 'ドラッグで並べ替え' : ''}
        onPointerDown=${(e) => movable && actions.dragStart(e, task)}
        onClick=${(e) => e.stopPropagation()}
        >⋮⋮</span
      >
      <input
        type="checkbox"
        checked=${task.checked}
        aria-label="完了"
        onClick=${(e) => {
          e.preventDefault();
          // 修飾キー付きなら完了を切り替えず、行の選択に回す。フォーカスを残すと Esc・Alt+↑↓ が入力欄扱いで効かないので外す
          if (withModifier(e)) {
            e.currentTarget.blur();
            return;
          }
          e.stopPropagation();
          actions.toggle(task);
          // フォーカスを残すと Esc・Alt+↑↓ が入力欄扱いで効かないので外す
          e.currentTarget.blur();
        }}
      />
      <span class="body" title=${task.body}>${wikiText(stripTags(task.body))}</span>
      <${TagChips} tags=${task.tags} onPick=${actions.filterTag} onRemove=${(t) => actions.editTags(task, [], [t])} />
      <${EpicChip} epic=${task.epic} onPick=${actions.filterEpic} />
      <span class=${`tag-add-wrap${tagOpen ? ' open' : ''}`}>
        <button
          type="button"
          class="tag-add"
          aria-label="タグを追加"
          title="タグを追加"
          data-tag-add
          onClick=${(e) => {
            if (withModifier(e)) return;
            e.stopPropagation();
            actions.toggleTags(task);
          }}
        >
          ＋
        </button>
        ${tagOpen ? html`<${TagPopover} task=${task} actions=${actions} />` : null}
      </span>
      <${AgeCell} added=${task.checked ? null : added} truncated=${addedTruncated} today=${today} />
      <${DueCell} task=${task} today=${today} actions=${actions} />
      <span class="row-del-wrap">
        <button
          type="button"
          class="row-del"
          aria-label="削除"
          title="このタスクを削除"
          data-row-delete
          onClick=${(e) => {
            // 修飾キー付きなら行の選択に回す
            if (withModifier(e)) return;
            e.stopPropagation();
            // フォーカスを残すと、確認後の Delete キー・Esc が入力欄扱いになるので外す
            e.currentTarget.blur();
            actions.remove(task);
          }}
        >
          ×
        </button>
      </span>
    </div>`;
  }
}

/**
 * カンバンのカード。押すと選択（詳細を開く）、列をまたいでドラッグすると状態を変える。
 * マウスはカードのどこを掴んでもよい。タッチは列の縦スクロールと両立するよう、ハンドル（⋮⋮）だけで掴む。
 * 期限・タグの編集と完了のチェックは詳細ペインで行う（列がスクロールするので、重ねる入力欄は置かない）
 */
class KanbanCard extends Pure {
  render({ task, today, selected, dragging, addedToday, actions }) {
    const mark = unknownMark(task.status);
    const due = dueLabel(task.due, today, task.checked);
    const tone = task.checked
      ? ''
      : task.group === 'overdue'
        ? ' overdue'
        : task.group === 'week'
          ? isNearDue(task.due, today)
            ? ' near'
            : ' soon'
          : '';
    return html`<div
      class=${`kcard${selected ? ' selected' : ''}${task.checked ? ' done' : ''}${dragging ? ' dragging' : ''}${addedToday ? ' added-today' : ''}`}
      data-task-id=${task.id}
      onPointerDown=${(e) => actions.cardDragStart(e, task)}
      onClick=${(e) => actions.select(task.id, e)}
    >
      <span class="kcard-grip" data-grip aria-hidden="true">⋮⋮</span>
      <div class="kcard-main">
        <div class="kcard-body" title=${task.body}>
          ${mark ? html`<span class="kcard-mark" data-unknown-status title="カンバンの列に無い記号">${mark}</span>` : null}
          ${wikiText(stripTags(task.body))}
        </div>
        ${
          due || task.epic || task.tags.length
            ? html`<div class="kcard-meta">
                ${due ? html`<span class=${`kcard-due${tone}`} title=${due.title}>${due.rel || due.date}</span>` : null}
                <${EpicChip} epic=${task.epic} onPick=${actions.filterEpic} />
                <${TagChips}
                  tags=${task.tags}
                  onPick=${actions.filterTag}
                  onRemove=${(t) => actions.editTags(task, [], [t])}
                />
              </div>`
            : null
        }
      </div>
    </div>`;
  }
}

class OrphanRow extends Pure {
  render({ orphan, selected, actions }) {
    return html`<div
      class=${`orphan-row${selected ? ' selected' : ''}`}
      data-orphan-id=${orphan.id}
      onClick=${() => actions.selectOrphan(orphan.id)}
    >
      <span class="badge unresolved">未紐付け</span>
      <span class="body" title=${orphan.task}>${wikiText(orphan.task)}</span>
    </div>`;
  }
}

/**
 * エピック別の表示の 1 グループ。見出しにエピック名・進み具合（完了 / 全体。過去のノートの完了も含む）・一番近い期限を出す。
 * 進み具合は /api/epics から後で届くので、届く前も同じ幅の枠を取る（「–」）
 */
const EpicGroup = ({ name, summary, tasks, state, pickedSet, tagLine, actions, added }) => {
  const pct = summary?.total ? Math.round((summary.done / summary.total) * 100) : 0;
  return html`<section data-group="epic" data-epic-group=${name ?? ''}>
    <div class="group-title epic-title">
      ${
        name
          ? html`<button
              type="button"
              class="epic-title-name"
              data-epic-open=${name}
              title=${`${name}\nクリックでエピックの詳細を開く`}
              onClick=${() => actions.selectEpic(name)}
            >
              <span class="epic-mark" aria-hidden="true">◆</span>${name}
            </button>`
          : html`<span class="epic-title-name" title="エピックの無いタスク">エピックなし</span>`
      }
      ${
        name
          ? html`<span
              class="epic-progress"
              data-epic-progress
              title=${summary ? `完了 ${summary.done} 件 / 全体 ${summary.total} 件（過去のノートで完了にしたものを含む。取り消しは除く）` : ''}
            >
              <span class="epic-bar" aria-hidden="true"
                ><span class="epic-bar-fill" style=${`width: ${pct}%`}></span
              ></span>
              <span class="epic-count">${summary ? `${summary.done}/${summary.total}` : '–'}</span>
              <span class="epic-next" title=${summary?.nextDue ? `未完了の一番近い期限 ${summary.nextDue}` : ''}
                >${summary?.nextDue ? `次 ${summary.nextDue.slice(5).replace('-', '/')}` : ''}</span
              >
            </span>`
          : null
      }
      <span>${tasks.length}</span>
    </div>
    ${tasks.map(
      (t) =>
        html`<${TaskRow}
          key=${t.id}
          task=${t}
          today=${state.today}
          selected=${pickedSet.has(t.id)}
          actions=${actions}
          tagOpen=${tagOpenFor(t, tagLine)}
          added=${addedDateOf(added, t.id, state.today)}
          addedTruncated=${!!added?.[t.id]?.truncated}
        />`,
    )}
  </section>`;
};

const Group = ({ title, cls, tasks, state, pickedSet, tagLine, actions, added }) =>
  html`<section data-group=${cls}>
    <div class=${`group-title ${cls}`}><span>${title}</span><span>${tasks.length}</span></div>
    ${
      tasks.length === 0
        ? html`<div class="empty">なし</div>`
        : tasks.map(
            (t) =>
              html`<${TaskRow}
                key=${t.id}
                task=${t}
                today=${state.today}
                selected=${pickedSet.has(t.id)}
                actions=${actions}
                tagOpen=${tagOpenFor(t, tagLine)}
                added=${addedDateOf(added, t.id, state.today)}
                addedTruncated=${!!added?.[t.id]?.truncated}
              />`,
          )
    }
  </section>`;

const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];
/** カレンダーのタスクの色。行の期限の色（DueCell）と同じ区切り */
const dueTone = (t, today) => {
  if (t.checked || t.status === '-') return 'closed';
  if (t.group === 'overdue') return 'overdue';
  if (t.group === 'week') return isNearDue(t.due, today) ? 'near' : 'soon';
  return '';
};

/**
 * 期限のカレンダー（月のマス目）。日を押すと下にその日のタスクを出し、マスの中のタスクを押すと詳細も開く。
 * マスの高さと週の数は固定（月の移動やポーリングで下を動かさない）。一覧が狭いときは CSS でタスク名を件数に替える
 */
class CalendarGrid extends Pure {
  render({ calendar, month, today, day, pickedSet, actions, onMonth, onDay }) {
    const move = (n, label, count) => {
      const where = n < 0 ? '前' : '後';
      return html`<button
        type="button"
        class="cal-move"
        data-cal-move=${n}
        aria-label=${`${label}${count ? `（この表示より${where}に未完了 ${count} 件）` : ''}`}
        title=${`${label}${count ? `\nこの表示より${where}の期限の未完了が ${count} 件` : ''}`}
        onClick=${() => onMonth(shiftMonth(month, n))}
      >
        ${n < 0 ? '‹' : ''}<span class="cal-out">${count || ''}</span>${n > 0 ? '›' : ''}
      </button>`;
    };
    return html`<section class="calendar" data-calendar=${month}>
      <div class="cal-nav">
        ${move(-1, '前の月', calendar.before)}
        <strong class="cal-month" data-cal-month aria-live="polite">${+month.slice(0, 4)}年${+month.slice(5)}月</strong>
        ${move(1, '次の月', calendar.after)}
        <button type="button" data-cal-today onClick=${() => onMonth(monthOf(today))}>今日</button>
      </div>
      <div class="cal-grid cal-week" aria-hidden="true">
        ${WEEKDAYS.map((w, i) => html`<span key=${w} class=${i === 0 ? 'sun' : i === 6 ? 'sat' : ''}>${w}</span>`)}
      </div>
      <div class="cal-grid">
        ${calendar.days.map((d) => {
          const cls = [
            'cal-day',
            d.inMonth ? '' : 'out',
            d.isToday ? 'today' : '',
            d.date === day ? 'active' : '',
            d.holiday || d.weekday === 0 ? 'sun' : d.weekday === 6 ? 'sat' : '',
          ];
          const first = d.shown[0];
          return html`<div
            key=${d.date}
            class=${cls.filter(Boolean).join(' ')}
            data-cal-day=${d.date}
            title=${d.holiday ?? ''}
            onClick=${() => onDay(d.date)}
          >
            <button
              type="button"
              class="cal-date"
              aria-pressed=${d.date === day}
              aria-current=${d.isToday ? 'date' : null}
              aria-label=${`${d.date}（${WEEKDAYS[d.weekday]}${d.holiday ? `・${d.holiday}` : ''}）未完了 ${d.open} 件`}
            >
              <span class="cal-num">${+d.date.slice(8)}</span><span class="cal-holiday">${d.holiday ?? ''}</span>
            </button>
            <span class=${`cal-count ${d.open ? dueTone(first, today) : ''}`} aria-hidden="true">${d.open || ''}</span>
            <div class="cal-tasks">
              ${d.shown.map(
                (t) =>
                  html`<button
                    key=${t.id}
                    type="button"
                    class=${`cal-task ${dueTone(t, today)}${pickedSet.has(t.id) ? ' selected' : ''}`}
                    data-cal-task=${t.id}
                    title=${t.body}
                    onClick=${(e) => {
                      e.stopPropagation();
                      onDay(d.date);
                      actions.select(t.id);
                    }}
                  >
                    ${wikiText(stripTags(t.body))}
                  </button>`,
              )}
              ${d.rest ? html`<span class="cal-rest">+${d.rest} 件</span>` : null}
            </div>
          </div>`;
        })}
      </div>
    </section>`;
  }
}

/**
 * 一覧の一番上の件数（左端にまだやっていないタスクの総数、続けて期限を過ぎた数・今日が期限の数・明日が期限の数・7 日以内（今日・明日を含む）の数）。
 * 読み込み前も同じ高さの枠を取り、数は「–」にする（後から届いても下の要素を動かさない）
 */
const SUMMARY_ITEMS = [
  { key: 'overdue', label: '超過', cls: 'overdue', title: '期限を過ぎた未完了のタスク' },
  { key: 'today', label: '今日', cls: 'near', title: '期限が今日の未完了のタスク' },
  {
    key: 'tomorrow',
    label: '明日',
    cls: 'near',
    title:
      '期限が明日の未完了のタスク（翌営業日まで。金曜は月曜まで、土曜は日・月曜を含み、祝日・振替休日・国民の休日もとばす）',
  },
  {
    key: 'week',
    label: '7日以内',
    cls: 'soon',
    title: '期限が今日〜7 日後の未完了のタスク（今日・明日の分を含む。期限別の「今週」と同じ）',
  },
  { key: 'none', label: '期限なし', cls: 'plain', title: '期限の無い未完了のタスク（期限別の「期限なし」と同じ）' },
];
/**
 * 完了の実績。今日と直近 7 日の完了の件数と、直近 14 日の日ごとの件数の小さな棒グラフ（右端が今日）。
 * 棒は一番多い日を 100% にした高さで、0 件の日も細い線を出して日の並びが分かるようにする
 */
const DoneStatsView = ({ done, open, onToggle }) => {
  const max = done ? Math.max(1, ...done.days.map((d) => d.count)) : 1;
  return html`<span class="done-stats" data-done-stats>
    <span class="due-summary-item done" title="今日完了にしたタスク" data-done="today">
      <span class="due-summary-label">今日完了</span>
      <span class="due-summary-count">${done ? done.today : '–'}</span>
    </span>
    <span class="due-summary-item done" title="今日を含む直近 7 日に完了にしたタスク" data-done="week">
      <span class="due-summary-label">7日間</span>
      <span class="due-summary-count">${done ? done.week : '–'}</span>
    </span>
    <button
      type="button"
      class=${`done-bars${open ? ' open' : ''}`}
      data-done-bars
      aria-expanded=${open}
      aria-label="直近 14 日の完了の件数。押すと長期の推移を開く"
      title=${open ? 'クリックで長期の推移を閉じる' : 'クリックで長期の推移を開く'}
      onClick=${onToggle}
    >
      ${(done?.days ?? []).map(
        (d, i, all) =>
          html`<span
            key=${d.date}
            class=${`done-bar${d.count ? '' : ' zero'}${i === all.length - 1 ? ' today' : ''}`}
            style=${`height: ${d.count ? Math.max(15, Math.round((d.count / max) * 100)) : 8}%`}
            title=${`${d.date.slice(5).replace('-', '/')} ${d.count} 件完了`}
          ></span>`,
      )}
    </button>
  </span>`;
};

const HISTORY_RANGES = [
  { days: 91, label: '3か月' },
  { days: 182, label: '6か月' },
  { days: 364, label: '1年' },
];
const md = (d) => `${+d.slice(5, 7)}/${+d.slice(8, 10)}`;
const signed = (n) => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '±0');

/**
 * 完了の長期の推移。一覧の上の棒グラフを押すと件数の行の下に開く。
 * 上の段は週（月曜始まり）ごとの完了（緑）と追加（ピンク）の対の棒、下の段は各週の終わりの未完了の件数の折れ線（シアン）。横軸の週はそろえる。
 * 開いている間は、件数（state.done）が変わるたびに取り直す（内容が同じなら前の参照を残し、描き直さない）。
 * まとめ・凡例・グラフ・横軸の枠は、読み込み中も同じ高さを取る
 */
/** 長期の推移の上の段の系列（凡例のボタン）。hidden は系列ごとに隠しているか */
const SERIES = [
  { key: 'done', label: '完了' },
  { key: 'added', label: '追加' },
];
const NO_HIDDEN = { done: false, added: false };

const DoneHistory = ({ done, onClose }) => {
  const [range, setRange] = useState(HISTORY_RANGES[0].days);
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    let alive = true;
    setError(null);
    api.done(range).then(
      (d) => {
        if (!alive) return;
        setData((prev) => (prev && sameJson(prev, d) ? prev : d));
        setError(null);
      },
      (e) => alive && setError(e.message),
    );
    return () => {
      alive = false;
    };
  }, [range, done]);
  const pickRange = useCallback((e) => setRange(+e.currentTarget.dataset.days), []);
  // 凡例を押すと、完了・追加の棒をそれぞれ隠す・出す。縦軸の最大は出ている方だけで決める
  const [hidden, setHidden] = useState(NO_HIDDEN);
  const toggleSeries = useCallback((e) => {
    const key = e.currentTarget.dataset.series;
    setHidden((h) => ({ ...h, [key]: !h[key] }));
  }, []);
  const days = data?.days.length === range ? data.days : null;
  const weeks = useMemo(() => (days ? weeklyTotals(days) : []), [days]);
  const sum = useMemo(() => (days ? doneSummary(days) : null), [days]);
  const avg = useMemo(() => weeklyAverages(weeks), [weeks]);
  const trend = useMemo(() => openTrend(weeks), [weeks]);
  const points = useMemo(() => linePoints(weeks, trend), [weeks, trend]);
  const segments = useMemo(() => lineSegments(points), [points]);
  const scaleBy = hidden.done && hidden.added ? NO_HIDDEN : hidden;
  const max = Math.max(1, ...weeks.map((w) => Math.max(scaleBy.done ? 0 : w.count, scaleBy.added ? 0 : w.added)));
  const lastPoint = points.findLast((p) => p);
  const trendText = trend ? ` · 未完了 ${trend.first} → ${trend.last} 件（${signed(trend.last - trend.first)}）` : '';
  // 狭い一覧では 1 行に収まらず省略されるので、全文をツールチップにも出す
  const summaryText = sum
    ? `完了 ${sum.total} 件 · 追加 ${sum.added} 件 · 週平均 完了 ${avg.done.toFixed(1)} / 追加 ${avg.added.toFixed(1)} 件${trendText}`
    : '';
  return html`<div class="done-history" data-done-history>
    <div class="dh-head">
      <span class="dh-ranges" role="group" aria-label="期間">
        ${HISTORY_RANGES.map(
          (r) =>
            html`<button
              type="button"
              key=${r.days}
              data-days=${r.days}
              class=${range === r.days ? 'active' : ''}
              aria-pressed=${range === r.days}
              onClick=${pickRange}
            >
              ${r.label}
            </button>`,
        )}
      </span>
      <button type="button" class="dh-close" aria-label="長期の推移を閉じる" title="閉じる" onClick=${onClose}>
        ×
      </button>
    </div>
    <div class="dh-summary" data-dh-summary title=${summaryText}>
      ${
        sum
          ? html`完了 <strong>${sum.total}</strong> 件 · 追加 <strong>${sum.added}</strong> 件 · 週平均
              完了${' '}<strong>${avg.done.toFixed(1)}</strong>${' '}/ 追加
              <strong>${avg.added.toFixed(1)}</strong> 件${
                trend
                  ? html` · 未完了 <strong>${trend.first}</strong> →
                      <strong>${trend.last}</strong> 件（${signed(trend.last - trend.first)}）`
                  : null
              }`
          : ''
      }
    </div>
    <div class="dh-legend">
      ${SERIES.map(
        (it) =>
          html`<button
            type="button"
            key=${it.key}
            class=${`dh-key ${it.key}${hidden[it.key] ? ' off' : ''}`}
            data-series=${it.key}
            aria-pressed=${!hidden[it.key]}
            title=${`クリックで${it.label}の棒を${hidden[it.key] ? '出す' : '隠す'}`}
            onClick=${toggleSeries}
          >
            ${it.label}
          </button>`,
      )}
      <span class="dh-key open" aria-hidden="true">未完了（週の終わり）</span>
    </div>
    <div class=${`dh-chart${hidden.done ? ' hide-done' : ''}${hidden.added ? ' hide-added' : ''}`} data-dh-chart>
      ${
        error
          ? html`<div class="meta dh-msg">読み込めません: ${error}</div>`
          : !days
            ? html`<div class="meta dh-msg">読み込み中…</div>`
            : html`<span class="dh-ymax" aria-hidden="true">${max}</span>
                ${
                  avg.done > 0
                    ? html`<span
                        class="dh-avg"
                        style=${`bottom: ${(avg.done / max) * 100}%`}
                        title=${`完了の週平均 ${avg.done.toFixed(1)} 件（7 日そろった週）`}
                      ></span>`
                    : null
                }
                <div class="dh-bars">
                  ${weeks.map(
                    (w, i) =>
                      html`<span
                        key=${w.start}
                        class=${`dh-bar${w.days < 7 ? ' partial' : ''}${i === weeks.length - 1 ? ' current' : ''}`}
                        title=${`${md(w.start)}〜${md(w.end)}${w.days < 7 ? `（${w.days} 日分）` : ''} 完了 ${w.count} 件 · 追加 ${w.added} 件`}
                        ><span
                          class="dh-fill done"
                          style=${`height: ${w.count ? Math.max(3, (w.count / max) * 100) : 0}%`}
                        ></span
                        ><span
                          class="dh-fill added"
                          style=${`height: ${w.added ? Math.max(3, (w.added / max) * 100) : 0}%`}
                        ></span
                      ></span>`,
                  )}
                </div>`
      }
    </div>
    <div class="dh-sub">未完了の件数（週の終わり）</div>
    <div class="dh-line" data-dh-line>
      ${
        trend
          ? html`<span class="dh-ymax" aria-hidden="true">${trend.hi}</span>
              <span class="dh-ymin" aria-hidden="true">${trend.lo}</span>
              <svg class="dh-line-svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                ${segments.map((pts) => html`<polyline key=${pts} points=${pts} vector-effect="non-scaling-stroke" />`)}
              </svg>
              ${points.map((p) =>
                p
                  ? html`<span
                      key=${p.w.start}
                      class="dh-dot"
                      style=${`left: ${p.x}%; bottom: ${p.y}%`}
                      title=${`${md(p.w.start)}〜${md(p.w.end)} の終わり ${p.w.open} 件`}
                    ></span>`
                  : null,
              )}
              ${
                lastPoint
                  ? html`<span class="dh-last" data-dh-last style=${`left: ${lastPoint.x}%; bottom: ${lastPoint.y}%`}
                      >${lastPoint.w.open}</span
                    >`
                  : null
              }`
          : null
      }
    </div>
    <div class="dh-x" aria-hidden="true">
      ${weeks.map((w, i) => {
        // 月が変わった最初の週にだけ月を出す
        const m = +w.start.slice(5, 7);
        const show = i === 0 ? false : m !== +weeks[i - 1].start.slice(5, 7);
        return html`<span key=${w.start}>${show ? `${m}月` : ''}</span>`;
      })}
    </div>
  </div>`;
};

/**
 * 期限の区分の件数はボタンで、押すたびにその区分を絞り込みに足す・外す（複数選べる。選んだ区分のどれかに入るタスクを出す）。
 * filter は選んでいる区分の配列（空なら絞り込まない）
 */
const DueSummaryBar = ({ tasks, today, done, filter, onToggleFilter, added, addedToday, onToggleAddedToday }) => {
  const s = useMemo(() => (tasks && today ? dueSummary(tasks, today) : null), [tasks, today]);
  const open = useMemo(() => (tasks ? openCount(tasks) : null), [tasks]);
  const todayAdded = useMemo(() => addedTodayCount(tasks, added, today), [tasks, added, today]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const toggleHistory = useCallback(() => setHistoryOpen((o) => !o), []);
  const closeHistory = useCallback(() => setHistoryOpen(false), []);
  return html`<div class="due-summary" data-due-summary>
      <span
        class="due-summary-item open-total"
        data-open-total
        title="まだやっていないタスク（完了・取り消しを除く）の総数。期限や検索・絞り込みに関係なく、表示中のノートの全タスクを数える"
      >
        <span class="due-summary-label">未完了</span>
        <span class="due-summary-count">${open ?? '–'}</span>
      </span>
      <span class="due-summary-sep" aria-hidden="true"></span>
      ${SUMMARY_ITEMS.map(
        (it) =>
          html`<button
            type="button"
            key=${it.key}
            class=${`due-summary-item${s && s[it.key] > 0 ? ` ${it.cls}` : ''}${filter.includes(it.key) ? ' active' : ''}`}
            data-summary=${it.key}
            aria-pressed=${filter.includes(it.key)}
            title=${`${it.title}\nクリックで${filter.includes(it.key) ? '絞り込みから外す' : '絞り込みに加える（複数選べる）'}`}
            onClick=${() => onToggleFilter(it.key)}
          >
            <span class="due-summary-label">${it.label}</span>
            <span class="due-summary-count">${s ? s[it.key] : '–'}</span>
          </button>`,
      )}
      <button
        type="button"
        class=${`due-summary-item added-today${todayAdded ? ' has' : ''}${addedToday ? ' active' : ''}`}
        data-summary-added-today
        aria-pressed=${addedToday}
        title=${`今日追加したタスク（完了したものも含む）。行の左端のシアンの線も同じもの\nクリックで${addedToday ? '絞り込みを外す' : '今日追加したものだけに絞り込む（追加日の選択欄の「今日」と同じ）'}`}
        onClick=${onToggleAddedToday}
      >
        <span class="due-summary-label">今日追加</span>
        <span class="added-today-plus" aria-hidden="true">+</span>
        <span class="due-summary-count">${todayAdded ?? '–'}</span>
      </button>
      <${DoneStatsView} done=${done} open=${historyOpen} onToggle=${toggleHistory} />
    </div>
    ${historyOpen ? html`<${DoneHistory} done=${done} onClose=${closeHistory} />` : null}`;
};

/** タスクの追加フォーム。epic を渡すと、そのエピックの付いたタスクを足す（エピックの詳細で使う） */
const AddForm = ({ actions, disabled, epic = null, label = '新しい Todo' }) => {
  const [text, setText] = useState('');
  const [due, setDue] = useState('');
  const submit = async (e) => {
    e.preventDefault();
    if (!text.trim()) return;
    if (await actions.add(text, due || null, epic)) {
      setText('');
      setDue('');
    }
  };
  return html`<form class=${`add-form${epic ? ' epic-add-form' : ''}`} data-add-form onSubmit=${submit}>
    <input
      type="text"
      placeholder=${label}
      aria-label=${label}
      value=${text}
      onInput=${(e) => setText(e.currentTarget.value)}
    />
    <input type="date" aria-label=${`${label}の期限`} value=${due} onInput=${(e) => setDue(e.currentTarget.value)} />
    <button class="primary" type="submit" disabled=${disabled || !text.trim()}>追加</button>
  </form>`;
};

const LinkNote = ({ link }) => {
  const [content, setContent] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    if (!link.path) return;
    let alive = true;
    api.note(link.path).then(
      (c) => {
        if (!alive) return;
        setContent(c);
        setError(null);
      },
      (e) => alive && setError(e.message),
    );
    return () => {
      alive = false;
    };
  }, [link.path, link.mtime]);
  const rendered = useMemo(() => (content === null ? '' : renderMarkdown(content)), [content]);
  // 本文が届く前も同じ枠を出す（高さは CSS で固定）
  if (!link.path) {
    return html`<div class="link-note unresolved" data-link="unresolved">
      <div class="link-head"><span>[[${link.target}]]</span><span>未解決</span></div>
    </div>`;
  }
  return html`<div class="link-note" data-link="resolved">
    <div class="link-head">
      <span>${link.path}</span>
      <a
        href=${`obsidian://open?vault=${encodeURIComponent(window.__vaultName ?? '')}&file=${encodeURIComponent(
          link.path.replace(/\.md$/, ''),
        )}`}
        >Obsidian で開く</a
      >
    </div>
    ${
      error
        ? html`<div class="markdown" data-note-error>${error}</div>`
        : content === null
          ? html`<div class="markdown meta" data-note-loading>読み込み中…</div>`
          : html`<div class="markdown" data-note-body dangerouslySetInnerHTML=${{ __html: rendered }}></div>`
    }
  </div>`;
};

/** 参照リンクのサービスのアイコン（SVG）。中身は固定なので、描画のたびに作り直さないよう kind ごとに 1 回だけ作る */
const LINK_ICON_NODES = Object.fromEntries(
  Object.entries(LINK_ICONS).map(([kind, icon]) => [
    kind,
    html`<svg viewBox=${icon.viewBox} width="16" height="16" fill=${icon.color} aria-hidden="true" focusable="false">
      ${icon.paths.map((p, i) => html`<path key=${i} d=${p.d} fill-rule=${p.fillRule} />`)}
    </svg>`,
  ]),
);

/**
 * 参照リンク。サブ項目（carry-todos で繰り越されてきたものを含む）・Todo の行・コンテキスト・作業ログに書かれた URL を
 * 1 か所にまとめ、サービスのアイコン（link-icons.js）を付けて出す。同じ URL は 1 行にし、どこに書かれていたかを右に添える。
 * 見出しのすぐ下にリンクを足すフォームを置く（足した先はコンテキスト。ctxDirty はコンテキストの本文に未保存の変更があるか）
 */
const RefLinks = ({ task, context, ctxDirty, onSave }) => {
  const links = useMemo(
    () =>
      collectLinks(
        [
          { source: 'サブ項目', texts: task.children },
          { source: 'Todo', texts: [task.body] },
          { source: 'コンテキスト', texts: [context?.body ?? ''] },
          { source: '作業ログ', texts: (context?.log ?? []).map((l) => l.text) },
        ],
        'コンテキスト',
      ),
    [task.children, task.body, context?.body, context?.log],
  );
  return html`<h2>参照リンク</h2>
    <${ContextLinkForm} context=${context} dirty=${ctxDirty} onSave=${onSave} />
    <${RefLinkList} links=${links} editSource="コンテキスト" context=${context} dirty=${ctxDirty} onSave=${onSave} />`;
};

/**
 * 参照リンクの一覧（collectLinks の結果）。タスクとエピックの詳細で共通。
 * editSource（タスクは「コンテキスト」、エピックは「背景・目的」）に書かれたリンクだけ、表示名をその場で直せる。
 * 直すのはコンテキストの本文（renameLink で書き換えて onSave で保存）。サブ項目・Todo・作業ログ・ほかのタスクのものは直さない。
 * 本文に未保存の変更があるときは、リンクの追加と同じく直せない。編集中も行の高さは変えない
 */
const RefLinkList = ({ links, editSource = null, context = null, dirty = false, onSave = null }) => {
  const [editing, setEditing] = useState(null);
  const [name, setName] = useState('');
  const [sending, setSending] = useState(false);
  // 編集中のリンクが一覧から消えたら（本文を直した・別のタスクを開いた）閉じる
  useEffect(() => {
    if (editing && !links.some((l) => l.url === editing)) setEditing(null);
  }, [links, editing]);
  // 直せるのは本文のコードの外に書かれたリンクだけ（コードの中・画像・参照定義は renameLink が変えない）
  const renamable = useMemo(() => renamableUrls(context?.body), [context?.body]);
  // 入力欄の初期値は本文側の表示名（無ければ空）。表示中の名前がほかの出どころのものでも、無変更で保存して本文が変わらないように
  const start = (l) => {
    setEditing(l.url);
    setName(extractLinks(context?.body ?? '').find((x) => x.url === l.url && x.name)?.name ?? '');
  };
  const cancel = () => setEditing(null);
  const submit = async (e) => {
    e.preventDefault();
    if (!editing || dirty || sending || !context) return;
    const body = renameLink(context.body, editing, name);
    if (body === null) return;
    if (body === context.body) return cancel();
    setSending(true);
    const ok = await onSave(body, '表示名を変更しました');
    setSending(false);
    if (ok) cancel();
  };
  if (!links.length) return html`<div class="meta" data-ref-links-none>なし</div>`;
  return html`<ul class="ref-links" data-ref-links>
    ${links.map((l) => {
      const k = linkKind(l.url);
      const editable = !!editSource && !!onSave && !!context && l.sources.includes(editSource) && renamable.has(l.url);
      const icon = html`<span class="ref-icon" role="img" title=${k.label} aria-label=${k.label}
        >${LINK_ICON_NODES[k.kind]}</span
      >`;
      if (editing === l.url) {
        return html`<li key=${l.url} data-ref-editing>
          <form class="ref-rename" onSubmit=${submit}>
            ${icon}
            <input
              type="text"
              aria-label="リンクの表示名"
              placeholder=${l.name ? `表示名（空なら URL のまま。表示中: ${l.name}）` : '表示名（空にすると URL のまま）'}
              value=${name}
              ref=${(el) => {
                if (!el || el.dataset.focused) return;
                el.dataset.focused = '1';
                el.focus();
                el.select();
              }}
              onInput=${(e) => setName(e.currentTarget.value)}
              onKeyDown=${(e) => {
                if (e.key !== 'Escape') return;
                e.preventDefault();
                cancel();
              }}
            />
            <button
              type="submit"
              class="primary"
              disabled=${sending || dirty}
              title=${dirty ? '未保存の変更があります。保存してから直してください' : 'コンテキストの本文の表示名を書き換えて保存'}
            >
              保存
            </button>
            <button type="button" onClick=${cancel}>取消</button>
          </form>
        </li>`;
      }
      return html`<li key=${l.url}>
        <a href=${l.url} target="_blank" rel="noopener noreferrer" title=${l.url}>
          ${icon}
          <span class="ref-name">${l.name || linkTitle(l.url)}</span>
        </a>
        <span class="ref-src" title=${l.sources.join('・')}>${l.sources.join('・')}</span>
        ${
          editable
            ? html`<button
                type="button"
                class="ref-edit"
                data-ref-edit
                aria-label="表示名を編集"
                disabled=${dirty || !!editing}
                title=${dirty ? '未保存の変更があります。保存してから直してください' : `表示名を編集（${editSource}に書かれたリンク）`}
                onClick=${() => start(l)}
              >
                ✎
              </button>`
            : editSource
              ? html`<span class="ref-edit-none" aria-hidden="true"></span>`
              : null
        }
      </li>`;
    })}
  </ul>`;
};

/**
 * 紐づけた Claude Code のセッション（`claude --resume <ID>` で戻るため）。タスクとエピックの詳細で共通。
 * 追加フォーム（ID は UUID のほか、トランスクリプトのパスや `claude --resume <ID>` を貼ってもよい）と一覧。
 * 行は「なし」も含めて 26px の固定の高さにし、0 件と 1 件で下の要素が動かないようにする（2 件目からは 1 行ずつ伸びる）
 */
const SessionSection = ({ sessions, broken, onAdd, onRemove, onCopy }) => {
  const [text, setText] = useState('');
  const [note, setNote] = useState('');
  const [sending, setSending] = useState(false);
  const id = sessionIdFrom(text);
  const exists = !!id && sessions.some((s) => s.id === id);
  const reason = broken
    ? 'sessions が読めないため追加できません（コンテキストのファイルを直してください）'
    : !text.trim()
      ? 'セッション ID を入力してください'
      : !id
        ? 'セッション ID（UUID）が見つかりません'
        : exists
          ? 'このセッションは紐づけ済みです'
          : '';
  const submit = async (e) => {
    e.preventDefault();
    if (reason || sending) return;
    setSending(true);
    const ok = await onAdd(id, note);
    setSending(false);
    if (ok) {
      setText('');
      setNote('');
    }
  };
  return html`<h2>セッション</h2>
    <form class="session-form" data-session-form onSubmit=${submit}>
      <input
        type="text"
        aria-label="セッション ID"
        placeholder="セッション ID（UUID・トランスクリプトのパス・claude --resume …）"
        value=${text}
        onInput=${(e) => setText(e.currentTarget.value)}
      />
      <input
        type="text"
        aria-label="セッションのメモ"
        placeholder="メモ（任意）"
        maxlength="200"
        value=${note}
        onInput=${(e) => setNote(e.currentTarget.value)}
      />
      <button
        type="submit"
        disabled=${!!reason || sending}
        title=${reason || 'このセッションを紐づける（cwd はトランスクリプトから補う）'}
      >
        追加
      </button>
    </form>
    ${
      sessions.length
        ? html`<ul class="sessions" data-sessions>
            ${sessions.map(
              (s) =>
                html`<li key=${s.id} data-session=${s.id}>
                  <code class="session-id" title=${s.id}>${shortSessionId(s.id)}</code>
                  <span class="session-cwd" title=${s.cwd || '起動したディレクトリは不明'}
                    >${s.cwd ? tildePath(s.cwd) : '（cwd 不明）'}</span
                  >
                  <span class="session-note" title=${s.note}>${s.note}</span>
                  <span class="session-date">${s.date}</span>
                  <button
                    type="button"
                    class="session-copy"
                    data-session-copy
                    title="セッション ID をクリップボードにコピー"
                    onClick=${() => onCopy(s)}
                  >
                    コピー
                  </button>
                  <button
                    type="button"
                    class="session-remove"
                    data-session-remove
                    aria-label="セッションの紐づけを外す"
                    title="紐づけを外す"
                    disabled=${broken}
                    onClick=${() => onRemove(s)}
                  >
                    ×
                  </button>
                </li>`,
            )}
          </ul>`
        : html`<div class="meta session-none" data-sessions-none>
            ${broken ? 'sessions が読めません（コンテキストのファイルを直してください）' : 'なし'}
          </div>`
    }`;
};

/**
 * コンテキストの本文の末尾へ URL のリンクを 1 行（`- [表示名](URL)`、表示名が空なら `- URL`）足して、その場で保存する。
 * 本文に未保存の変更があるときは、その変更まで一緒に保存しないよう押せなくする
 */
const ContextLinkForm = ({ context, dirty, onSave }) => {
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const [sending, setSending] = useState(false);
  const valid = normalizeUrl(url) !== null;
  const submit = async (e) => {
    e.preventDefault();
    if (!valid || dirty || sending) return;
    const body = appendLink(context?.body ?? '', url, name);
    if (body === null) return;
    setSending(true);
    const ok = await onSave(body, 'リンクを追加しました');
    setSending(false);
    if (ok) {
      setUrl('');
      setName('');
    }
  };
  return html`<form class="ctx-link-form" data-ctx-link-form onSubmit=${submit}>
    <input
      type="url"
      aria-label="追加するリンクの URL"
      placeholder="https://…（議事録・Slack など）"
      value=${url}
      onInput=${(e) => setUrl(e.currentTarget.value)}
    />
    <input
      type="text"
      aria-label="追加するリンクの表示名"
      placeholder="表示名（任意）"
      value=${name}
      onInput=${(e) => setName(e.currentTarget.value)}
    />
    <button
      type="submit"
      disabled=${sending || dirty || !valid}
      title=${dirty ? '未保存の変更があります。保存してから追加してください' : 'コンテキストの末尾に追加して保存'}
    >
      リンクを追加
    </button>
  </form>`;
};

const KEEP_DRAFT_HINT = '入力中の本文は残しています（必要ならコピーしてください）。もう一度保存すると上書きします';

/** コンテキストの保存の 409 に、入力中の本文を残したことと次の操作を書き足す */
const withDraftHint = (e) => {
  if (e.status === 409) e.message = `${e.message} ${KEEP_DRAFT_HINT}`;
  return e;
};

/**
 * onSave(body, okText, origin, hooks) で保存する（タスクとエピックで保存先が違う）。
 * origin は編集の元にした版 { id, updated, body }。hooks.onSaved / onConflict には保存後・409 で読み直した後の今の版が届く。
 * onDirtyChange: 本文に未保存の変更があるかを親へ知らせる（参照リンクの追加フォームを押せなくするため）
 */
/** コンテキストの版（保存の元にするもの）。無ければ「コンテキスト無し」の版 */
const versionOf = (c) => (c ? { id: c.id, updated: c.updated, body: c.body } : { id: null, updated: null, body: '' });

const ContextEditor = ({
  context,
  onSave,
  onDirtyChange,
  ariaLabel = 'コンテキスト',
  placeholder = '背景・経緯・関係者・判断材料など（Markdown）。Vault の外に保存されます',
}) => {
  const serverBody = context?.body ?? '';
  const [draft, setDraft] = useState(serverBody);
  // 本文があるときはプレビューで開き、中のリンクをそのまま押せるようにする
  const [tab, setTab] = useState(serverBody ? 'preview' : 'edit');
  const [saveState, setSaveState] = useState('idle');
  const dirty = draft !== serverBody;
  useEffect(() => onDirtyChange?.(dirty), [dirty]);
  const base = useRef(serverBody);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  // 編集の元にした版（コンテキストの id・updated・本文）。保存時に updated を expectedUpdated として送り、
  // 編集中に外から本文が書き換えられていれば（スキルの追記など）サーバーが 409 で断る
  const origin = useRef({ id: context?.id ?? null, updated: context?.updated ?? null, body: serverBody });
  // 編集中に本文が外から変わった（origin を進めない）
  const stale = useRef(false);
  const updated = context?.updated ?? null;
  // 今の版を元にする（自分の保存が届いた・409 で読み直した）。入力中の本文はそのまま
  const adopt = useCallback((c) => {
    const body = c?.body ?? '';
    origin.current = { id: c?.id ?? null, updated: c?.updated ?? null, body };
    base.current = body;
    stale.current = false;
  }, []);
  // サーバー側の本文が変わったとき、編集していなければ取り込む
  useEffect(() => {
    const now = { id: context?.id ?? null, updated, body: serverBody };
    if (base.current === serverBody) {
      // 本文は同じ（作業ログの追加などで updated だけ進んだ・adopt 済みの版が届いた）
      if (!stale.current) origin.current = now;
      return;
    }
    if (draftRef.current === serverBody || draftRef.current === base.current) {
      // 手元と同じ内容が届いた、または編集していない（取り込む）
      if (draftRef.current !== serverBody) setDraft(serverBody);
      origin.current = now;
      stale.current = false;
    } else {
      stale.current = true;
    }
    base.current = serverBody;
  }, [serverBody, updated]);
  // 失敗しても入力中の本文は消さない（コピーできるように）。409 のときは onConflict で今の版を元にするので、
  // 案内を見た後にもう一度保存すると上書きになる。409 以外の失敗では元の版のまま（外からの追記を案内なしに上書きしない）
  const save = async () => {
    setSaveState('saving');
    const ok = await onSave(draft, null, origin.current, { onSaved: adopt, onConflict: adopt });
    setSaveState(ok ? 'saved' : 'error');
  };
  const label =
    saveState === 'saving'
      ? '保存中…'
      : dirty
        ? '未保存の変更'
        : saveState === 'saved'
          ? '保存しました'
          : saveState === 'error'
            ? '保存に失敗'
            : '';
  const cls = saveState === 'saving' ? 'saving' : dirty ? 'dirty' : saveState;
  const preview = useMemo(() => (tab === 'preview' ? renderMarkdown(draft || '_（空）_') : ''), [tab, draft]);
  return html`<div>
    <div class="ctx-tabs">
      <button type="button" class=${tab === 'edit' ? 'active' : ''} onClick=${() => setTab('edit')}>編集</button>
      <button type="button" class=${tab === 'preview' ? 'active' : ''} onClick=${() => setTab('preview')}>
        プレビュー
      </button>
    </div>
    <div class="ctx-area">
      ${
        tab === 'edit'
          ? html`<textarea
              aria-label=${ariaLabel}
              placeholder=${placeholder}
              value=${draft}
              onInput=${(e) => setDraft(e.currentTarget.value)}
            ></textarea>`
          : html`<div class="markdown" data-preview dangerouslySetInnerHTML=${{ __html: preview }}></div>`
      }
    </div>
    <div class="save-row">
      <button class="primary" type="button" onClick=${save} disabled=${saveState === 'saving' || !dirty}>保存</button>
      <span class=${`save-state ${cls}`} data-save-state>${label}</span>
      <span class="meta">${context ? `更新 ${context.updated.slice(0, 16).replace('T', ' ')}` : '未作成'}</span>
    </div>
  </div>`;
};

// ---- 作業の時系列 ----

/**
 * 選んだタスクの履歴を取る。取り直すのは本文・行の内容・表示中のノートが変わったときだけ（ポーリングの tick では取らない）。
 * 結果が前と同じ JSON なら state は前の参照のまま。取り直している間は前の結果を出したままにする
 */
const useHistory = (key, taskId, raw, childrenSig, noteDate) => {
  const [history, setHistory] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    let alive = true;
    api.history(key, taskId).then(
      (h) => {
        if (!alive) return;
        setHistory((prev) => (prev && sameJson(prev, h) ? prev : h));
        setError(null);
      },
      (e) => alive && setError(e.message),
    );
    return () => {
      alive = false;
    };
  }, [key, taskId, raw, childrenSig, noteDate]);
  return { history, error };
};

const AddedDate = ({ history, error, today }) => {
  let text;
  if (error) text = `追加日 不明（${error}）`;
  else if (!history) text = '追加日 …';
  else if (!history.addedDate) text = '追加日 不明（ノートに見当たりません）';
  else {
    const n = daysBetween(history.addedDate, today);
    text = `追加日 ${history.truncated ? '〜' : ''}${history.addedDate}（${n === 0 ? '今日' : `${n} 日前`}）`;
  }
  return html`<div
    class="added-date"
    data-added-date
    title=${
      history?.truncated ? `${history.scanned} 件のノートで打ち切ったので、これより前から有る可能性があります` : ''
    }
  >
    <strong>${text}</strong>
    ${history?.truncated ? html`<span class="meta">打ち切り</span>` : null}
  </div>`;
};

const LogForm = ({ today, onAdd }) => {
  const [date, setDate] = useState(today);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    if (!text.trim() || !date || sending) return;
    setSending(true);
    const ok = await onAdd(date, text);
    setSending(false);
    if (ok) setText('');
  };
  return html`<form class="log-form" data-log-form onSubmit=${submit}>
    <input type="date" aria-label="作業ログの日付" value=${date} onInput=${(e) => setDate(e.currentTarget.value)} />
    <input
      type="text"
      aria-label="作業ログ"
      placeholder="やったこと（1 行）"
      value=${text}
      onInput=${(e) => setText(e.currentTarget.value)}
    />
    <button type="submit" disabled=${sending || !text.trim() || !date}>記録</button>
  </form>`;
};

const Timeline = ({ history, error, log, onRemove }) => {
  const items = useMemo(() => mergeTimeline(history, log), [history, log]);
  // 履歴が届く前・エラー・0 件も同じ枠（高さ固定のスクロール領域）の中に出す
  let body;
  if (items.length === 0) {
    body = html`<div class="meta tl-empty">
      ${error ? `履歴を取得できません: ${error}` : history ? 'まだありません' : '読み込み中…'}
    </div>`;
  } else {
    body = html`<ol class="tl-list">
      ${items.map((it) =>
        it.kind === 'log'
          ? html`<li key=${`l:${it.entry.id}`} class="tl-item log" data-tl="log">
              <span class="tl-date">${it.date}</span>
              <span class="tl-kind">記録</span>
              <span class="tl-text" dangerouslySetInnerHTML=${{ __html: renderInline(it.entry.text) }}></span>
              ${
                onRemove
                  ? html`<button
                      type="button"
                      class="tl-del"
                      aria-label="作業ログを削除"
                      title="削除"
                      onClick=${() => onRemove(it.entry)}
                    >
                      ×
                    </button>`
                  : null
              }
            </li>`
          : html`<li
              key=${`a:${it.order}`}
              class=${`tl-item auto ${it.event.type}`}
              data-tl="auto"
              data-type=${it.event.type}
            >
              <span class="tl-date">${it.date}</span>
              <span class="tl-kind">${EVENT_TITLE[it.event.type] ?? '自動'}</span>
              ${
                it.event.type === 'children_changed'
                  ? html`<span
                      class="tl-text"
                      dangerouslySetInnerHTML=${{ __html: renderInline(eventText(it.event)) }}
                    ></span>`
                  : html`<span class="tl-text">${eventText(it.event)}</span>`
              }
            </li>`,
      )}
    </ol>`;
  }
  return html`<div class="timeline" data-timeline>
    ${body} ${error && items.length ? html`<div class="meta tl-error">履歴を更新できません: ${error}</div>` : null}
  </div>`;
};

/**
 * 詳細ペインのエピックの欄。候補（datalist）は今使われているエピック名。Enter か「設定」で付ける・変える、「外す」で外す。
 * サーバー側の値が変わったときだけ入力欄へ取り込む（入力中の値を戻さない）
 */
const EpicInput = ({ task, names, actions }) => {
  const [value, setValue] = useState(task.epic ?? '');
  const prev = useRef(task.epic);
  useEffect(() => {
    if (prev.current !== task.epic) setValue(task.epic ?? '');
    prev.current = task.epic;
  }, [task.epic]);
  const v = value.trim();
  const save = () => v && v !== task.epic && actions.setEpic(task, v);
  return html`<div class="due-row epic-row" data-epic-row>
    <input
      type="text"
      aria-label="エピック"
      placeholder="エピック名（候補から選ぶか入力）"
      list="epic-names"
      value=${value}
      onInput=${(e) => setValue(e.currentTarget.value)}
      onKeyDown=${(e) => e.key === 'Enter' && !e.isComposing && save()}
    />
    <datalist id="epic-names">${names.map((n) => html`<option key=${n} value=${n}></option>`)}</datalist>
    <button type="button" disabled=${!v || v === task.epic} onClick=${save}>設定</button>
    <button type="button" disabled=${!task.epic} onClick=${() => actions.setEpic(task, null)}>外す</button>
    <button
      type="button"
      disabled=${!task.epic}
      data-epic-show
      title="このエピックの進み具合とタスクを見る"
      onClick=${() => actions.selectEpic(task.epic)}
    >
      エピックを見る
    </button>
  </div>`;
};

/**
 * 詳細の状態の切り替え（カンバンの 4 列）。取り消し・知らない記号のときはどれも選ばれず、今の状態の名前を右に出す（枠は常に取る）
 */
const StatusSwitch = ({ task, actions }) => {
  const current = task.status === 'X' ? 'x' : task.status;
  const known = COLUMNS.some((c) => c.status === current);
  return html`<div class="status-row" data-status-row>
    <div class="status-switch" role="group" aria-label="状態">
      ${COLUMNS.map(
        (c) =>
          html`<button
            key=${c.id}
            type="button"
            data-status=${c.id}
            aria-pressed=${c.status === current}
            class=${c.status === current ? 'active' : ''}
            onClick=${() => c.status !== current && actions.setStatus(task, c)}
          >
            ${c.label}
          </button>`,
      )}
    </div>
    <span class="meta status-other" data-status-other>${known ? '' : `今は ${statusLabel(task.status)}`}</span>
  </div>`;
};

const TaskDetail = ({ task, historyId, context, note, today, actions, epicNames }) => {
  // コンテキストの本文に未保存の変更があるか（ContextEditor から受け取り、参照リンクの追加フォームに渡す）
  const [ctxDirty, setCtxDirty] = useState(false);
  const [editing, setEditing] = useState(false);
  const [body, setBody] = useState(task.body);
  const [due, setDue] = useState(task.due ?? '');
  // サーバー側の値が変わったときだけ入力欄へ取り込む（マウント直後の effect で入力中の値を戻さない）
  const prev = useRef({ body: task.body, due: task.due });
  useEffect(() => {
    if (prev.current.body !== task.body && !editing) setBody(task.body);
    if (prev.current.due !== task.due) setDue(task.due ?? '');
    prev.current = { body: task.body, due: task.due };
  }, [task.body, task.due]);
  const saveBody = async () => {
    if (await actions.editBody(task, body)) setEditing(false);
  };
  const { history, error: historyError } = useHistory(
    task.key,
    historyId,
    task.raw,
    task.children.join('\n'),
    note.date,
  );
  const addLog = useCallback((date, text) => actions.addLog(task, context, date, text), [task, context]);
  const removeLog = useCallback((entry) => actions.removeLog(context, entry), [context]);
  const addSession = useCallback((id, sessionNote) => actions.addSession({ task }, id, sessionNote), [task]);
  const removeSession = useCallback((s) => actions.removeSession('task', context, s), [context]);
  const saveContext = useCallback(
    (b, okText, origin, hooks) => actions.saveContext(task, context, b, okText, origin, hooks),
    [task, context],
  );
  const lineMeta = `${note.date} の ${task.line + 1} 行目${task.taskId ? ` / ID ${task.taskId}` : ''}${
    task.blockId ? ` / ^${task.blockId}` : ''
  }${task.duplicateId ? '（同じ ID の行が複数あります）' : ''}`;
  return html`<div data-detail="task">
    <h2>タスク</h2>
    <div class="title-row">
      <input
        type="checkbox"
        checked=${task.checked}
        aria-label="完了（詳細）"
        onClick=${(e) => {
          e.preventDefault();
          actions.toggle(task);
        }}
      />
      ${
        editing
          ? html`<input
                type="text"
                aria-label="本文"
                value=${body}
                onInput=${(e) => setBody(e.currentTarget.value)}
                onKeyDown=${(e) => e.key === 'Enter' && !e.isComposing && saveBody()}
              />
              <button class="primary" type="button" onClick=${saveBody}>保存</button>
              <button
                type="button"
                onClick=${() => {
                  setEditing(false);
                  setBody(task.body);
                }}
              >
                取消
              </button>`
          : html`<span class="title-text" data-title title=${task.body}>${stripTags(task.body)}</span>
              <button type="button" onClick=${() => setEditing(true)}>編集</button>
              <button class="danger" type="button" onClick=${() => actions.remove(task)}>削除</button>`
      }
    </div>
    <${StatusSwitch} task=${task} actions=${actions} />
    <div class="info-row">
      <${AddedDate} history=${history} error=${historyError} today=${today} />
      <div class="meta line-meta" data-line-meta>
        <span class="line-meta-text" title=${lineMeta}>${lineMeta}</span>
        ${
          task.taskId
            ? html`<button
                type="button"
                class="line-meta-copy"
                data-copy-task-id
                title="タスク ID をクリップボードにコピー（Claude Code で「task-board の ${task.taskId} をやりたい」と伝えると読み込める）"
                onClick=${() => actions.copyTaskId(task.taskId)}
              >
                ID をコピー
              </button>`
            : null
        }
      </div>
    </div>
    <div class="tag-due">
      <div class="tag-row" data-tag-row>
        <span class="meta">タグ</span>
        <${TagInput} task=${task} actions=${actions} />
        ${
          task.tags.length
            ? html`<${TagChips}
                tags=${task.tags}
                onPick=${actions.filterTag}
                onRemove=${(t) => actions.editTags(task, [], [t])}
              />`
            : html`<span class="meta tag-none" data-tag-none>なし</span>`
        }
      </div>
      <h2>期限</h2>
      <div class="due-row">
        <input type="date" aria-label="期限" value=${due} onInput=${(e) => setDue(e.currentTarget.value)} />
        <span
          class=${`due-rel-detail${task.checked ? '' : task.group === 'overdue' ? ' overdue' : task.group === 'week' ? (isNearDue(task.due, today) ? ' near' : ' soon') : ''}`}
          data-due-rel
          >${dueLabel(task.due, today, task.checked)?.rel ?? ''}</span
        >
        <button type="button" disabled=${!due || due === task.due} onClick=${() => actions.setDue(task, due)}>
          設定
        </button>
        <button type="button" disabled=${!task.due} onClick=${() => actions.setDue(task, null)}>削除</button>
      </div>
      <h2>エピック</h2>
      <${EpicInput} task=${task} names=${epicNames} actions=${actions} />
    </div>

    ${
      task.children.length
        ? html`<h2>サブ項目</h2>
            <ul class="children">
              ${task.children.map((c, i) => html`<li key=${i} dangerouslySetInnerHTML=${{ __html: renderInline(c.trim().replace(/^- /, '')) }}></li>`)}
            </ul>`
        : html`<div class="sec-none">
            <h2>サブ項目</h2>
            <div class="meta">なし</div>
          </div>`
    }

    <${RefLinks} task=${task} context=${context} ctxDirty=${ctxDirty} onSave=${saveContext} />

    <${SessionSection}
      sessions=${context?.sessions ?? NO_SESSIONS}
      broken=${!!context?.sessionsBroken}
      onAdd=${addSession}
      onRemove=${removeSession}
      onCopy=${actions.copySession}
    />

    <h2>作業の時系列</h2>
    <${LogForm} today=${today} onAdd=${addLog} />
    <${Timeline} history=${history} error=${historyError} log=${context?.log} onRemove=${removeLog} />

    ${
      task.links.length
        ? html`<h2>リンク先ノート</h2>
            ${task.links.map((l) => html`<${LinkNote} key=${l.target} link=${l} />`)}`
        : html`<div class="sec-none">
            <h2>リンク先ノート</h2>
            <div class="meta">なし</div>
          </div>`
    }

    <h2>コンテキスト（ローカル）</h2>
    <${ContextEditor} context=${context} onSave=${saveContext} onDirtyChange=${setCtxDirty} />
  </div>`;
};

/** エピックの並び。未完了の一番近い期限が早い順、同じ（期限なし同士を含む）なら名前順（エピック別の表示と同じ） */
const byEpicOrder = (a, b) => {
  const x = a.nextDue ?? '9999-99-99';
  const y = b.nextDue ?? '9999-99-99';
  return x < y ? -1 : x > y ? 1 : a.name.localeCompare(b.name, 'ja');
};
const epicPct = (e) => (e?.total ? Math.round((e.done / e.total) * 100) : 0);
const shortDate = (d) => d.slice(5).replace('-', '/');

/**
 * 左のエピック一覧の 1 行。名前・細い進み具合の棒・完了 / 全体・未完了の一番近い期限。
 * 行のクリックで詳細を開き、右上の絞り込みボタンでタスク一覧をそのエピックに絞る（もう一度押すと外す）。
 * ボタンは行と別の要素にして、常に同じ位置に置く（絞り込みの有無で名前の幅を変えない）
 */
const EpicSideItem = ({ epic, selected, filtering, onPick, onFilter }) =>
  html`<li class="epic-side-li">
    <button
      type="button"
      class=${`epic-side-item${selected ? ' selected' : ''}${epic.total > 0 && epic.done === epic.total ? ' complete' : ''}`}
      data-epic-item=${epic.name}
      aria-current=${selected ? 'true' : null}
      title=${`${epic.name}\n完了 ${epic.done} 件 / 全体 ${epic.total} 件${epic.nextDue ? `\n未完了の一番近い期限 ${epic.nextDue}` : ''}\nクリックでエピックの詳細を開く`}
      onClick=${() => onPick(epic.name)}
    >
      <span class="epic-side-name"
        ><span class="epic-mark" aria-hidden="true">◆</span><span class="epic-name">${epic.name}</span></span
      >
      <span class="epic-side-meta">
        <span class="epic-bar" aria-hidden="true"
          ><span class="epic-bar-fill" style=${`width: ${epicPct(epic)}%`}></span
        ></span>
        <span class="epic-count">${epic.done}/${epic.total}</span>
        <span class="epic-next">${epic.nextDue ? `次 ${shortDate(epic.nextDue)}` : ''}</span>
      </span>
    </button>
    <button
      type="button"
      class=${`epic-side-filter${filtering ? ' active' : ''}`}
      data-epic-side-filter=${epic.name}
      aria-pressed=${filtering}
      aria-label=${`タスク一覧をエピック「${epic.name}」で絞り込む`}
      title=${filtering ? '絞り込みを外す' : 'タスク一覧をこのエピックで絞り込む'}
      onClick=${() => onFilter(epic.name)}
    >
      <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
        <path
          fill="currentColor"
          d="M1.5 2h13a.5.5 0 0 1 .38.82L10 8.6V13a.5.5 0 0 1-.28.45l-3 1.5A.5.5 0 0 1 6 14.5V8.6L1.12 2.82A.5.5 0 0 1 1.5 2Z"
        />
      </svg>
    </button>
  </li>`;

/**
 * タスク一覧の左のエピック一覧。普段は細い帯（エピックの数と開くボタン）に畳み、開くと一覧の左に固定幅で並べる。
 * 一覧の列が狭いとき（CSS の @container epic-col）は帯を出さず、表示の切り替えの行のボタンから開き、一覧の上に重ねる。
 * すべて完了したエピックは下の「完了」に畳む
 */
const EpicSidebar = ({ epics, error, open, onToggle, selectedName, onPick, filterName, onFilter }) => {
  const sorted = useMemo(() => (epics ? [...epics].sort(byEpicOrder) : null), [epics]);
  const active = sorted?.filter((e) => e.done < e.total) ?? [];
  const complete = sorted?.filter((e) => e.total > 0 && e.done === e.total) ?? [];
  return html`<aside class=${`epic-side${open ? ' open' : ''}`} data-epic-side aria-label="エピック一覧">
    <button
      type="button"
      class="epic-rail"
      data-epic-rail
      aria-expanded=${open}
      aria-controls="epic-side-panel"
      title=${open ? 'エピック一覧を閉じる' : 'エピック一覧を開く'}
      onClick=${onToggle}
    >
      <span class="epic-mark" aria-hidden="true">◆</span>
      <span class="epic-rail-count">${sorted ? active.length : '–'}</span>
      <span class="epic-rail-label">エピック</span>
    </button>
    ${
      open
        ? html`<div class="epic-side-panel panel" id="epic-side-panel" data-epic-panel>
            <div class="epic-side-head">
              <span>エピック</span>
              <span class="meta">${sorted ? `${active.length} 件` : ''}</span>
              <button
                type="button"
                class="epic-side-close"
                aria-label="エピック一覧を閉じる"
                title="閉じる"
                onClick=${onToggle}
              >
                «
              </button>
            </div>
            ${
              sorted === null
                ? html`<div class="meta epic-side-empty">
                    ${error ? 'エピックの進み具合を読み込めません' : '読み込み中…'}
                  </div>`
                : sorted.length === 0
                  ? html`<div class="meta epic-side-empty">
                      エピックはまだありません。詳細ペインの「エピック」で付けられます
                    </div>`
                  : html`<ul class="epic-side-list">
                        ${active.map((e) => html`<${EpicSideItem} key=${e.name} epic=${e} selected=${e.name === selectedName} filtering=${e.name === filterName} onPick=${onPick} onFilter=${onFilter} />`)}
                      </ul>
                      ${
                        complete.length
                          ? html`<details class="epic-side-done">
                              <summary>完了 <span class="meta">${complete.length}</span></summary>
                              <ul class="epic-side-list">
                                ${complete.map((e) => html`<${EpicSideItem} key=${e.name} epic=${e} selected=${e.name === selectedName} filtering=${e.name === filterName} onPick=${onPick} onFilter=${onFilter} />`)}
                              </ul>
                            </details>`
                          : null
                      }`
            }
          </div>`
        : null
    }
  </aside>`;
};

/** 参照リンク・作業ログの出どころに添えるタスク名（長いと一覧の名前を押し出すので切る） */
const taskLabel = (body) => {
  const t = wikiText(stripTags(body ?? '')).trim();
  return t.length > 16 ? `${t.slice(0, 16)}…` : t || '（無題）';
};

/** セッションが無いときの空配列（毎回作ると子に別物として渡るので 1 つだけ） */
const NO_SESSIONS = [];
/** 進み具合が届く前の完了の一覧（毎回 [] を作ると集計の useMemo が描画のたびにやり直しになる） */
const NO_COMPLETED = [];

/** エピックのタスクの作業ログをまとめて出す件数の上限（新しい順） */
const EPIC_TASK_LOG_MAX = 50;

/**
 * エピックの作業ログ（消せる）と、エピックのタスクのコンテキストの作業ログ（読むだけ。タスク名を添える）を新しい順に 1 本にまとめる。
 * タスクの分は EPIC_TASK_LOG_MAX 件まで
 */
const EpicTimeline = ({ log, taskLogs, onRemove }) => {
  const items = useMemo(() => {
    const own = (log ?? []).map((l, i) => ({ kind: 'epic', date: l.date, order: i, entry: l }));
    const tasks = taskLogs
      .map((l, i) => ({ kind: 'task', date: l.entry.date, order: i, entry: l.entry, task: l.task }))
      .sort((a, b) => b.date.localeCompare(a.date) || b.order - a.order)
      .slice(0, EPIC_TASK_LOG_MAX);
    return [...own, ...tasks].sort(
      (a, b) => b.date.localeCompare(a.date) || (a.kind === b.kind ? b.order - a.order : a.kind === 'epic' ? -1 : 1),
    );
  }, [log, taskLogs]);
  return html`<div class="timeline" data-epic-timeline>
    ${
      items.length === 0
        ? html`<div class="meta tl-empty">まだありません</div>`
        : html`<ol class="tl-list">
            ${items.map((it) =>
              it.kind === 'epic'
                ? html`<li key=${`e:${it.entry.id}`} class="tl-item log" data-tl="epic-log">
                    <span class="tl-date">${it.date}</span>
                    <span class="tl-kind">記録</span>
                    <span class="tl-text" dangerouslySetInnerHTML=${{ __html: renderInline(it.entry.text) }}></span>
                    <button
                      type="button"
                      class="tl-del"
                      aria-label="作業ログを削除"
                      title="削除"
                      onClick=${() => onRemove(it.entry)}
                    >
                      ×
                    </button>
                  </li>`
                : html`<li key=${`t:${it.task}:${it.entry.id}`} class="tl-item auto" data-tl="task-log">
                    <span class="tl-date">${it.date}</span>
                    <span class="tl-kind" title=${it.task}>${taskLabel(it.task)}</span>
                    <span class="tl-text" dangerouslySetInnerHTML=${{ __html: renderInline(it.entry.text) }}></span>
                  </li>`,
            )}
          </ol>`
    }
  </div>`;
};

/** タイムラインの日付の短い表記（MM/DD） */
const mmdd = (d) => `${d.slice(5, 7)}/${d.slice(8, 10)}`;

/** タイムラインの行のホバー（本文と期間・期限） */
const ganttRowTitle = (r) => {
  const t = r.task;
  const span = t.done ? `${t.addedDate ?? '?'} 〜 ${t.doneDate}（完了）` : `${t.addedDate ?? '?'} 〜（未完了）`;
  const due = t.due
    ? `\n期限 ${t.due}${r.due?.overdue ? '（期限切れ）' : r.due?.late ? '（期限より後に完了）' : ''}`
    : '';
  const more = t.truncated ? '\n追加日はさらに前の可能性あり（遡りを打ち切り）' : '';
  const hint = t.done
    ? t.taskId
      ? '\nクリックでタスクの詳細を開く（読み取り専用）'
      : '\nID が無いので詳細は開けません'
    : '\nクリックでタスクの詳細を開く';
  return `${t.body}\n${span}${due}${more}${hint}`;
};

/**
 * エピックのタイムライン。エピックの各タスクを 1 行の横帯（追加日〜完了日。未完了は今日まで）で出し、帯の上に変化（灰色）と
 * 作業（作業ログ・セッション。強調色）の印を日ごとにまとめて置く。`/api/epic/timeline` を、エピックの詳細を開いている間、
 * 状態の version が進んだときだけ取り直す（ポーリングでは取らない。内容が同じなら前の参照を残す）。
 * 枠の高さは固定で、届く前・0 件・エラーでも同じ高さを取る（下の背景・目的を動かさない）。行を押すと onPeek でタスクの詳細を重ねて開く
 */
const EpicGantt = ({ name, version, onPeek }) => {
  const [data, setData] = useState(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (version === undefined) return;
    let alive = true;
    api.epicTimeline(name).then(
      (r) => {
        if (!alive) return;
        setData((prev) => (prev && sameJson(prev, r) ? prev : r));
        setError(false);
      },
      // 取れなければ前の値のまま。まだ 1 度も取れていなければ「読み込めません」と出す
      () => alive && setError(true),
    );
    return () => {
      alive = false;
    };
  }, [name, version]);
  // 名前を変えた直後は前の名前の応答を出さない
  const current = data?.name === name ? data : null;
  const view = useMemo(() => buildTimeline(current), [current]);
  const rowsRef = useRef(null);
  rowsRef.current = view?.rows ?? null;
  // 行ごとにハンドラを作らず、1 つのハンドラで押された行を data 属性から引く
  const onClick = useCallback(
    (e) => {
      const el = e.target.closest?.('[data-gantt-row]');
      if (!el) return;
      const t = rowsRef.current?.[Number(el.dataset.ganttRow)]?.task;
      if (!t) return;
      if (!t.done) onPeek({ kind: 'task', id: t.rowId, taskId: t.taskId });
      else if (t.taskId) onPeek({ kind: 'past', taskId: t.taskId, body: t.body, doneDate: t.doneDate });
    },
    [onPeek],
  );
  const count = view ? view.rows.length : null;
  return html`<div class="gantt" data-epic-gantt>
    <div class="gantt-head">
      <span class="gantt-legend meta" aria-hidden="true">
        <span class="gantt-key"><span class="gantt-mark work"></span>作業</span>
        <span class="gantt-key"><span class="gantt-mark"></span>変化</span>
        <span class="gantt-key"><span class="gantt-due"></span>期限</span>
      </span>
      <span class="gantt-axis" aria-hidden="true">
        ${view?.ticks.map((t) => html`<span key=${t.date} class=${`gantt-tick ${t.align}`} style=${`left: ${t.left}%`}>${mmdd(t.date)}</span>`)}
      </span>
    </div>
    <div class="gantt-rows" data-gantt-rows onClick=${onClick}>
      ${
        !view
          ? html`<div class="meta gantt-empty">${error ? 'タイムラインを読み込めません' : '読み込み中…'}</div>`
          : count === 0
            ? html`<div class="meta gantt-empty">なし</div>`
            : view.rows.map((r, i) => {
                const t = r.task;
                const cls = `gantt-row${t.done ? ' done' : ''}`;
                const inner = html`<span class="gantt-label">${taskLabel(t.body)}</span>
                  <span class="gantt-track">
                    <span class="gantt-inner">
                      <span
                        class=${`gantt-bar${t.done ? ' done' : ''}`}
                        style=${`left: ${r.bar.left}%; width: ${r.bar.width}%`}
                      ></span>
                      ${
                        r.due
                          ? html`<span
                              class=${`gantt-due${r.due.overdue ? ' overdue' : r.due.late ? ' late' : ''}${r.due.beyond ? ' beyond' : ''}`}
                              style=${`left: ${r.due.left}%`}
                              title=${`期限 ${r.due.date}${r.due.overdue ? '（期限切れ）' : r.due.late ? '（期限より後に完了）' : r.due.beyond ? '（今日より先）' : ''}`}
                            ></span>`
                          : null
                      }
                      ${r.marks.map((m) => html`<span key=${m.date} class=${`gantt-mark${m.work ? ' work' : ''}`} style=${`left: ${m.left}%`} title=${m.title}></span>`)}
                    </span>
                  </span>`;
                const key = `${t.taskId ?? ''}\u0000${t.key}\u0000${t.done ? t.doneDate : ''}`;
                return !t.done || t.taskId
                  ? html`<button type="button" key=${key} class=${cls} data-gantt-row=${i} title=${ganttRowTitle(r)}>
                      ${inner}
                    </button>`
                  : html`<div key=${key} class=${`${cls} disabled`} title=${ganttRowTitle(r)}>${inner}</div>`;
              })
      }
    </div>
  </div>`;
};

/**
 * エピックの名前の変更。表示中のノートの `[epic:: ]` を書き換え、以前の名前はエピックのコンテキストに残す
 * （過去のノートの行は前の名前のまま、進み具合では同じエピックとして数える）。入力中も行の高さは変えない
 */
const EpicRename = ({ name, filtering, actions }) => {
  const [editing, setEditing] = useState(false);
  const [to, setTo] = useState(name);
  const [sending, setSending] = useState(false);
  const next = to.replace(/\s+/g, ' ').trim();
  const valid = next !== '' && next !== name && !/[[\]]/.test(next) && next.length <= 80;
  const submit = async (e) => {
    e.preventDefault();
    if (!valid || sending) return;
    setSending(true);
    const ok = await actions.renameEpic(name, next);
    setSending(false);
    if (ok) setEditing(false);
  };
  if (!editing) {
    return html`<div class="epic-detail-actions">
      <button
        type="button"
        aria-pressed=${filtering}
        class=${filtering ? 'active' : ''}
        data-epic-detail-filter
        onClick=${() => actions.filterEpic(name)}
      >
        ${filtering ? '一覧の絞り込みを解除' : '一覧をこのエピックで絞り込む'}
      </button>
      <button
        type="button"
        data-epic-rename
        onClick=${() => {
          setTo(name);
          setEditing(true);
        }}
      >
        名前を変更
      </button>
    </div>`;
  }
  return html`<form class="epic-detail-actions" data-epic-rename-form onSubmit=${submit}>
    <input
      type="text"
      aria-label="新しいエピック名"
      value=${to}
      ref=${(el) => {
        if (!el || el.dataset.focused) return;
        el.dataset.focused = '1';
        el.select();
      }}
      onInput=${(e) => setTo(e.currentTarget.value)}
      onKeyDown=${(e) => e.key === 'Escape' && setEditing(false)}
    />
    <button class="primary" type="submit" disabled=${sending || !valid} title="表示中のノートの行の名前を書き換えます">
      変更
    </button>
    <button type="button" onClick=${() => setEditing(false)}>取消</button>
  </form>`;
};

/**
 * エピックの詳細（右のペイン）。進み具合と、背景・目的（ローカルのコンテキスト）、参照リンク（エピックとそのタスクから集める）、
 * 表示中のノートの未完了のタスク（押すとそのタスクの詳細へ）、過去のノートを含めた完了したタスク（完了日の新しい順）、
 * 作業ログ（エピックの分とタスクの分をまとめる）を出す。一覧の絞り込みと名前の変更のボタンを置く。
 * context はエピックのコンテキスト（まだ無ければ null。初めて保存したときに作る）。contexts はタスクのコンテキスト（id → コンテキスト）
 */
const EpicDetail = ({
  name,
  summary,
  loaded,
  error,
  tasks,
  today,
  version,
  filtering,
  context,
  contexts,
  actions,
  addDisabled,
  onPeek,
}) => {
  const [ctxDirty, setCtxDirty] = useState(false);
  // 表示中のノートの行は名前が一致するものだけ（以前の名前の行は過去のノートにだけ残る。表示中のノートで以前の名前を使っていれば、
  // それは別のエピックとして扱う。進み具合の epicStats・一覧・絞り込みと同じ）
  const mine = useMemo(() => (tasks ?? []).filter((t) => t.epic === name && t.status !== '-'), [tasks, name]);
  const open = useMemo(() => mine.filter((t) => !t.checked), [mine]);
  const completed = summary?.completed ?? NO_COMPLETED;
  // 参照リンク・作業ログを集めるタスク。表示中のノートの行と、過去のノートで完了した行（ID があればそのコンテキストも）
  const ctxByTaskId = useMemo(
    () =>
      new Map(
        Object.values(contexts ?? {})
          .filter((c) => c.taskId)
          .map((c) => [c.taskId, c]),
      ),
    [contexts],
  );
  const sources = useMemo(() => {
    const seen = new Set();
    const out = [];
    for (const t of mine) {
      if (t.taskId) seen.add(t.taskId);
      out.push({ body: t.body, children: t.children, context: t.contextId ? contexts?.[t.contextId] : null });
    }
    for (const c of completed) {
      if (c.taskId && seen.has(c.taskId)) continue;
      if (c.taskId) seen.add(c.taskId);
      out.push({ body: c.body, children: [], context: c.taskId ? (ctxByTaskId.get(c.taskId) ?? null) : null });
    }
    return out;
  }, [mine, completed, contexts, ctxByTaskId]);
  const links = useMemo(
    () =>
      collectLinks(
        [
          { source: '背景・目的', texts: [context?.body ?? ''] },
          { source: '作業ログ', texts: (context?.log ?? []).map((l) => l.text) },
          ...sources.map((s) => ({
            source: taskLabel(s.body),
            texts: [s.body, ...s.children, s.context?.body ?? '', ...(s.context?.log ?? []).map((l) => l.text)],
          })),
        ],
        '背景・目的',
      ),
    [context?.body, context?.log, sources],
  );
  const taskLogs = useMemo(
    () => sources.flatMap((s) => (s.context?.log ?? []).map((entry) => ({ task: wikiText(stripTags(s.body)), entry }))),
    [sources],
  );
  const saveContext = useCallback(
    (body, okText, origin, hooks) => actions.saveEpicContext(name, context, body, okText, origin, hooks),
    [name, context],
  );
  const addLog = useCallback((date, text) => actions.addEpicLog(name, context, date, text), [name, context]);
  const removeLog = useCallback((entry) => actions.removeEpicLog(context, entry), [context]);
  const addSession = useCallback((id, sessionNote) => actions.addSession({ epic: name }, id, sessionNote), [name]);
  const removeSession = useCallback((s) => actions.removeSession('epic', context, s), [context]);
  // 進み具合が無いときの理由。取れなかった（エラー）／取れたがこのエピックが無い（最後のタスクを消した・エピックを外した）／まだ届いていない
  const missing = summary
    ? null
    : error && !loaded
      ? 'エピックの進み具合を読み込めません'
      : loaded
        ? 'このエピックのタスクはありません'
        : null;
  return html`<div class="epic-detail" data-epic-detail=${name}>
    <h2>エピック</h2>
    <div class="epic-detail-name"><span class="epic-mark" aria-hidden="true">◆</span>${name}</div>
    <div class="epic-detail-progress" data-epic-detail-progress>
      <span class="epic-bar epic-bar-wide" aria-hidden="true"
        ><span class="epic-bar-fill" style=${`width: ${epicPct(summary)}%`}></span
      ></span>
      <span class="epic-count">${summary ? `${summary.done}/${summary.total}` : '–'}</span>
      <span class="meta" data-epic-detail-status
        >${summary ? `完了 ${summary.done} 件 · 未完了 ${open.length} 件${summary.nextDue ? ` · 次の期限 ${summary.nextDue}` : ''}` : (missing ?? '')}</span
      >
    </div>
    <${EpicRename} key=${name} name=${name} filtering=${filtering} actions=${actions} />
    <div class="meta epic-detail-aliases" data-epic-aliases title=${context?.aliases?.join('、') ?? ''}>
      ${context?.aliases?.length ? `以前の名前: ${context.aliases.join('、')}` : ''}
    </div>

    <h2>未完了（表示中のノート） <span class="meta">${open.length}</span></h2>
    <${AddForm}
      key=${name}
      actions=${actions}
      disabled=${addDisabled}
      epic=${name}
      label="このエピックの新しいタスク"
    />
    ${
      open.length === 0
        ? html`<div class="meta">なし</div>`
        : html`<ul class="epic-task-list" data-epic-open>
            ${open.map((t) => {
              const label = dueLabel(t.due, today, false);
              const cls =
                t.group === 'overdue'
                  ? ' overdue'
                  : t.group === 'week'
                    ? isNearDue(t.due, today)
                      ? ' near'
                      : ' soon'
                    : '';
              return html`<li key=${t.id}>
                <button
                  type="button"
                  class="epic-task"
                  data-epic-task=${t.id}
                  title=${`${t.body}\nクリックでタスクの詳細を開く（エピックの詳細には「←」で戻れる）`}
                  onClick=${() => onPeek({ kind: 'task', id: t.id, taskId: t.taskId })}
                >
                  <span class="epic-task-body">${wikiText(stripTags(t.body))}</span>
                  <span class=${`epic-task-due${cls}`}>${label ? label.text : ''}</span>
                </button>
              </li>`;
            })}
          </ul>`
    }
    <h2>完了 <span class="meta">${summary ? completed.length : loaded ? 0 : '–'}</span></h2>
    <div class="epic-done-box" data-epic-done-box>
      ${
        !summary
          ? html`<div class="meta">${missing ? (loaded ? 'なし' : missing) : '読み込み中…'}</div>`
          : completed.length === 0
            ? html`<div class="meta">なし</div>`
            : html`<ul class="epic-task-list" data-epic-done>
                ${completed.map(
                  (c, i) =>
                    html`<li key=${`${c.taskId ?? ''}\u0000${c.doneDate}\u0000${i}`}>
                      ${
                        c.taskId
                          ? html`<button
                              type="button"
                              class="epic-task done"
                              data-epic-done-task=${c.taskId}
                              title=${`${c.body}\nクリックでタスクの詳細を開く（読み取り専用。エピックの詳細には「←」で戻れる）`}
                              onClick=${() => onPeek({ kind: 'past', taskId: c.taskId, body: c.body, doneDate: c.doneDate })}
                            >
                              <span class="epic-task-date">${c.doneDate}</span>
                              <span class="epic-task-body">${wikiText(stripTags(c.body))}</span>
                            </button>`
                          : html`<div class="epic-task done" title=${`${c.body}\nID が無いので詳細は開けません`}>
                              <span class="epic-task-date">${c.doneDate}</span>
                              <span class="epic-task-body">${wikiText(stripTags(c.body))}</span>
                            </div>`
                      }
                    </li>`,
                )}
              </ul>`
      }
    </div>

    <h2>タイムライン</h2>
    <${EpicGantt} name=${name} version=${version} onPeek=${onPeek} />

    <h2>背景・目的</h2>
    <${ContextEditor}
      context=${context}
      onSave=${saveContext}
      onDirtyChange=${setCtxDirty}
      ariaLabel="背景・目的"
      placeholder="このエピックの背景・目的・ゴール・関係者など（Markdown）。Vault の外に保存されます"
    />

    <h2>参照リンク</h2>
    <${ContextLinkForm} context=${context} dirty=${ctxDirty} onSave=${saveContext} />
    <${RefLinkList} links=${links} editSource="背景・目的" context=${context} dirty=${ctxDirty} onSave=${saveContext} />

    <${SessionSection}
      sessions=${context?.sessions ?? NO_SESSIONS}
      broken=${!!context?.sessionsBroken}
      onAdd=${addSession}
      onRemove=${removeSession}
      onCopy=${actions.copySession}
    />

    <h2>作業ログ</h2>
    <${LogForm} today=${today} onAdd=${addLog} />
    <${EpicTimeline} log=${context?.log} taskLogs=${taskLogs} onRemove=${removeLog} />
  </div>`;
};

/**
 * エピックの詳細から開いたタスクの詳細を、エピックの詳細の上に重ねて出す層（右から滑り込む）。
 * 上端の「← ◆ エピック名」か Esc で閉じると、裏に残したエピックの詳細（スクロール位置・書きかけの背景・目的）に戻る
 */
const EpicPeek = ({ epicName, onClose, children }) =>
  html`<div class="epic-peek" data-epic-peek>
    <button type="button" class="peek-back" data-peek-back title="エピックの詳細に戻る（Esc）" onClick=${onClose}>
      <span aria-hidden="true">←</span><span class="epic-mark" aria-hidden="true">◆</span
      ><span class="peek-back-name">${epicName}</span>
    </button>
    ${children}
  </div>`;

/**
 * 表示中のノートに無い完了したタスクの詳細（読み取り専用）。`GET /api/task?id=` で過去のノートの行とコンテキストを取る。
 * 行がもう表示中のノートに無いので、期限・タグ・完了の切り替えなどの書き込みはできない
 */
const PastTaskDetail = ({ taskId, body, doneDate, actions }) => {
  const [detail, setDetail] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    let alive = true;
    api.task(taskId).then(
      (r) => alive && setDetail(r),
      (e) => alive && setError(e.message),
    );
    return () => {
      alive = false;
    };
  }, [taskId]);
  const t = detail?.task ?? null;
  const ctx = detail?.context ?? null;
  const links = useMemo(
    () =>
      t
        ? collectLinks(
            [
              { source: 'サブ項目', texts: t.children },
              { source: 'Todo', texts: [t.body] },
              { source: 'コンテキスト', texts: [ctx?.body ?? ''] },
              { source: '作業ログ', texts: (ctx?.log ?? []).map((l) => l.text) },
            ],
            'コンテキスト',
          )
        : [],
    [t, ctx],
  );
  const where = t ? `最後に現れたノート ${detail.date} の ${t.line + 1} 行目` : '';
  return html`<div data-detail="past-task">
    <h2>タスク <span class="meta">完了・読み取り専用</span></h2>
    <div class="title-row">
      <input type="checkbox" checked disabled aria-label="完了" />
      <span class="title-text" data-title title=${t?.body ?? body}>${stripTags(t?.body ?? body)}</span>
    </div>
    <div class="info-row">
      <div class="meta line-meta">
        <span class="line-meta-text" title=${where}
          >完了日 ${doneDate}${where ? ` / ${where}` : ''} / ID ${taskId}</span
        >
        <button
          type="button"
          class="line-meta-copy"
          data-copy-task-id
          title="タスク ID をクリップボードにコピー"
          onClick=${() => actions.copyTaskId(taskId)}
        >
          ID をコピー
        </button>
      </div>
    </div>
    ${
      error
        ? html`<div class="meta" data-past-error>タスクを読み込めません: ${error}</div>`
        : !t
          ? html`<div class="meta">読み込み中…</div>`
          : html`<div class="tag-due">
                <div class="tag-row">
                  <span class="meta">タグ</span>
                  ${t.tags.length ? html`<${TagChips} tags=${t.tags} onPick=${actions.filterTag} />` : html`<span class="meta tag-none">なし</span>`}
                </div>
                <h2>期限</h2>
                <div class="meta">${t.due ?? 'なし'}</div>
                <h2>エピック</h2>
                <div class="meta">${t.epic ?? 'なし'}</div>
              </div>

              ${
                t.children.length
                  ? html`<h2>サブ項目</h2>
                      <ul class="children">
                        ${t.children.map((c, i) => html`<li key=${i} dangerouslySetInnerHTML=${{ __html: renderInline(c.trim().replace(/^- /, '')) }}></li>`)}
                      </ul>`
                  : html`<div class="sec-none">
                      <h2>サブ項目</h2>
                      <div class="meta">なし</div>
                    </div>`
              }

              <h2>参照リンク</h2>
              <${RefLinkList} links=${links} />

              <h2>セッション</h2>
              ${
                ctx?.sessions?.length
                  ? html`<ul class="sessions" data-sessions>
                      ${ctx.sessions.map(
                        (x) =>
                          html`<li key=${x.id} data-session=${x.id}>
                            <code class="session-id" title=${x.id}>${shortSessionId(x.id)}</code>
                            <span class="session-cwd" title=${x.cwd || '起動したディレクトリは不明'}
                              >${x.cwd ? tildePath(x.cwd) : '（cwd 不明）'}</span
                            >
                            <span class="session-note" title=${x.note}>${x.note}</span>
                            <span class="session-date">${x.date}</span>
                            <button
                              type="button"
                              class="session-copy"
                              title="セッション ID をクリップボードにコピー"
                              onClick=${() => actions.copySession(x)}
                            >
                              コピー
                            </button>
                          </li>`,
                      )}
                    </ul>`
                  : html`<div class="meta session-none">なし</div>`
              }

              <h2>作業ログ</h2>
              <${Timeline} history=${NO_HISTORY} log=${ctx?.log} />

              <h2>コンテキスト（ローカル）</h2>
              ${
                ctx?.body?.trim()
                  ? html`<div
                      class="markdown"
                      data-preview
                      dangerouslySetInnerHTML=${{ __html: renderMarkdown(ctx.body) }}
                    ></div>`
                  : html`<div class="meta">なし</div>`
              }`
    }
  </div>`;
};
const NO_HISTORY = [];

const OrphanDetail = ({ orphan, context, tasks, actions }) => {
  const [manual, setManual] = useState('');
  // 照合は同じキーの先頭行に付くので、先頭以外の重複行は候補に出さない
  const free = tasks.filter((t) => !t.contextId && t.id.endsWith('\u00000'));
  return html`<div data-detail="orphan">
    <h2>未紐付けのコンテキスト</h2>
    <div class="title-text" style="font-weight:600">${orphan.task}</div>
    <div class="meta">最終更新 ${orphan.updated.slice(0, 16).replace('T', ' ')}</div>
    <h2>本文</h2>
    <div
      class="markdown link-note"
      dangerouslySetInnerHTML=${{ __html: renderMarkdown(context?.body || '_（空）_') }}
    ></div>
    <h2>候補（類似度の高い順）</h2>
    <ul class="candidates">
      ${orphan.candidates.map(
        (c) =>
          html`<li key=${c.taskId}>
            <span class="score">${c.score.toFixed(2)}</span>
            <span class="body">${c.body}</span>
            <button type="button" onClick=${() => actions.rebind(orphan.id, c.taskId)}>紐付ける</button>
          </li>`,
      )}
    </ul>
    <h2>ほかのタスクを選ぶ</h2>
    <div class="due-row">
      <select aria-label="紐付け先" value=${manual} onChange=${(e) => setManual(e.currentTarget.value)}>
        <option value="">選択してください</option>
        ${free.map((t) => html`<option key=${t.id} value=${t.id}>${t.body}</option>`)}
      </select>
      <button type="button" disabled=${!manual} onClick=${() => actions.rebind(orphan.id, manual)}>紐付ける</button>
    </div>
    <h2>破棄</h2>
    <div class="due-row">
      <button class="danger" type="button" onClick=${() => actions.discard(orphan)}>破棄</button>
      <span class="meta">Obsidian で消した Todo のコンテキストなど、もう要らないものを一覧から消します</span>
    </div>
  </div>`;
};

const Notice = ({ notice, onReload, onClose }) => {
  const cls = notice ? `notice show ${notice.kind}` : 'notice';
  return html`<div class=${cls} role="status" data-notice=${notice?.kind ?? ''}>
    <span class="msg">${notice?.text ?? ''}</span>
    ${notice?.kind === 'conflict' ? html`<button type="button" onClick=${onReload}>再読み込み</button>` : null}
    ${notice ? html`<button type="button" onClick=${onClose}>閉じる</button>` : null}
  </div>`;
};

// 同期時刻の表示だけを持つ小さなコンポーネント。ポーリングのたびに App を再描画しないため、App の state に入れない
const syncListeners = new Set();
const publishSync = (text) => {
  for (const fn of syncListeners) fn(text);
};
const SyncStatus = () => {
  const [text, setText] = useState('');
  useEffect(() => {
    syncListeners.add(setText);
    return () => syncListeners.delete(setText);
  }, []);
  return html`<span class="sync" data-sync>${text}</span>`;
};

// ---- ドラッグで並べ替え ----
// Pointer Events で動かす（HTML5 の draggable はタッチで動かないため使わない）。ハンドルを掴んだときだけ始まる。
// ちらつき対策: ドラッグ中に変わるのは掴んだ行の半透明と、absolute で重ねた挿入線の位置だけ。ほかの行は動かさない。
// 挿入線の位置は DOM を直接書き換え、ポインタの移動ごとに App を再描画しない
const DRAG_THRESHOLD = 4;
const SCROLL_EDGE = 48;
const SCROLL_MAX = 20;

/**
 * ハンドルの pointerdown から始まるドラッグの制御。
 * - 動かすのは idsFor(task) の行（複数選択中にその中の行を掴めば選択中の全行、そうでなければ掴んだ 1 行）。掴んだ時点で決める
 * - 落とす先は「この行（data-task-id）の前」か末尾（null）。添字ではなく id で持ち、落とした時点の一覧で引き直す
 * - 一覧（list）の外で離す・Esc・pointercancel は取り消し
 * - ヘッダの下端と画面の下端に近づいたら window をスクロールし、最後の座標から落とす先を計算し直す
 */
const createRowDrag = ({ section, line, list, header, canStart, idsFor, setDragging, onDrop }) => {
  let d = null;
  const rows = () => [...(section()?.querySelectorAll(':scope > .row[data-task-id]') ?? [])];

  const locate = () => {
    const rs = rows();
    if (rs.length === 0) return null;
    const base = section().getBoundingClientRect().top;
    // 並びが変わらない位置か（塊の前・直後など）。一覧の行の並びから、落としたときの order を求めて確かめる
    const ids = rs.map((x) => x.dataset.taskId);
    const picked = d.ids.map((id) => ids.indexOf(id)).filter((i) => i >= 0);
    const noop = (before) => isIdentity(moveBlocksBefore(ids.length, picked, before));
    for (let i = 0; i < rs.length; i++) {
      const r = rs[i].getBoundingClientRect();
      if (d.y < r.top + r.height / 2) return { beforeId: ids[i], top: r.top - base, noop: noop(i) };
    }
    const r = rs[rs.length - 1].getBoundingClientRect();
    return { beforeId: null, top: r.bottom - base, noop: noop(null) };
  };

  const insideList = () => {
    const r = list()?.getBoundingClientRect();
    return !!r && d.x >= r.left && d.x <= r.right && d.y >= r.top && d.y <= r.bottom;
  };

  const paint = () => {
    const el = line();
    const t = locate();
    d.target = t;
    if (!el) return;
    // 一覧の外で離すと取り消しなので、外にいる間は挿入線を出さない
    if (!t || t.noop || !insideList()) {
      el.classList.remove('show');
      return;
    }
    el.style.transform = `translateY(${t.top - 1}px)`;
    el.classList.add('show');
  };

  const autoScroll = () => {
    if (!d?.active) return;
    // 縦長の画面（上下に分割）では一覧ペインの中がスクロールするので、ペインの上下の端で一覧ペインをスクロールする
    const box = list();
    if (box && window.matchMedia(PORTRAIT_MQ).matches) {
      const r = box.getBoundingClientRect();
      let dy = 0;
      if (d.y < r.top + SCROLL_EDGE) dy = -Math.ceil(((r.top + SCROLL_EDGE - d.y) / SCROLL_EDGE) * SCROLL_MAX);
      else if (d.y > r.bottom - SCROLL_EDGE)
        dy = Math.ceil(((d.y - (r.bottom - SCROLL_EDGE)) / SCROLL_EDGE) * SCROLL_MAX);
      if (dy) {
        const before = box.scrollTop;
        box.scrollTop += Math.max(-SCROLL_MAX, Math.min(SCROLL_MAX, dy));
        if (box.scrollTop !== before) paint();
      }
      d.raf = requestAnimationFrame(autoScroll);
      return;
    }
    const top = header()?.getBoundingClientRect().bottom ?? 0;
    const bottom = window.innerHeight;
    let dy = 0;
    if (d.y < top + SCROLL_EDGE) dy = -Math.ceil(((top + SCROLL_EDGE - d.y) / SCROLL_EDGE) * SCROLL_MAX);
    else if (d.y > bottom - SCROLL_EDGE) dy = Math.ceil(((d.y - (bottom - SCROLL_EDGE)) / SCROLL_EDGE) * SCROLL_MAX);
    if (dy) {
      const before = window.scrollY;
      window.scrollBy(0, Math.max(-SCROLL_MAX, Math.min(SCROLL_MAX, dy)));
      if (window.scrollY !== before) paint();
    }
    d.raf = requestAnimationFrame(autoScroll);
  };

  const finish = (drop) => {
    if (!d) return;
    const cur = d;
    d = null;
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onCancel);
    window.removeEventListener('keydown', onKey, true);
    cancelAnimationFrame(cur.raf);
    try {
      cur.handle.releasePointerCapture?.(cur.pointerId);
    } catch {
      // 既に外れている
    }
    const el = line();
    el?.classList.remove('show');
    if (el) el.dataset.count = '';
    document.body.classList.remove('row-dragging');
    if (cur.active) setDragging(null);
    if (drop && cur.active && cur.target && !cur.target.noop) onDrop(cur.ids, cur.target.beforeId);
  };

  const onMove = (e) => {
    if (!d || e.pointerId !== d.pointerId) return;
    d.x = e.clientX;
    d.y = e.clientY;
    if (!d.active) {
      if (Math.hypot(d.x - d.x0, d.y - d.y0) < DRAG_THRESHOLD) return;
      d.active = true;
      document.body.classList.add('row-dragging');
      // 2 件以上を動かすときは、挿入線の端に件数を出す（::after で重ねるので、ほかの要素は動かない）
      const el = line();
      if (el) el.dataset.count = d.ids.length > 1 ? `${d.ids.length} 件` : '';
      setDragging(d.ids);
      d.raf = requestAnimationFrame(autoScroll);
    }
    e.preventDefault();
    paint();
  };

  const onUp = (e) => {
    if (!d || e.pointerId !== d.pointerId) return;
    d.x = e.clientX;
    d.y = e.clientY;
    const inside = insideList();
    if (d.active && inside) paint();
    finish(inside);
  };
  const onCancel = (e) => {
    if (d && e.pointerId === d.pointerId) finish(false);
  };
  const onKey = (e) => {
    if (e.key !== 'Escape' || !d) return;
    e.preventDefault();
    e.stopPropagation();
    finish(false);
  };

  return (e, task) => {
    if (d || !canStart() || (e.pointerType === 'mouse' && e.button !== 0)) return;
    // 文字の選択と、タッチでの互換マウスイベントを止める
    e.preventDefault();
    const handle = e.currentTarget;
    try {
      handle.setPointerCapture(e.pointerId);
    } catch {
      // capture できなくても window で拾える
    }
    d = {
      ids: idsFor(task),
      pointerId: e.pointerId,
      handle,
      x0: e.clientX,
      y0: e.clientY,
      x: e.clientX,
      y: e.clientY,
      active: false,
      target: null,
      raf: 0,
    };
    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey, true);
  };
};

/**
 * カンバンのカードのドラッグ。掴んだ 1 枚だけを動かす（複数選択中でも）。
 * - 落とす先はポインタの下の列。列の外・一覧の外で離す・Esc・pointercancel は取り消し
 * - ドラッグ中に変わるのは、カードの半透明と、列に重ねた枠・ポインタに付いて動く札（どちらも DOM を直接書き換える）だけ
 * - 横スクロールする領域の左右の端に近づいたら、列の領域だけをスクロールする
 */
const createCardDrag = ({ board, list, ghost, canStart, setDragging, onDrop }) => {
  let d = null;

  const locate = () => {
    const el = board();
    const l = list()?.getBoundingClientRect();
    if (!el || !l) return null;
    if (d.x < l.left || d.x > l.right || d.y < l.top || d.y > l.bottom) return null;
    const rects = [...el.querySelectorAll('[data-column]')].map((c) => {
      const { left, right, top, bottom } = c.getBoundingClientRect();
      return { id: c.dataset.column, left, right, top, bottom };
    });
    return columnAt(d.x, d.y, rects, el.getBoundingClientRect());
  };

  const paint = () => {
    d.target = locate();
    const from = columnOf(d.task.status)?.id;
    for (const c of board()?.querySelectorAll('[data-column]') ?? [])
      c.classList.toggle('drop', c.dataset.column === d.target && d.target !== from);
    const g = ghost();
    if (g) g.style.transform = `translate(${d.x + 12}px, ${d.y + 8}px)`;
  };

  const autoScroll = () => {
    if (!d?.active) return;
    const el = board();
    if (el) {
      const r = el.getBoundingClientRect();
      let dx = 0;
      if (d.y >= r.top && d.y <= r.bottom) {
        if (d.x < r.left + SCROLL_EDGE) dx = -Math.ceil(((r.left + SCROLL_EDGE - d.x) / SCROLL_EDGE) * SCROLL_MAX);
        else if (d.x > r.right - SCROLL_EDGE)
          dx = Math.ceil(((d.x - (r.right - SCROLL_EDGE)) / SCROLL_EDGE) * SCROLL_MAX);
      }
      if (dx) {
        const before = el.scrollLeft;
        el.scrollLeft += Math.max(-SCROLL_MAX, Math.min(SCROLL_MAX, dx));
        if (el.scrollLeft !== before) paint();
      }
    }
    d.raf = requestAnimationFrame(autoScroll);
  };

  // ドラッグの直後に届く click で、カードの選択（詳細の切り替え）をしない
  const swallowClick = (e) => {
    e.preventDefault();
    e.stopPropagation();
  };

  const blockNextClick = () => {
    window.addEventListener('click', swallowClick, true);
    setTimeout(() => window.removeEventListener('click', swallowClick, true), 0);
  };
  // Esc で取り消したときは、まだボタンが押されている。離した直後の click を止める
  const blockClickAfterRelease = (pointerId) => {
    const off = () => {
      window.removeEventListener('pointerup', onRelease, true);
      window.removeEventListener('pointercancel', onRelease, true);
      window.removeEventListener('pointerdown', off, true);
    };
    const onRelease = (e) => {
      if (e.pointerId !== pointerId) return;
      off();
      if (e.type === 'pointerup') blockNextClick();
    };
    window.addEventListener('pointerup', onRelease, true);
    window.addEventListener('pointercancel', onRelease, true);
    // pointerup が届かないまま次の操作が始まったら、その click は止めない
    window.addEventListener('pointerdown', off, true);
  };

  const finish = (drop) => {
    if (!d) return;
    const cur = d;
    d = null;
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onCancel);
    window.removeEventListener('keydown', onKey, true);
    cancelAnimationFrame(cur.raf);
    if (!cur.active) return;
    for (const c of board()?.querySelectorAll('.drop') ?? []) c.classList.remove('drop');
    ghost()?.classList.remove('show');
    document.body.classList.remove('row-dragging');
    setDragging(null);
    if (drop) {
      blockNextClick();
      if (cur.target) onDrop(cur.task, cur.target);
    }
  };

  const onMove = (e) => {
    if (!d || e.pointerId !== d.pointerId) return;
    // ウィンドウの外で離すなどして pointerup が届いていなければ取り消す
    if (e.pointerType === 'mouse' && e.buttons === 0) {
      finish(false);
      return;
    }
    d.x = e.clientX;
    d.y = e.clientY;
    if (!d.active) {
      if (Math.hypot(d.x - d.x0, d.y - d.y0) < DRAG_THRESHOLD) return;
      d.active = true;
      document.body.classList.add('row-dragging');
      const g = ghost();
      if (g) {
        g.textContent = wikiText(stripTags(d.task.body));
        g.classList.add('show');
      }
      setDragging([d.task.id]);
      d.raf = requestAnimationFrame(autoScroll);
    }
    e.preventDefault();
    paint();
  };
  const onUp = (e) => {
    if (!d || e.pointerId !== d.pointerId) return;
    d.x = e.clientX;
    d.y = e.clientY;
    if (d.active) paint();
    finish(true);
  };
  const onCancel = (e) => {
    if (d && e.pointerId === d.pointerId) finish(false);
  };
  const onKey = (e) => {
    if (e.key !== 'Escape' || !d) return;
    e.preventDefault();
    e.stopPropagation();
    if (d.active) blockClickAfterRelease(d.pointerId);
    finish(false);
  };

  return (e, task) => {
    if (d || !canStart() || (e.pointerType === 'mouse' && e.button !== 0)) return;
    // 修飾キー付きは複数選択、チップのボタンは絞り込みに使う
    if (withModifier(e) || e.target.closest('button, .tag-chip')) return;
    if (e.pointerType !== 'mouse' && !e.target.closest('[data-grip]')) return;
    d = {
      task,
      pointerId: e.pointerId,
      x0: e.clientX,
      y0: e.clientY,
      x: e.clientX,
      y: e.clientY,
      active: false,
      target: null,
      raf: 0,
    };
    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey, true);
  };
};

/**
 * 一覧の上の ID の行。「ID を振る（N 件）」ボタンと、同じ ID が複数行にあるときの警告、複数選択の「N 件選択中」と「削除」「解除」。
 * 高さは常に固定で、警告と複数選択の表示は visibility だけで出し入れする（枠の幅は常に取り、周りの要素を動かさない）
 */
const IdBar = ({ missing, duplicateIds, disabled, onAssign, pickCount, onClearPick, onRemovePick }) => {
  const dup = duplicateIds ?? [];
  const warn = dup.length ? `同じ ID の行が複数あります（先頭の行だけを紐付けます）: ${dup.join(', ')}` : '';
  return html`<div class="id-bar" data-id-bar>
    <button
      type="button"
      data-assign-ids
      disabled=${disabled || !missing}
      title="表示中のノートで ID の無いタスクに ID を付けます"
      onClick=${onAssign}
    >
      ID を振る（${missing ?? 0} 件）
    </button>
    <span class=${`id-warn${dup.length ? ' show' : ''}`} data-dup-warning title=${warn} role="status">${warn}</span>
    <span class=${`pick-bar${pickCount > 1 ? ' show' : ''}`} data-pick-bar role="status">
      <span data-pick-count>${pickCount > 1 ? `${pickCount} 件選択中` : ''}</span>
      <button
        type="button"
        class="danger"
        data-pick-delete
        tabindex=${pickCount > 1 ? 0 : -1}
        disabled=${disabled}
        title="選択中のタスクをまとめて削除（Delete）"
        onClick=${onRemovePick}
      >
        削除
      </button>
      <button
        type="button"
        data-pick-clear
        tabindex=${pickCount > 1 ? 0 : -1}
        title="複数選択を解除（Esc）"
        onClick=${onClearPick}
      >
        解除
      </button>
    </span>
  </div>`;
};

/** この幅未満の列では、エピック一覧を一覧の上に重ねて開く（CSS の @container epic-col (max-width: 599px) と同じ） */
const EPIC_OVERLAY_W = 600;
/** 列（一覧 + エピック一覧）が EPIC_OVERLAY_W 未満か。ResizeObserver で幅を見て、境目をまたいだときだけ state を変える */
const useColNarrow = (ref) => {
  const [narrow, setNarrow] = useState(false);
  // 描く前に測る（狭い列で、覚えている広い列の「開く」が一瞬出ないように）
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const check = () => setNarrow(el.clientWidth < EPIC_OVERLAY_W);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return narrow;
};

const useListWidth = (mainRef) => {
  const [stored, setStored] = useState(loadListWidth);
  const [mainW, setMainW] = useState(0);
  useEffect(() => {
    const el = mainRef.current;
    if (!el) return;
    setMainW(el.clientWidth);
    const ro = new ResizeObserver(() => setMainW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const bounds = listBounds(mainW);
  const width = stored === null || !mainW ? null : clampListWidth(stored, bounds);
  return { stored, setStored, width, bounds };
};

/**
 * 一覧と詳細ペインの間の仕切り（2 カラムのときだけ見える。1 カラムでは CSS で消す）。
 * Pointer Events でドラッグ、ダブルクリックで既定の幅、フォーカスして ←→（Shift で大きく）、Home / End で最小・最大
 */
const ColResizer = ({ width, bounds, listRef, onChange, onCommit }) => {
  const value = Math.round(width ?? bounds.def);
  // ドラッグの途中で縦長に切り替わると unmount されて pointerup が届かないので、ここで body のクラスを外す
  useEffect(() => () => document.body.classList.remove('col-resizing'), []);
  const onPointerDown = (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    el.focus({ preventScroll: true });
    const startX = e.clientX;
    const startW = listRef.current?.getBoundingClientRect().width ?? value;
    const before = width;
    let last = null;
    document.body.classList.add('col-resizing');
    const move = (ev) => {
      last = clampListWidth(startW + ev.clientX - startX, bounds);
      onChange(last);
    };
    const end = (ev) => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', end);
      el.removeEventListener('pointercancel', end);
      document.body.classList.remove('col-resizing');
      if (ev.type === 'pointercancel') onChange(before);
      else if (last !== null) onCommit(last);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  };
  const onKeyDown = (e) => {
    const step = e.shiftKey ? 64 : 16;
    let next = null;
    if (e.key === 'ArrowLeft') next = value - step;
    else if (e.key === 'ArrowRight') next = value + step;
    else if (e.key === 'Home') next = bounds.min;
    else if (e.key === 'End') next = bounds.max;
    if (next === null) return;
    e.preventDefault();
    onCommit(clampListWidth(next, bounds));
  };
  return html`<div
    class="col-resizer"
    role="separator"
    aria-orientation="vertical"
    aria-label="一覧の幅（←→ で変更、ダブルクリックで既定の幅）"
    aria-valuenow=${value}
    aria-valuemin=${bounds.min}
    aria-valuemax=${Math.round(bounds.max)}
    tabindex="0"
    title="ドラッグで一覧の幅を変更（ダブルクリックで既定の幅）"
    data-col-resizer
    onPointerDown=${onPointerDown}
    onDblClick=${() => onCommit(null)}
    onKeyDown=${onKeyDown}
  ></div>`;
};

/**
 * 縦長の画面での、一覧と詳細ペインの間の仕切り（横向き）。操作は ColResizer と同じで、↑↓ で高さを変える。
 * 高さは比率で渡す（ratio は上下のペインに使える高さに対する一覧の高さ）。px との変換は操作の時点で .main を測って行う
 */
const paneSpan = (listEl) => {
  const main = listEl?.parentElement;
  const inner = Math.max(0, (main?.clientHeight ?? 0) - MAIN_PAD * 2 - GUTTER);
  return { inner, min: LIST_H_MIN, max: Math.max(LIST_H_MIN, inner - DETAIL_H_MIN) };
};
const toRatio = (px, span) => (span.inner > 0 ? Math.min(Math.max(px, span.min), span.max) / span.inner : null);

const RowResizer = ({ ratio, listRef, onChange, onCommit }) => {
  // aria の値（一覧の高さ px と最小・最大）のためだけに、上下のペインに使える高さを測る。縦長では .main の高さは画面の高さで決まるので、
  // 測り直すのはウィンドウの大きさが変わったときだけ（App は再描画しない）
  const [inner, setInner] = useState(0);
  useEffect(() => {
    const main = listRef.current?.parentElement;
    if (!main) return;
    const measure = () => setInner(paneSpan(listRef.current).inner);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(main);
    return () => ro.disconnect();
  }, []);
  const max = Math.max(LIST_H_MIN, inner - DETAIL_H_MIN);
  const value = Math.round(Math.min(Math.max((ratio ?? 1 / 2.1) * inner, LIST_H_MIN), max));
  // ドラッグの途中で横長に切り替わると unmount されて pointerup が届かないので、ここで body のクラスを外す
  useEffect(() => () => document.body.classList.remove('row-resizing'), []);
  const onPointerDown = (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    el.focus({ preventScroll: true });
    const startY = e.clientY;
    const span = paneSpan(listRef.current);
    const startH = listRef.current?.getBoundingClientRect().height ?? 0;
    const before = ratio;
    let last;
    document.body.classList.add('row-resizing');
    const move = (ev) => {
      last = toRatio(startH + ev.clientY - startY, span);
      onChange(last);
    };
    const end = (ev) => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', end);
      el.removeEventListener('pointercancel', end);
      document.body.classList.remove('row-resizing');
      if (ev.type === 'pointercancel') onChange(before);
      else if (last !== undefined) onCommit(last);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  };
  const onKeyDown = (e) => {
    // Alt+↑↓ は選択中のタスクの移動に譲る
    if (e.altKey) return;
    const span = paneSpan(listRef.current);
    const cur = listRef.current?.getBoundingClientRect().height ?? 0;
    const step = e.shiftKey ? 64 : 16;
    let next = null;
    if (e.key === 'ArrowUp') next = cur - step;
    else if (e.key === 'ArrowDown') next = cur + step;
    else if (e.key === 'Home') next = span.min;
    else if (e.key === 'End') next = span.max;
    if (next === null) return;
    e.preventDefault();
    onCommit(toRatio(next, span));
  };
  return html`<div
    class="row-resizer"
    role="separator"
    aria-orientation="horizontal"
    aria-label="一覧の高さ（↑↓ で変更、ダブルクリックで既定の高さ）"
    aria-valuenow=${value}
    aria-valuemin=${LIST_H_MIN}
    aria-valuemax=${Math.round(max)}
    tabindex="0"
    title="ドラッグで一覧の高さを変更（ダブルクリックで既定の高さ）"
    data-row-resizer
    onPointerDown=${onPointerDown}
    onDblClick=${() => onCommit(null)}
    onKeyDown=${onKeyDown}
  ></div>`;
};

const App = () => {
  globalThis.__taskBoardRenders = (globalThis.__taskBoardRenders ?? 0) + 1;
  const [state, setState] = useState(null);
  // { kind: 'task' | 'orphan', id, line, slot }。slot はユーザーが行を選び直したときだけ変わる（詳細ペインの key）
  const [selected, setSelected] = useState(null);
  const slotRef = useRef(0);
  // 複数選択しているタスクの { id, line, raw }（2 件以上のときだけ使う。1 件以下なら [] にし、選択は selected だけで表す）。
  // 同じ本文の行どうしでは id が並びでずれるので、id だけでなく行番号と全文も持ち、一覧が変わるたびに引き直す（resolvePicked）。
  // 詳細ペインに出すのは selected（最後にクリックした行）。anchorRef は Shift+クリックの範囲の起点
  const [picked, setPicked] = useState([]);
  const anchorRef = useRef(null);
  // actions から今の選択と表示順を読むための ref（actions は 1 度だけ作るので、render の値を直接は読めない）
  const selRef = useRef({ picked: [], visible: [], primaryId: null });
  const [query, setQuery] = useState('');
  // 一覧の上の件数を押して選んだ期限の区分（'overdue' / 'today' / 'tomorrow' / 'week' / 'none' の配列。複数選ぶとどれかに入るものを出す）。
  // 空なら絞り込まない。検索と同時に効く
  const [dueFilter, setDueFilter] = useState([]);
  const toggleDueFilterKey = useCallback((k) => setDueFilter((prev) => toggleDueFilter(prev, k)), []);
  const [view, setViewState] = useState(loadView);
  // この画面で完了にしたタスクの id。期限別の表示では、完了の折りたたみへ移さず元のグループに残す（押した行が目の前から消えないように）。
  // 表示を切り替えるか読み込み直すまで残す（id は完了の印を含まないので、完了にしても変わらない）
  const [keptDone, setKeptDone] = useState(() => new Set());
  const setView = useCallback((v) => {
    setViewState(v);
    saveView(v);
    setKeptDone((prev) => (prev.size === 0 ? prev : new Set()));
  }, []);
  // カレンダーで表示中の月（YYYY-MM）と選んでいる日。null は今日に合わせる（日付が変われば追従する）。覚えない
  const [calMonthPick, setCalMonthPick] = useState(null);
  const [calDayPick, setCalDayPick] = useState(null);
  const pickCalMonth = useCallback((m) => {
    setCalMonthPick(m === monthOf(stateRef.current.today) ? null : m);
    setCalDayPick(null);
  }, []);
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState(false);
  // タグの入力欄（ポップオーバー）を開いている行 { line, raw }。タグを変えると行の id（キー）が変わって行が作り直されるので、
  // id ではなく行番号と行の全文で持つ（外部の追加・削除で同じ行番号に別の行が来たら開かない）。書き込み後は新しい全文に付け替える
  const [tagLine, setTagLine] = useState(null);
  // ドラッグ中のタスクの id の配列（半透明にするだけ。挿入線は DOM を直接動かす）
  const [draggingIds, setDraggingIds] = useState(null);
  const noteListRef = useRef(null);
  const mainRef = useRef(null);
  const listW = useListWidth(mainRef);
  const commitListWidth = useCallback((w) => {
    listW.setStored(w);
    saveListWidth(w);
  }, []);
  const portrait = usePortrait();
  const [noteRatio, setNoteRatio] = useState(() => loadListRatio(LIST_H_KEY));
  const [kanbanRatio, setKanbanRatio] = useState(() => loadListRatio(KANBAN_H_KEY));
  const isKanban = view === 'kanban';
  const listRatio = isKanban ? (kanbanRatio ?? KANBAN_RATIO) : noteRatio;
  const setListRatio = isKanban ? setKanbanRatio : setNoteRatio;
  const commitListRatio = (r) => {
    setListRatio(r);
    saveListRatio(isKanban ? KANBAN_H_KEY : LIST_H_KEY, r);
  };
  const dropLineRef = useRef(null);
  const boardRef = useRef(null);
  const ghostRef = useRef(null);
  const listRef = useRef(null);
  const headerRef = useRef(null);
  const busyRef = useRef(false);
  busyRef.current = busy;
  const stateRef = useRef(null);
  const noticeTimer = useRef(0);
  stateRef.current = state;
  // 各行の追加日（行の id → { addedDate, truncated }）。過去のノートを遡るので、状態の version が進んだときだけ取り直す。
  // 届くまでは前の値のまま（列の幅は固定なので、届いても行は動かない）。内容が同じなら前の参照を残す
  const [added, setAdded] = useState(null);
  const version = state?.version;
  useEffect(() => {
    if (version === undefined) return;
    let alive = true;
    api.added().then(
      (r) => alive && setAdded((prev) => (prev && sameJson(prev, r.added) ? prev : r.added)),
      () => {}, // 追加日は補助の表示なので、取れなければ空のまま（詳細ペインの追加日で見られる）
    );
    return () => {
      alive = false;
    };
  }, [version]);

  // エピックごとの進み具合（/api/epics）。追加日と同じく、状態の version が進んだときだけ取り直し、内容が同じなら前の参照を残す
  const [epics, setEpics] = useState(null);
  const [epicsError, setEpicsError] = useState(false);
  useEffect(() => {
    if (version === undefined) return;
    let alive = true;
    api.epics().then(
      (r) => {
        if (!alive) return;
        setEpics((prev) => (prev && sameJson(prev, r.epics) ? prev : r.epics));
        setEpicsError(false);
      },
      // 取れなければ前の値のまま。まだ 1 度も取れていなければ、読み込み中ではなく「読み込めません」と出す
      () => alive && setEpicsError(true),
    );
    return () => {
      alive = false;
    };
  }, [version]);
  // 一覧の行のエピックのチップを押して選んだエピック（1 つ）。検索・件数の絞り込みと同時に効く
  const [epicFilter, setEpicFilter] = useState(null);
  // 追加日での絞り込み（今日から何日前までに追加されたものを出すか。null は絞り込まない）。検索・件数・エピックの絞り込みと同時に効く
  const [addedDays, setAddedDays] = useState(null);
  // 一覧の上の「今日追加」を押すと、追加日の絞り込みを「今日」にする（もう一度押すと外す。ほかの日数を選んでいれば「今日」に替える）
  const toggleAddedToday = useCallback(() => setAddedDays((d) => (d === 0 ? null : 0)), []);
  // 一覧と左のエピック一覧をまとめた列（幅の仕切り・縦長の高さの仕切りはこの列の大きさで測る）
  const colRef = useRef(null);
  // 列が狭い（EPIC_OVERLAY_W 未満。CSS の @container epic-col と同じ区切り）ときは、エピック一覧を一覧の上に重ねて開く。
  // 重ねる開閉は覚えず（再読み込みでは必ず閉じた状態から）、広い列の開閉（epicSide。localStorage に覚える）とは別に持つ
  const colNarrow = useColNarrow(colRef);
  const [epicSide, setEpicSide] = useState(loadEpicSide);
  const [epicOverlay, setEpicOverlay] = useState(false);
  const narrowRef = useRef(colNarrow);
  narrowRef.current = colNarrow;
  const toggleEpicSide = useCallback(() => {
    if (narrowRef.current) {
      setEpicOverlay((o) => !o);
      return;
    }
    setEpicSide((o) => {
      saveEpicSide(!o);
      return !o;
    });
  }, []);
  const epicSideOpen = colNarrow ? epicOverlay : epicSide;
  const overlayOpenRef = useRef(false);
  overlayOpenRef.current = colNarrow && epicOverlay;
  // 重ねた一覧を閉じたら ◆ にフォーカスを戻すか（エピックを選んで閉じたとき・外側を押したときは戻さない）
  const overlayReturnFocus = useRef(true);
  const prevOverlay = useRef(false);
  useEffect(() => {
    const isOpen = colNarrow && epicOverlay;
    if (isOpen && !prevOverlay.current) document.querySelector('[data-epic-side] .epic-side-close')?.focus();
    else if (!isOpen && prevOverlay.current && colNarrow && overlayReturnFocus.current)
      document.querySelector('[data-epic-toggle]')?.focus();
    prevOverlay.current = isOpen;
    overlayReturnFocus.current = true;
    if (!isOpen) return;
    // 重ねた一覧の外を押したら閉じる（◆ ボタンは自分で開閉するので除く）
    const onDown = (e) => {
      if (e.target.closest?.('[data-epic-side], [data-epic-toggle]')) return;
      overlayReturnFocus.current = false;
      setEpicOverlay(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [colNarrow, epicOverlay]);

  const apply = useCallback((next) => {
    if (next.unchanged) return;
    window.__vaultName = next.vaultName;
    setState((prev) => mergeState(prev, next));
  }, []);

  const show = useCallback((kind, text, ms = 0) => {
    clearTimeout(noticeTimer.current);
    setNotice({ kind, text });
    if (ms) noticeTimer.current = setTimeout(() => setNotice(null), ms);
  }, []);

  const reload = useCallback(async () => {
    apply(await api.state(-1));
    setNotice(null);
  }, []);

  // ポーリング: version が同じなら何もしない。タブが非表示の間は止める
  useEffect(() => {
    let timer = 0;
    let stopped = false;
    const tick = async () => {
      if (!document.hidden) {
        try {
          apply(await api.state(stateRef.current?.version ?? -1));
          publishSync(`同期 ${new Date().toTimeString().slice(0, 8)}`);
        } catch {
          publishSync('同期できません');
        }
      }
      if (!stopped) timer = setTimeout(tick, POLL_MS);
    };
    tick();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, []);

  // 子に渡すハンドラは 1 度だけ作る
  const actions = useMemo(() => {
    // onApplied は新しい state を入れるのと同じタイミングで呼ぶ（選択の付け替えで詳細が一瞬消えないように）
    // 書き込み中の件数（同期で数える。setBusy は描画まで反映されないので、連打の判定には使えない）
    let writing = 0;
    const run = async (fn, okText, onApplied) => {
      writing++;
      setBusy(true);
      show('info', '書き込み中…');
      try {
        const next = await fn();
        apply(next);
        onApplied?.(next);
        if (okText) show('ok', okText, 2500);
        else setNotice(null);
        return next;
      } catch (e) {
        if (e.status === 409) show('conflict', `${e.message}`);
        else show('error', e.message);
        return null;
      } finally {
        writing--;
        setBusy(false);
      }
    };
    // 楽観ロック付きのコンテキストの本文の保存（タスク・エピック共通）。send(from) で送り、find(state) で今の版を引く。
    // 409 のときは状態を読み直し、本文が元にした版と同じ（作業ログの追加などで updated だけ進んだ）なら今の版で 1 回だけ送り直す。
    // 本文が変わっていれば 409 の案内を出し、読み直した状態を入れて hooks.onConflict に今の版を渡す。
    // 409 以外の失敗（入力の誤り・通信エラーなど）では版を渡さない（元の版のまま）
    const saveLocked = async (send, from, find, okText, hooks) => {
      let conflict = null;
      const next = await run(
        async () => {
          try {
            return await send(from);
          } catch (e) {
            if (e.status !== 409) throw e;
            const fresh = await api.state(-1);
            const now = find(fresh);
            conflict = { fresh, now };
            if (now && now.body === from.body) {
              try {
                const retried = await send({ ...versionOf(now), retry: true });
                conflict = null;
                return retried;
              } catch (e2) {
                if (e2.status !== 409) conflict = null;
                throw withDraftHint(e2);
              }
            }
            throw withDraftHint(e);
          }
        },
        okText,
        (n) => hooks?.onSaved?.(find(n)),
      );
      if (!next && conflict) {
        hooks?.onConflict?.(conflict.now);
        apply(conflict.fresh);
      }
      return !!next;
    };
    // 行の書き込み（完了・期限・タグ）は 1 件ずつ。書き込み中に古い行の全文で次を送ると 409 になるので受け付けない
    const idle = () => {
      if (writing === 0) return true;
      show('info', '書き込み中です。終わってから操作してください', 2500);
      return false;
    };
    const target = (task) => ({ date: stateRef.current.note.date, line: task.line, original: task.raw });
    const blockOf = (t) => ({ line: t.line, original: t.raw, children: t.children });
    let moving = false;
    const sameBlock = (a, b) => a.raw === b.raw && a.children.join('\n') === b.children.join('\n');
    /**
     * idx（s.tasks の添字）のブロックを order の並びにして 1 回の reorder で書く。並びが変わらなければ送らない。
     * 同じ本文の行どうしでは並びで id が変わるので、動かしたタスクは新しい並びでの位置から引き、本文とサブ項目で確かめる
     */
    const applyOrder = async (s, idx, order) => {
      if (isIdentity(order)) return false;
      const tasks = idx.map((i) => s.tasks[i]);
      const at = idx.map((i) => order.indexOf(i));
      const multi = tasks.length > 1;
      moving = true;
      try {
        const next = await run(
          () => api.post('/api/task/reorder', { date: s.note.date, blocks: s.tasks.map(blockOf), order }),
          null,
          (n) => {
            const moved = new Map();
            tasks.forEach((t, k) => {
              const cand = n.tasks?.[at[k]];
              if (cand && sameBlock(cand, t)) moved.set(t.id, cand);
            });
            if (multi) {
              // 複数選択はそのまま、新しい id・行番号へ付け替える。詳細ペインの行も付け替える（slot は保つ）
              const es = tasks
                .map((t) => moved.get(t.id))
                .filter(Boolean)
                .map(pickEntry);
              setPicked(es.length > 1 ? es : []);
              setSelected((sel) => {
                const m = sel?.kind === 'task' ? moved.get(sel.id) : null;
                return m ? { ...sel, id: m.id, line: m.line } : sel;
              });
              return;
            }
            const task = tasks[0];
            const m = moved.get(task.id);
            if (!m) return;
            // 落としたタスクだけを選ぶ（複数選択は解除）。すでに選んでいたなら詳細ペインは作り直さない（slot を保つ）
            setPicked([]);
            anchorRef.current = m.id;
            setSelected((sel) =>
              sel?.kind === 'task' && sel.id === task.id
                ? { ...sel, id: m.id, line: m.line }
                : // 1 カラムでも詳細ペインへスクロールしない（続けて並べ替えられるよう、一覧に留まる）
                  { kind: 'task', id: m.id, line: m.line, slot: ++slotRef.current, noScroll: true },
            );
          },
        );
        return !!next;
      } finally {
        moving = false;
      }
    };
    /** ids のタスクを、元の相対順のまま 1 塊にして beforeId の行の前（null なら末尾）へ動かす（ドラッグ） */
    const reorder = async (ids, beforeId) => {
      const s = stateRef.current;
      if (!s?.note) return false;
      if (moving) {
        show('error', 'ほかの並べ替えを書き込み中のため、取り消しました', 4000);
        return false;
      }
      const idx = ids.map((id) => s.tasks.findIndex((t) => t.id === id));
      const before = beforeId === null ? null : s.tasks.findIndex((t) => t.id === beforeId);
      if (idx.length === 0 || idx.some((i) => i < 0) || before === -1) {
        show('error', '一覧が更新されたため、並べ替えを取り消しました', 4000);
        return false;
      }
      return applyOrder(s, idx, moveBlocksBefore(s.tasks.length, idx, before));
    };
    /** 複数選択の各ブロックを、選んでいない隣のブロックと入れ替えて 1 つずつ動かす（端に達した塊は止まる） */
    const step = async (direction) => {
      const s = stateRef.current;
      // ほかの書き込み中に送ると、古い blocks のまま 409 になるので受け付けない
      if (!idle() || moving || !s?.note) return false;
      const idx = selRef.current.picked.map((id) => s.tasks.findIndex((t) => t.id === id));
      if (idx.length === 0 || idx.some((i) => i < 0)) return false;
      return applyOrder(s, idx, stepBlocks(s.tasks.length, idx, direction));
    };
    const dragStart = createRowDrag({
      section: () => noteListRef.current,
      line: () => dropLineRef.current,
      list: () => listRef.current,
      header: () => headerRef.current,
      canStart: () => keyRef.current.movable && !busyRef.current && !moving,
      // 複数選択中に、その中の行を掴んだら選択中の全行を動かす。選択外の行なら掴んだ 1 行だけ
      idsFor: (task) => {
        const p = selRef.current.picked;
        return p.length > 1 && p.includes(task.id) ? p : [task.id];
      },
      setDragging: setDraggingIds,
      onDrop: (ids, beforeId) => void reorder(ids, beforeId),
    });
    const setStatus = (task, column) => {
      if (task.status === column.status || !idle()) return false;
      // 期限別の表示では、チェックで完了にしたときと同じく元のグループに残す
      if (column.status === 'x') setKeptDone((prev) => (prev.has(task.id) ? prev : new Set(prev).add(task.id)));
      return run(
        () => api.post('/api/task/status', { ...target(task), status: column.status }),
        `「${column.label}」にしました`,
      );
    };
    const cardDragStart = createCardDrag({
      board: () => boardRef.current,
      list: () => listRef.current,
      ghost: () => ghostRef.current,
      canStart: () => !busyRef.current && writing === 0 && !moving,
      setDragging: setDraggingIds,
      onDrop: (grabbed, columnId) => {
        // ドラッグ中に一覧が変わっていることがあるので、離した時点の一覧で引き直す
        const task = findGrabbed(grabbed, stateRef.current?.tasks ?? []);
        if (!task) {
          show('error', '一覧が更新されたため、移動を取り消しました', 4000);
          return;
        }
        if (columnOf(task.status)?.id === columnId) return;
        void setStatus(
          task,
          COLUMNS.find((c) => c.id === columnId),
        );
      },
    });
    const lineOf = (id) => stateRef.current?.tasks.find((x) => x.id === id)?.line ?? -1;
    const focus = (id) => setSelected({ kind: 'task', id, line: lineOf(id), slot: ++slotRef.current });
    /** ids（今の一覧の id）を複数選択にする。2 件未満なら複数選択なし */
    const pickIds = (ids) => {
      const tasks = stateRef.current?.tasks ?? [];
      const es = ids
        .map((id) => tasks.find((t) => t.id === id))
        .filter(Boolean)
        .map(pickEntry);
      setPicked(es.length > 1 ? es : []);
    };
    // タグ・本文の書き換えで id と全文が変わった行は、行番号で新しいタスクへ付け替える（行番号は変わらない）
    const remapPicked = (n) => {
      setPicked((p) => {
        if (p.length === 0) return p;
        const es = p
          .map((e) => n.tasks?.find((t) => t.line === e.line))
          .filter(Boolean)
          .map(pickEntry);
        return es.length > 1 ? es : [];
      });
    };
    return {
      reorder,
      dragStart,
      cardDragStart,
      setStatus,
      filterTag: (tag) => setQuery(`#${tag}`),
      filterEpic: (name) => setEpicFilter((prev) => (prev === name ? null : name)),
      // エピックを付ける・変える・外す（空なら外す）。照合キーは変わらないので、行の id は変わらない
      setEpic: (task, epic) =>
        idle() &&
        run(
          () => api.post('/api/task/epic', { ...target(task), epic }),
          epic ? 'エピックを設定しました' : 'エピックを外しました',
        ),
      /**
       * 行のクリック。普通のクリックはその 1 行だけ（複数選択は解除）、Ctrl（⌘）+クリックは選択に足す・外す、
       * Shift+クリックはアンカーからクリックした行までを表示順で選ぶ。詳細ペインには最後にクリックした行を出す
       */
      select: (id, e) => {
        const { picked: cur, visible, primaryId } = selRef.current;
        if (e?.shiftKey) {
          // アンカーが一覧に無い（編集・並べ替えで id が変わった）ときは、詳細ペインの行を起点にする
          const anchor = visible.includes(anchorRef.current) ? anchorRef.current : primaryId;
          pickIds(rangeIds(visible, anchor, id));
          focus(id);
          return;
        }
        anchorRef.current = id;
        if (e?.ctrlKey || e?.metaKey) {
          if (!cur.includes(id)) {
            pickIds([...cur, id]);
            focus(id);
            return;
          }
          const rest = cur.filter((x) => x !== id);
          pickIds(rest);
          // 詳細ペインの行を外したら、残りの最後の行を出す。何も残らなければ選択なし
          if (rest.length === 0) setSelected(null);
          else if (primaryId === id) focus(rest[rest.length - 1]);
          return;
        }
        setPicked([]);
        focus(id);
      },
      clearPick: () => setPicked([]),
      // エピックの詳細を開く。一覧の上に重ねて開いているとき（狭い列）は、詳細が見えるようにエピック一覧を閉じる
      selectEpic: (name) => {
        setPicked([]);
        setSelected({ kind: 'epic', id: name, line: -1, slot: ++slotRef.current });
        // 重ねて開いていたら（狭い列）、詳細が見えるよう閉じる。広い列の開閉（覚えている方）は変えない
        if (narrowRef.current) {
          overlayReturnFocus.current = false;
          setEpicOverlay(false);
        }
      },
      // 左のエピック一覧の絞り込みボタン。重ねて開いているとき（狭い列）は、絞り込んだ一覧が見えるよう閉じる
      filterEpicFromSide: (name) => {
        setEpicFilter((prev) => (prev === name ? null : name));
        if (narrowRef.current) {
          overlayReturnFocus.current = false;
          setEpicOverlay(false);
        }
      },
      selectOrphan: (id) => {
        setPicked([]);
        setSelected({ kind: 'orphan', id, line: -1, slot: ++slotRef.current });
      },
      toggle: (task) => {
        if (!idle()) return false;
        if (!task.checked) setKeptDone((prev) => (prev.has(task.id) ? prev : new Set(prev).add(task.id)));
        return run(
          () => api.post('/api/task/toggle', { ...target(task), checked: !task.checked }),
          task.checked ? '未完了に戻しました' : '完了にしました',
        );
      },
      // 詳細の「削除」・行の削除ボタン・1 件選択中の Delete キー
      remove: async (task) => {
        if (!idle()) return false;
        const extra = task.children.length ? `\n（サブ項目 ${task.children.length} 行も一緒に消えます）` : '';
        if (!window.confirm(`このタスクをノートから削除しますか？${extra}\n\n${task.body}`)) return false;
        // 行の削除ボタンでは、詳細ペインに出ている行とは別の行を消すことがある。消した後の選択は、消す前の一覧の中の位置で引き直す
        // （消えた行数はサブ項目の間の空行も含めてサーバーが決めるので、画面では行番号を詰めない。taskAfterRemove）
        const before = stateRef.current?.tasks ?? [];
        const next = await run(
          () => api.post('/api/task/delete', { ...target(task), children: task.children }),
          '削除しました',
          (n) => {
            // 消したタスクを選んでいたら選択を外す（同じ行番号の別タスクへ選択が移らないように）。
            // 別のタスクを選んでいたら、消した後の同じタスクへ付け替える（slot は保ち、詳細ペインは作り直さない）
            const after = n.tasks ?? [];
            setSelected((sel) => {
              if (sel?.kind !== 'task') return sel;
              const old = before.find((t) => t.id === sel.id) ?? before.find((t) => t.line === sel.line);
              const m = old ? taskAfterRemove(old, task.line, before, after) : undefined;
              return m ? { ...sel, id: m.id, line: m.line } : null;
            });
            // 複数選択は、消したタスクを外して付け替える（前にある同じ本文の行を消すと、後ろの id の番号がずれる）
            setPicked((p) => {
              if (p.length === 0) return p;
              const es = pickedAfterRemove(p, task.line, before, after);
              return es.length > 1 ? es : [];
            });
          },
        );
        return !!next;
      },
      /**
       * 選択中のタスクを削除する（「N 件選択中」の「削除」と Delete キー）。
       * 対象は選択中のうち、画面に見えている行（selRef の visible。検索や件数の絞り込みで隠れている行は除く）にあるもの。0 件なら何もしない。
       * 隠れている選択が無く 1 件なら詳細の「削除」と同じ。それ以外はまとめて削除し、確認は 1 回で、消した後は複数選択と詳細ペインの選択を外す
       */
      removePicked: async () => {
        if (!idle()) return false;
        const s = stateRef.current;
        if (!s?.note) return false;
        const ids = new Set(selRef.current.picked);
        const shown = new Set(selRef.current.visible);
        // ノートの順に並べる（確認の一覧もノートの順）
        const inList = s.tasks.filter((t) => ids.has(t.id));
        const tasks = inList.filter((t) => shown.has(t.id));
        const hidden = inList.length - tasks.length;
        if (tasks.length === 0) return false;
        if (tasks.length === 1 && hidden === 0) return actions.remove(tasks[0]);
        const SHOW = 5;
        const list = tasks.slice(0, SHOW).map((t) => `・${t.body}`);
        if (tasks.length > SHOW) list.push(`ほか ${tasks.length - SHOW} 件`);
        const childCount = tasks.reduce((n, t) => n + t.children.length, 0);
        const extra = [
          childCount ? `\n（サブ項目 計 ${childCount} 行も一緒に消えます）` : '',
          hidden ? `\n（絞り込みで隠れている ${hidden} 件は削除しません）` : '',
        ].join('');
        if (
          !window.confirm(`選択中の ${tasks.length} 件のタスクをノートから削除しますか？${extra}\n\n${list.join('\n')}`)
        )
          return false;
        const next = await run(
          () => api.post('/api/task/delete-many', { date: s.note.date, blocks: tasks.map(blockOf) }),
          `${tasks.length} 件削除しました`,
          () => {
            setPicked([]);
            setSelected(null);
          },
        );
        return !!next;
      },
      setDue: (task, due) =>
        idle() &&
        run(
          () => api.post('/api/task/due', { ...target(task), due }),
          due ? '期限を設定しました' : '期限を削除しました',
        ),
      // タグを足す・外す。タグは照合キーに入るので、その行と、同じキーの後ろの行の id が変わる。
      // 行番号は変わらないので、選んでいる行は行番号で新しい id へ付け替える（slot は保つ）。開いている入力欄も新しい全文に付け替える
      editTags: async (task, add, remove) => {
        if (!idle()) return false;
        const next = await run(
          () => api.post('/api/task/tags', { ...target(task), add, remove }),
          add.length ? 'タグを追加しました' : 'タグを外しました',
          (n) => {
            const byLine = (line) => n.tasks?.find((t) => t.line === line);
            remapPicked(n);
            setSelected((s) => {
              const moved = s?.kind === 'task' ? byLine(s.line) : null;
              return moved && moved.id !== s.id ? { ...s, id: moved.id } : s;
            });
            const edited = byLine(task.line);
            setTagLine((p) => (p && p.line === task.line && edited ? { line: edited.line, raw: edited.raw } : p));
          },
        );
        return !!next;
      },
      /** 表示中のノートで使われているタグ（多い順、同数なら名前順） */
      noteTags: () => {
        const count = new Map();
        for (const t of stateRef.current?.tasks ?? []) for (const x of t.tags) count.set(x, (count.get(x) ?? 0) + 1);
        return [...count.keys()].sort((a, b) => count.get(b) - count.get(a) || a.localeCompare(b));
      },
      toggleTags: (task) => setTagLine((cur) => (tagOpenFor(task, cur) ? null : { line: task.line, raw: task.raw })),
      closeTags: () => setTagLine(null),
      editBody: async (task, body) => {
        const next = await run(
          () => api.post('/api/task/body', { ...target(task), body }),
          '本文を更新しました',
          (n) => {
            // 本文が変わると id（キー）も変わるので、同じ行の新しい id へ選択を付け替える（slot は保つ）
            const moved = n.tasks?.find((t) => t.line === task.line);
            remapPicked(n);
            if (moved) setSelected((s) => (s ? { ...s, id: moved.id, line: moved.line } : s));
          },
        );
        return !!next;
      },
      add: async (body, due, epic = null) => {
        const next = await run(
          () => api.post('/api/task/add', { date: stateRef.current.note.date, body, due, epic }),
          '追加しました',
        );
        return !!next;
      },
      // 対象の行に ID が無ければ、サーバーが保存と同時に付ける（task は行の特定用）。
      // origin（編集の元にした版）の updated を expectedUpdated で送り、読んだ後に書き換えられていれば 409 にする。
      // 編集を始めたときにコンテキストが無かったら key で送る（その後にほかから作られていればサーバーが 409 にする）
      saveContext: (task, context, body, okText = null, origin = null, hooks = null) => {
        const find = (s) => {
          const t =
            (task.taskId && s.tasks?.find((x) => x.taskId === task.taskId)) || s.tasks?.find((x) => x.key === task.key);
          return t?.contextId ? (s.contexts?.[t.contextId] ?? null) : null;
        };
        // 送り直し（retry）では行を指定しない（読んだ後に行へ ID が付いていると、古い行の全文で 409 になる）
        const send = (f) =>
          api.post(
            '/api/context',
            f.id
              ? { id: f.id, body, expectedUpdated: f.updated, ...(f.retry ? {} : { task: target(task) }) }
              : { key: task.key, body, task: target(task) },
          );
        return saveLocked(send, origin ?? versionOf(context), find, okText, hooks);
      },
      assignIds: async () => {
        const s = stateRef.current;
        if (!s?.note) return false;
        const next = await run(
          () => api.post('/api/task/assign-ids', { date: s.note.date, blocks: s.tasks.map(blockOf) }),
          'ID を振りました',
        );
        return !!next;
      },
      // 隣のタスクのブロックと入れ替える。行番号が変わるので、応答の状態から同じタスクを探して選択を付け替える
      move: async (task, direction) => {
        const s = stateRef.current;
        if (moving || !s?.note) return false;
        const idx = s.tasks.findIndex((t) => t.id === task.id);
        const neighbor = s.tasks[direction === 'up' ? idx - 1 : idx + 1];
        if (idx < 0 || !neighbor) return false;
        moving = true;
        try {
          const next = await run(
            () =>
              api.post('/api/task/move', {
                date: s.note.date,
                direction,
                task: blockOf(task),
                neighbor: blockOf(neighbor),
              }),
            null,
            (n) => {
              const same = (t) => t.raw === task.raw && t.children.join('\n') === task.children.join('\n');
              const moved =
                n.tasks?.find((t) => t.id === task.id && same(t)) ??
                n.tasks
                  ?.filter(same)
                  .sort((a, b) => Math.abs(a.line - neighbor.line) - Math.abs(b.line - neighbor.line))[0];
              if (moved) setSelected((sel) => (sel ? { ...sel, id: moved.id, line: moved.line } : sel));
            },
          );
          return !!next;
        } finally {
          moving = false;
        }
      },
      // Alt+↑↓。複数選択中は選択中の各ブロックを 1 つずつ動かす（1 回の reorder）。端で動けないときは何もしない
      moveSel: (task, direction) =>
        selRef.current.picked.length > 1 ? step(direction) : actions.move(task, direction),
      // Claude Code のセッションを紐づける。on は { task } か { epic }。cwd はサーバーがトランスクリプトから補う
      addSession: async (on, sessionId, note) => {
        const s = stateRef.current;
        const t = on.task ? target(on.task) : { epic: on.epic, createEpic: true };
        const next = await run(
          () =>
            api.post('/api/context/session', {
              target: t,
              sessionId,
              note: note.trim() || null,
              date: s?.today ?? s?.note?.date,
            }),
          'セッションを紐づけました',
        );
        return !!next;
      },
      removeSession: async (kind, context, session) => {
        if (!context) return false;
        if (
          !window.confirm(
            `このセッションの紐づけを外しますか？\n\n${session.id}${session.note ? `\n${session.note}` : ''}`,
          )
        )
          return false;
        const next = await run(
          () => api.post('/api/context/session/delete', { kind, id: context.id, sessionId: session.id }),
          'セッションの紐づけを外しました',
        );
        return !!next;
      },
      // タスク ID だけをクリップボードに入れる（Claude Code の task-pickup スキルに渡す）
      copyTaskId: async (taskId) => {
        try {
          await navigator.clipboard.writeText(taskId);
          show('ok', 'タスク ID をコピーしました', 2500);
        } catch {
          show('error', 'クリップボードにコピーできませんでした');
        }
      },
      // セッション ID だけをクリップボードに入れる（`claude --resume` に貼る）
      copySession: async (session) => {
        try {
          await navigator.clipboard.writeText(session.id);
          show('ok', 'セッション ID をコピーしました', 2500);
        } catch {
          show('error', 'クリップボードにコピーできませんでした');
        }
      },
      addLog: async (task, context, date, text) => {
        const next = await run(
          () =>
            api.post(
              '/api/context/log',
              context
                ? { id: context.id, date, text, task: target(task) }
                : { key: task.key, date, text, task: target(task) },
            ),
          '作業ログを記録しました',
        );
        return !!next;
      },
      removeLog: async (context, entry) => {
        if (!context) return false;
        if (!window.confirm(`この作業ログを削除しますか？\n\n${entry.date} ${entry.text}`)) return false;
        const next = await run(
          () => api.post('/api/context/log/delete', { id: context.id, logId: entry.id }),
          '作業ログを削除しました',
        );
        return !!next;
      },
      // エピックの背景・目的。コンテキストがまだ無ければサーバーが作る（id はほかの名前のものを上書きしないための確認）
      // origin（編集の元にした版）の updated を expectedUpdated で送る。編集を始めたときにコンテキストが無かったときは、
      // サーバーが名前で引いて上書きするので、送る前に読み直してほかから作られていないか確かめる（作られていれば 409 として扱う）
      saveEpicContext: (name, context, body, okText = null, origin = null, hooks = null) => {
        const find = (s) => s.epicContexts?.find((x) => x.name === name) ?? null;
        const send = async (f) => {
          if (!f.id && find(await api.state(-1)))
            throw new ApiError(409, 'エピックの背景・目的が読んだ後に作られています。');
          return await api.post(
            '/api/epic/context',
            f.id ? { name, id: f.id, body, expectedUpdated: f.updated } : { name, id: '', body },
          );
        };
        return saveLocked(send, origin ?? versionOf(context), find, okText, hooks);
      },
      addEpicLog: async (name, context, date, text) => {
        const next = await run(
          () => api.post('/api/epic/log', { name, id: context?.id ?? '', date, text }),
          '作業ログを記録しました',
        );
        return !!next;
      },
      removeEpicLog: async (context, entry) => {
        if (!context) return false;
        if (!window.confirm(`この作業ログを削除しますか？\n\n${entry.date} ${entry.text}`)) return false;
        const next = await run(
          () => api.post('/api/epic/log/delete', { id: context.id, logId: entry.id }),
          '作業ログを削除しました',
        );
        return !!next;
      },
      /**
       * エピックの名前を変える（表示中のノートの行を書き換える）。詳細の選択と一覧の絞り込みを新しい名前に付け替える
       */
      renameEpic: async (from, to) => {
        const s = stateRef.current;
        if (!s?.note || !idle()) return false;
        const count = s.tasks.filter((t) => t.epic === from).length;
        if (
          !window.confirm(
            `エピック「${from}」を「${to}」に変えますか？\n\n表示中のノート（${s.note.date}）の ${count} 行を書き換えます。過去のノートの行は前の名前のまま残り、進み具合では同じエピックとして数えます`,
          )
        )
          return false;
        const next = await run(
          () => api.post('/api/epic/rename', { name: from, to, date: s.note.date }),
          'エピックの名前を変えました',
          () => {
            setSelected((sel) => (sel?.kind === 'epic' && sel.id === from ? { ...sel, id: to } : sel));
            setEpicFilter((prev) => (prev === from ? to : prev));
          },
        );
        return !!next;
      },
      discard: async (orphan) => {
        if (
          !window.confirm(
            `このコンテキストを破棄しますか？\n一覧から消えます（ファイルは残り、同じ本文の Todo が戻れば再び紐付きます）\n\n${orphan.task}`,
          )
        )
          return false;
        const next = await run(
          () => api.post('/api/context/discard', { id: orphan.id }),
          '破棄しました',
          () => setSelected(null),
        );
        return !!next;
      },
      rebind: async (id, taskId) => {
        const task = stateRef.current.tasks.find((t) => t.id === taskId);
        if (!task) return;
        await run(
          () => api.post('/api/context/rebind', { id, taskId }),
          '紐付けました',
          () => {
            setPicked([]);
            setSelected({ kind: 'task', id: taskId, line: task.line, slot: ++slotRef.current });
          },
        );
      },
    };
  }, []);

  const filtered = useMemo(() => {
    if (!state) return [];
    const q = query.trim().toLowerCase();
    if (!q && dueFilter.length === 0 && !epicFilter && addedDays === null) return state.tasks;
    return state.tasks.filter(
      (t) =>
        (!epicFilter || t.epic === epicFilter) &&
        // 追加日がまだ届いていないあいだは絞り込まない（一覧を空にしない）。届いた一覧に無い行は、取り直す前に追加したばかりの行なので今日の追加として扱う
        (addedDays === null ||
          !added ||
          addedWithin(added[t.id] ?? { addedDate: state.today }, state.today, addedDays)) &&
        (dueFilter.length === 0 || matchesAnyDueFilter(t, dueFilter, state.today)) &&
        (!q || [t.body, ...t.children, ...t.tags.map((x) => `#${x}`)].some((s) => s.toLowerCase().includes(q))),
    );
  }, [state?.tasks, state?.today, query, dueFilter, epicFilter, added, addedDays]);

  const epicContextByName = useMemo(
    () => new Map((state?.epicContexts ?? []).map((c) => [c.name, c])),
    [state?.epicContexts],
  );
  const epicSummaries = useMemo(() => new Map((epics ?? []).map((e) => [e.name, e])), [epics]);
  // エピック別の表示のグループ。並びは、未完了の一番近い期限が早い順 → 名前順。エピックなしは最後。グループの中はノートの行順
  const epicGroups = useMemo(() => {
    if (view !== 'epic') return [];
    const by = new Map();
    for (const t of filtered) {
      const k = t.epic ?? '';
      if (!by.has(k)) by.set(k, []);
      by.get(k).push(t);
    }
    const nextDue = (name, tasks) => {
      const local =
        tasks
          .filter((t) => !t.checked && t.due && /^\d{4}-\d{2}-\d{2}$/.test(t.due))
          .map((t) => t.due)
          .sort()[0] ?? null;
      const remote = epicSummaries.get(name)?.nextDue ?? null;
      return [local, remote].filter(Boolean).sort()[0] ?? '9999-99-99';
    };
    return [...by.entries()]
      .filter(([k]) => k !== '')
      .map(([name, tasks]) => ({ name, tasks, sortDue: nextDue(name, tasks) }))
      .sort((a, b) => (a.sortDue < b.sortDue ? -1 : a.sortDue > b.sortDue ? 1 : a.name.localeCompare(b.name, 'ja')))
      .concat(by.has('') ? [{ name: null, tasks: by.get('') }] : []);
  }, [view, filtered, epicSummaries]);
  // 詳細ペインのエピックの入力候補（今のノートのエピックと、過去のノートで数えたエピック）
  const epicNames = useMemo(
    () =>
      [
        ...new Set([...(state?.tasks ?? []).map((t) => t.epic).filter(Boolean), ...(epics ?? []).map((e) => e.name)]),
      ].sort((a, b) => a.localeCompare(b, 'ja')),
    [state?.tasks, epics],
  );

  const grouped = useMemo(() => {
    const g = { overdue: [], week: [], later: [], none: [], done: [] };
    for (const t of filtered) (t.checked && !keptDone.has(t.id) ? g.done : g[t.group]).push(t);
    // 今週は期限の近い順に並べる（同じ期限はノートの順のまま。sort は安定）
    g.week.sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : 0));
    return g;
  }, [filtered, keptDone]);

  // カレンダー表示。日のタスクはノートの行順。期限なしは期限別と同じく、完了したものを除く（この画面で完了にしたものは残す）
  const today = state?.today;
  const calMonth = calMonthPick ?? (today ? monthOf(today) : null);
  // 開いたまま月が変わると、選んだ日がマス目の外になることがある。そのときは既定の日に戻す
  const calDay =
    calDayPick && calMonth && calendarDates(calMonth).includes(calDayPick)
      ? calDayPick
      : today
        ? defaultDay(calMonth, today)
        : null;
  const calendar = useMemo(
    () => (view === 'calendar' && today ? buildCalendar(filtered, calMonth, today) : null),
    [view, filtered, calMonth, today],
  );
  const calDayInfo = calendar?.days.find((d) => d.date === calDay);
  const calDayTasks = calDayInfo?.tasks ?? [];
  const calUndated = calendar?.undated.filter((t) => !t.checked || keptDone.has(t.id)) ?? [];
  const kanban = useMemo(() => (view === 'kanban' ? kanbanColumns(filtered) : []), [view, filtered]);

  // Obsidian 側で本文が変わって id が変わったときは、同じ行のタスクを選んだままにする
  const selectedTask =
    selected?.kind === 'task'
      ? (state?.tasks.find((t) => t.id === selected.id) ?? state?.tasks.find((t) => t.line === selected.line) ?? null)
      : null;
  useEffect(() => {
    if (selectedTask && selected && (selectedTask.id !== selected.id || selectedTask.line !== selected.line)) {
      setSelected((s) => ({ ...s, id: selectedTask.id, line: selectedTask.line }));
    }
  }, [selectedTask?.id, selectedTask?.line]);
  // 一覧が更新されたら（ポーリングでの外部の書き換えなど）複数選択を引き直す。同じ id・同じ行か、全文が一意なものだけ残し、
  // どれを指すか決められないもの（同じ本文の行が複数あり、行番号もずれた）と消えたものは外す。変わらなければ同じ配列のまま
  useEffect(() => {
    if (!state || picked.length === 0) return;
    const next = resolvePicked(picked, state.tasks);
    if (next !== picked) setPicked(next.length > 1 ? next : []);
  }, [state?.tasks, picked]);
  // 選んでいる行（複数選択が無ければ詳細ペインの 1 行）。行には boolean で渡す（行は Pure なので Set は渡さない）
  const multi = picked.length > 1;
  const multiIds = useMemo(() => picked.map((e) => e.id), [picked]);
  const pickedIds = multi ? multiIds : selectedTask ? [selectedTask.id] : [];
  const pickedSet = useMemo(() => new Set(pickedIds), [multi ? multiIds : selectedTask?.id]);
  const draggingSet = useMemo(() => new Set(draggingIds ?? []), [draggingIds]);
  // Shift+クリックの範囲に使う表示順（期限別では各グループの順、完了は最後。カレンダーではマス目の下に出している行、カンバンでは左の列から）
  const visible =
    view === 'note'
      ? filtered
      : view === 'epic'
        ? epicGroups.flatMap((g) => g.tasks)
        : view === 'calendar'
          ? [...calDayTasks, ...calUndated]
          : view === 'kanban'
            ? kanban.flatMap((c) => c.tasks)
            : [...GROUPS.flatMap((g) => grouped[g.id]), ...grouped.done];
  selRef.current = { picked: pickedIds, visible: visible.map((t) => t.id), primaryId: selectedTask?.id ?? null };
  // 並べ替えはノート順の表示で、検索欄が空で件数の絞り込みも無いときだけ
  const movable =
    view === 'note' &&
    query.trim() === '' &&
    dueFilter.length === 0 &&
    !epicFilter &&
    addedDays === null &&
    !!state?.note;
  // 別のタスクを選んだら詳細ペインの中を先頭に戻す。1 カラム（スマホ幅）では詳細ペインまでスクロールする
  const detailRef = useRef(null);
  useEffect(() => {
    const el = detailRef.current;
    if (!selected || !el) return;
    el.scrollTop = 0;
    if (
      !selected.noScroll &&
      window.matchMedia('(max-width: 860px)').matches &&
      !window.matchMedia(PORTRAIT_MQ).matches
    )
      el.scrollIntoView({ block: 'start' });
  }, [selected?.slot]);
  // エピックの詳細から開いたタスクの詳細。エピックの詳細を裏に残したまま上に重ねる（閉じるとスクロール位置・書きかけの背景・目的ごと戻る）。
  // 開いたときのエピックの詳細（selected の slot）に結びつけ、別のものを選んだら出さない
  const [peek, setPeek] = useState(null);
  const epicSlot = selected?.kind === 'epic' ? selected.slot : null;
  const peekOpen = !!peek && epicSlot !== null && peek.epicSlot === epicSlot;
  const peekOpenRef = useRef(false);
  peekOpenRef.current = peekOpen;
  // 開く前のスクロール位置（2 カラムは詳細ペインの中、1 カラムはページ）。閉じたときに戻す
  const peekScroll = useRef(null);
  const openPeek = useCallback(
    (p) => {
      // 押したボタンは裏に隠れるので、閉じたときにフォーカスを戻せるよう覚えておく
      peekScroll.current = {
        pane: detailRef.current?.scrollTop ?? 0,
        win: window.scrollY,
        focus: document.activeElement,
      };
      setPeek({ ...p, epicSlot, slot: ++slotRef.current });
    },
    [epicSlot],
  );
  const closePeek = useCallback(() => setPeek(null), []);
  const peekPrev = useRef({ open: false, epicSlot: null });
  useLayoutEffect(() => {
    const el = detailRef.current;
    const prev = peekPrev.current;
    peekPrev.current = { open: peekOpen, epicSlot };
    if (!el) return;
    if (peekOpen) {
      // 重ねた詳細は先頭から見せる。1 カラムでペインの先頭が画面より上にあれば、そこまで戻す
      el.scrollTop = 0;
      if (el.getBoundingClientRect().top < 0) el.scrollIntoView({ block: 'start' });
    } else if (prev.open && prev.epicSlot === epicSlot && peekScroll.current) {
      el.scrollTop = peekScroll.current.pane;
      window.scrollTo(window.scrollX, peekScroll.current.win);
      const f = peekScroll.current.focus;
      if (f?.isConnected && f !== document.body) f.focus({ preventScroll: true });
      peekScroll.current = null;
    }
  }, [peekOpen, peekOpen ? peek.slot : null]);
  // 重ねたタスク（表示中のノートの行）。本文を直して id が変わったときは、行の ID（[id:: ]）が同じタスクを出し続ける
  // （行番号では探さない。上の行の増減で、同じエピックの別のタスクを拾ってしまうため）
  const peekTask =
    peekOpen && peek.kind === 'task'
      ? (state?.tasks.find((t) => t.id === peek.id) ??
        (peek.taskId ? state?.tasks.find((t) => t.taskId === peek.taskId) : null) ??
        null)
      : null;
  // 重ねた詳細の「エピックを見る」で同じエピックを選んだら、作り直さずに重ねた層を閉じる（裏のエピックの詳細をそのまま見せる）
  const peekEpicId = peekOpen ? selected.id : null;
  const peekActions = useMemo(
    () =>
      peekEpicId === null
        ? actions
        : { ...actions, selectEpic: (n) => (n === peekEpicId ? setPeek(null) : actions.selectEpic(n)) },
    [actions, peekEpicId],
  );
  const peekHistoryId =
    peekTask?.taskId && state.tasks.find((t) => t.taskId === peekTask.taskId) === peekTask ? peekTask.taskId : null;
  // 一覧のスクロール位置を、縦横の切り替えで引き継ぐ（横長では window、縦長では一覧ペインがスクロールする）。
  // 切り替えの直後はレイアウトが先に変わって位置が 0 に丸められるので、今の向きでスクロールする側の値だけを覚えておく
  const listScrollRef = useRef(0);
  useEffect(() => {
    const el = listRef.current;
    const mq = window.matchMedia(PORTRAIT_MQ);
    const onWin = () => {
      if (!mq.matches) listScrollRef.current = window.scrollY;
    };
    const onList = () => {
      if (mq.matches) listScrollRef.current = el.scrollTop;
    };
    window.addEventListener('scroll', onWin, { passive: true });
    el?.addEventListener('scroll', onList, { passive: true });
    return () => {
      window.removeEventListener('scroll', onWin);
      el?.removeEventListener('scroll', onList);
    };
  }, []);
  const firstOrientRef = useRef(true);
  useEffect(() => {
    if (firstOrientRef.current) {
      firstOrientRef.current = false;
      return;
    }
    const y = listScrollRef.current;
    if (portrait) {
      if (listRef.current) listRef.current.scrollTop = y;
    } else window.scrollTo(0, y);
  }, [portrait]);
  const keyRef = useRef(null);
  keyRef.current = { movable, task: selectedTask };
  // 選択中の行で Alt+↑ / Alt+↓。入力欄にフォーカスがあるときは何もしない
  useEffect(() => {
    const onKey = (e) => {
      if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
      if (e.target.closest?.('input, textarea, select, [contenteditable="true"]')) return;
      const { movable: ok, task } = keyRef.current;
      if (!ok || !task) return;
      e.preventDefault();
      actions.moveSel(task, e.key === 'ArrowUp' ? 'up' : 'down');
    };
    // Esc で複数選択を解除する（詳細ペインの 1 行は残す）。入力欄の Esc（期限・タグ・検索）とドラッグの取り消しには譲る
    const onEsc = (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (e.target.closest?.('input, textarea, select, [contenteditable="true"]')) return;
      // 重ねて開いたエピック一覧があれば、まずそれを閉じる（フォーカスは ◆ に戻る）
      if (overlayOpenRef.current) {
        setEpicOverlay(false);
        return;
      }
      // エピックの詳細に重ねたタスクの詳細があれば、閉じてエピックの詳細に戻る
      if (peekOpenRef.current) {
        setPeek(null);
        return;
      }
      if (selRef.current.picked.length > 1) setPicked([]);
    };
    // Delete（Mac は Backspace も）で選択中のタスクを削除する（確認あり。対象は見えている行だけ）。
    // Mac 以外の Backspace、入力欄・textarea・contenteditable にフォーカスがあるとき、修飾キー付き、押しっぱなしの繰り返しは無視する
    const onDelete = (e) => {
      if ((e.key !== 'Delete' && !(IS_MAC && e.key === 'Backspace')) || e.defaultPrevented || e.repeat) return;
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.isComposing) return;
      if (e.target.isContentEditable || e.target.closest?.('input, textarea, select, [contenteditable="true"]')) return;
      if (selRef.current.picked.length === 0) return;
      e.preventDefault();
      actions.removePicked();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('keydown', onEsc);
    window.addEventListener('keydown', onDelete);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keydown', onEsc);
      window.removeEventListener('keydown', onDelete);
    };
  }, []);
  // 履歴を ID で遡るのは、その ID の先頭行のときだけ（同じ ID の 2 行目以降は本文の一致だけで遡る。ID だと先頭行を追ってしまう）
  const historyId =
    selectedTask?.taskId && state.tasks.find((t) => t.taskId === selectedTask.taskId) === selectedTask
      ? selectedTask.taskId
      : null;
  const selectedOrphan = selected?.kind === 'orphan' ? state?.orphans.find((o) => o.id === selected.id) : null;
  const note = state?.note;

  return html`<div>
    <header class="header" ref=${headerRef}>
      <div class="header-top">
        <h1>Task Board</h1>
        <div class="note-info" data-note-info>
          ${
            state === null
              ? '読み込み中…'
              : note
                ? html`表示中: <strong data-note-date>${note.date}</strong> のデイリーノート（${state.tasks.length} 件）
                    · <a href=${note.obsidianUrl}>Obsidian で開く</a>`
                : '表示できるデイリーノートがありません'
          }
        </div>
        <input
          class="search"
          type="search"
          placeholder="検索"
          aria-label="検索"
          value=${query}
          onInput=${(e) => setQuery(e.currentTarget.value)}
        />
      </div>
      <div class="statusbar">
        <${Notice} notice=${notice} onReload=${reload} onClose=${() => setNotice(null)} />
        <${SyncStatus} />
      </div>
    </header>
    <main
      class=${`main${listW.width !== null ? ' custom' : ''}`}
      style=${[
        listW.width !== null ? `--list-w: ${listW.width}px` : '',
        listRatio !== null ? `--list-r: ${listRatio}` : '',
      ]
        .filter(Boolean)
        .join('; ')}
      ref=${mainRef}
    >
      <div class=${`list-col${epicSideOpen ? ' epic-open' : ''}`} data-list-col ref=${colRef}>
        <${EpicSidebar}
          epics=${epics}
          error=${epicsError}
          open=${epicSideOpen}
          onToggle=${toggleEpicSide}
          selectedName=${selected?.kind === 'epic' ? selected.id : null}
          onPick=${actions.selectEpic}
          filterName=${epicFilter}
          onFilter=${actions.filterEpicFromSide}
        />
        <div class="panel list-panel" data-list ref=${listRef}>
          <${DueSummaryBar}
            tasks=${state?.tasks}
            today=${state?.today}
            done=${state?.done}
            filter=${dueFilter}
            onToggleFilter=${toggleDueFilterKey}
            added=${added}
            addedToday=${addedDays === 0}
            onToggleAddedToday=${toggleAddedToday}
          />
          <${AddForm} actions=${actions} disabled=${busy || !note} />
          <div class="view-switch" role="tablist" aria-label="一覧の表示">
            <button
              type="button"
              class=${`epic-toggle-inline${epicSideOpen ? ' active' : ''}`}
              data-epic-toggle
              aria-expanded=${epicSideOpen}
              aria-controls="epic-side-panel"
              title=${epicSideOpen ? 'エピック一覧を閉じる' : 'エピック一覧を開く'}
              onClick=${toggleEpicSide}
            >
              <span class="epic-mark" aria-hidden="true">◆</span>
            </button>
            ${VIEWS.map(
              (v) =>
                html`<button
                  key=${v.id}
                  type="button"
                  role="tab"
                  aria-selected=${view === v.id}
                  class=${view === v.id ? 'active' : ''}
                  data-view=${v.id}
                  onClick=${() => setView(v.id)}
                >
                  ${v.label}
                </button>`,
            )}
            <select
              class=${`added-filter${addedDays === null ? '' : ' active'}`}
              data-added-filter
              aria-label="追加日で絞り込む"
              title="追加日（そのタスクが初めてノートに現れた日）で絞り込む"
              value=${addedDays === null ? '' : String(addedDays)}
              onChange=${(e) => setAddedDays(e.currentTarget.value === '' ? null : Number(e.currentTarget.value))}
            >
              ${ADDED_WITHIN_OPTIONS.map((o) => html`<option key=${o.label} value=${o.days === null ? '' : String(o.days)}>${o.label}</option>`)}
            </select>
            <span class="epic-filter-slot">
              ${
                epicFilter
                  ? html`<button
                      type="button"
                      class="epic-filter"
                      data-epic-filter=${epicFilter}
                      title=${`エピック「${epicFilter}」で絞り込み中。押すと解除`}
                      onClick=${() => setEpicFilter(null)}
                    >
                      <span class="epic-mark" aria-hidden="true">◆</span><span class="epic-name">${epicFilter}</span
                      ><span class="epic-x" aria-hidden="true">×</span>
                    </button>`
                  : null
              }
            </span>
          </div>
          <${IdBar}
            missing=${state?.missingIds ?? 0}
            duplicateIds=${state?.duplicateIds}
            disabled=${busy || !note}
            onAssign=${actions.assignIds}
            pickCount=${picked.length}
            onClearPick=${actions.clearPick}
            onRemovePick=${actions.removePicked}
          />
          ${
            view === 'note'
              ? html`<section class="note-list" data-group="note" ref=${noteListRef}>
                  <div class="group-title"><span>ノート順</span><span>${filtered.length}</span></div>
                  <div class="drop-line" data-drop-line ref=${dropLineRef} aria-hidden="true"></div>
                  ${
                    filtered.length === 0
                      ? html`<div class="empty">なし</div>`
                      : filtered.map(
                          (t) =>
                            html`<${TaskRow}
                              key=${t.id}
                              task=${t}
                              today=${state.today}
                              selected=${pickedSet.has(t.id)}
                              actions=${actions}
                              movable=${movable}
                              dragging=${draggingSet.has(t.id)}
                              tagOpen=${tagOpenFor(t, tagLine)}
                              added=${addedDateOf(added, t.id, state.today)}
                              addedTruncated=${!!added?.[t.id]?.truncated}
                            />`,
                        )
                  }
                </section>`
              : null
          }
          ${
            view !== 'due'
              ? null
              : GROUPS.map(
                  (g) =>
                    html`<${Group}
                      key=${g.id}
                      title=${g.label}
                      cls=${g.id}
                      tasks=${grouped[g.id]}
                      state=${state ?? { contexts: {} }}
                      pickedSet=${pickedSet}
                      tagLine=${tagLine}
                      actions=${actions}
                      added=${added}
                    />`,
                )
          }
          ${
            view !== 'epic'
              ? null
              : epicGroups.length === 0
                ? html`<section data-group="epic"><div class="empty">なし</div></section>`
                : epicGroups.map(
                    (g) =>
                      html`<${EpicGroup}
                        key=${g.name ?? ''}
                        name=${g.name}
                        summary=${g.name ? (epicSummaries.get(g.name) ?? null) : null}
                        tasks=${g.tasks}
                        state=${state}
                        pickedSet=${pickedSet}
                        tagLine=${tagLine}
                        actions=${actions}
                        added=${added}
                      />`,
                  )
          }
          ${
            view !== 'due'
              ? null
              : html`<details class="group" data-group="done">
                  <summary>
                    <div class="group-title"><span>完了</span><span>${grouped.done.length}</span></div>
                  </summary>
                  ${grouped.done.map(
                    (t) =>
                      html`<${TaskRow}
                        key=${t.id}
                        task=${t}
                        today=${state.today}
                        selected=${pickedSet.has(t.id)}
                        actions=${actions}
                        tagOpen=${tagOpenFor(t, tagLine)}
                        added=${addedDateOf(added, t.id, state.today)}
                        addedTruncated=${!!added?.[t.id]?.truncated}
                      />`,
                  )}
                </details>`
          }
          ${
            calendar
              ? html`<${CalendarGrid}
                    calendar=${calendar}
                    month=${calMonth}
                    today=${state.today}
                    day=${calDay}
                    pickedSet=${pickedSet}
                    actions=${actions}
                    onMonth=${pickCalMonth}
                    onDay=${setCalDayPick}
                  />
                  <${Group}
                    key="cal-day"
                    title=${`${calDay}（${WEEKDAYS[calDayInfo.weekday]}）${calDayInfo.holiday ?? ''}`}
                    cls="picked-day"
                    tasks=${calDayTasks}
                    state=${state}
                    pickedSet=${pickedSet}
                    tagLine=${tagLine}
                    actions=${actions}
                    added=${added}
                  />
                  <${Group}
                    key="cal-none"
                    title="期限なし"
                    cls="none"
                    tasks=${calUndated}
                    state=${state}
                    pickedSet=${pickedSet}
                    tagLine=${tagLine}
                    actions=${actions}
                    added=${added}
                  />`
              : null
          }
          ${
            view !== 'kanban'
              ? null
              : html`<section class="kanban" data-group="kanban" ref=${boardRef}>
                  ${kanban.map(
                    (c) =>
                      html`<div key=${c.id} class="kcol" data-column=${c.id} role="group" aria-label=${c.label}>
                        <div class="kcol-title"><span>${c.label}</span><span data-count>${c.tasks.length}</span></div>
                        <div class="kcol-list">
                          ${c.tasks.map((t) => {
                            const date = addedDateOf(added, t.id, state.today);
                            return html`<${KanbanCard}
                              key=${t.id}
                              task=${t}
                              today=${state.today}
                              selected=${pickedSet.has(t.id)}
                              dragging=${draggingSet.has(t.id)}
                              addedToday=${date === state.today && !added?.[t.id]?.truncated}
                              actions=${actions}
                            />`;
                          })}
                        </div>
                      </div>`,
                  )}
                </section>`
          }
          <section data-group="orphans">
            <div class="group-title"><span>未紐付けのコンテキスト</span><span>${state?.orphans.length ?? 0}</span></div>
            ${
              (state?.orphans ?? []).length === 0
                ? html`<div class="empty">なし</div>`
                : state.orphans.map(
                    (o) =>
                      html`<${OrphanRow}
                        key=${o.id}
                        orphan=${o}
                        selected=${o.id === selectedOrphan?.id}
                        actions=${actions}
                      />`,
                  )
            }
          </section>
        </div>
      </div>
      ${
        portrait
          ? html`<${RowResizer}
              ratio=${listRatio}
              listRef=${colRef}
              onChange=${setListRatio}
              onCommit=${commitListRatio}
            />`
          : html`<${ColResizer}
              width=${listW.width}
              bounds=${listW.bounds}
              listRef=${colRef}
              onChange=${listW.setStored}
              onCommit=${commitListWidth}
            />`
      }
      <div class="panel detail" data-detail-pane ref=${detailRef}>
        ${
          selectedTask && note
            ? html`<${TaskDetail}
                key=${selected.slot}
                task=${selectedTask}
                historyId=${historyId}
                context=${selectedTask.contextId ? state.contexts[selectedTask.contextId] : null}
                note=${note}
                today=${state.today}
                actions=${actions}
                epicNames=${epicNames}
              />`
            : selected?.kind === 'epic'
              ? html`<div class="epic-under" style=${peekOpen ? 'display: none' : ''}>
                    <${EpicDetail}
                      key=${selected.slot}
                      name=${selected.id}
                      summary=${epicSummaries.get(selected.id) ?? null}
                      loaded=${epics !== null}
                      error=${epicsError}
                      tasks=${state?.tasks}
                      today=${state?.today}
                      version=${state?.version}
                      filtering=${epicFilter === selected.id}
                      context=${epicContextByName.get(selected.id) ?? null}
                      contexts=${state?.contexts}
                      actions=${actions}
                      addDisabled=${busy || !note}
                      onPeek=${openPeek}
                    />
                  </div>
                  ${
                    !peekOpen
                      ? null
                      : html`<${EpicPeek} epicName=${selected.id} onClose=${closePeek}>
                          ${
                            peek.kind === 'past'
                              ? html`<${PastTaskDetail}
                                  key=${peek.slot}
                                  taskId=${peek.taskId}
                                  body=${peek.body}
                                  doneDate=${peek.doneDate}
                                  actions=${actions}
                                />`
                              : peekTask && note
                                ? html`<${TaskDetail}
                                    key=${peek.slot}
                                    task=${peekTask}
                                    historyId=${peekHistoryId}
                                    context=${peekTask.contextId ? state.contexts[peekTask.contextId] : null}
                                    note=${note}
                                    today=${state.today}
                                    actions=${peekActions}
                                    epicNames=${epicNames}
                                  />`
                                : html`<div class="meta" data-peek-missing>
                                    このタスクは表示中のノートにありません（削除されたか、別の行に変わりました）
                                  </div>`
                          }
                        <//>`
                  }`
              : selectedOrphan
                ? html`<${OrphanDetail}
                    key=${selectedOrphan.id}
                    orphan=${selectedOrphan}
                    context=${state.contexts[selectedOrphan.id]}
                    tasks=${state.tasks}
                    actions=${actions}
                  />`
                : html`<div class="placeholder">
                    左の一覧からタスクを選ぶと、詳細とコンテキストが出ます。エピックはエピック一覧（一覧の左）から選べます。
                  </div>`
        }
      </div>
    </main>
    <div class="kanban-ghost" ref=${ghostRef} aria-hidden="true"></div>
  </div>`;
};

render(html`<${App} />`, document.getElementById('app'));
