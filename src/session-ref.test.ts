import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sessionIdFrom, shortSessionId, tildePath } from '../public/session.js';

const ID = '0f8e2c1a-3b4d-4e5f-8a9b-0c1d2e3f4a5b';

test('sessionIdFrom: UUID・トランスクリプトのパス・claude --resume から ID を取り出す', () => {
  assert.equal(sessionIdFrom(ID), ID);
  assert.equal(sessionIdFrom(`  ${ID.toUpperCase()}  `), ID);
  assert.equal(sessionIdFrom(`/home/u/.claude/projects/-home-u-work/${ID}.jsonl`), ID);
  assert.equal(sessionIdFrom(`cd '/home/u/work' && claude --resume ${ID}`), ID);
  // 複数あれば最後（パスの末尾のファイル名）
  assert.equal(sessionIdFrom(`/x/11111111-2222-4333-8444-555555555555/${ID}.jsonl`), ID);
  assert.equal(sessionIdFrom('claude --resume abc'), null);
  assert.equal(sessionIdFrom(''), null);
  assert.equal(sessionIdFrom(null), null);
});

test('shortSessionId / tildePath: 一覧の表示', () => {
  assert.equal(shortSessionId(ID), '0f8e2c1a');
  assert.equal(tildePath('/home/u/work'), '~/work');
  assert.equal(tildePath('/home/u'), '~');
  assert.equal(tildePath('/Users/u/x'), '~/x');
  assert.equal(tildePath('/opt/home/u'), '/opt/home/u');
  assert.equal(tildePath(''), '');
});
