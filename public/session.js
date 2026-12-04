// Claude Code のセッションの紐づけ（詳細の「セッション」欄）で使う純関数。
// 画面（app.js）と単体テスト（src/session-ref.test.ts）の両方から読む。ビルドなしでブラウザから読むので素の JS にし、型は隣の session.d.ts に書く

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/**
 * 入力からセッション ID（UUID・小文字）を取り出す。UUID そのもののほか、トランスクリプトのパス（`…/<ID>.jsonl`）や
 * `claude --resume <ID>` を貼ってもよい。UUID が複数あれば最後のもの（パスの末尾のファイル名）。無ければ null
 */
export const sessionIdFrom = (text) => {
  const all = typeof text === 'string' ? text.match(UUID_RE) : null;
  return all ? all[all.length - 1].toLowerCase() : null;
};

/** 一覧に出す短い ID（先頭 8 桁） */
export const shortSessionId = (id) => String(id ?? '').slice(0, 8);

/** ホームディレクトリの下のパスを `~` で始まる形にする（/home/<名前>・/Users/<名前>・/root） */
export const tildePath = (p) => String(p ?? '').replace(/^(?:\/home\/[^/]+|\/Users\/[^/]+|\/root)(?=\/|$)/, '~');
