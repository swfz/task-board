import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { E2E_DIR } from './paths.ts';

// 表示されるノートは「今日以前で ## Todo にブロックがある最新のノート」。fixtures では 2026-11-28（11-30 は Todo が空、2099-12-31 は未来）
const NOTE = join(E2E_DIR, 'vault/daily_note/2026-11-28.md');

const row = (page: Page, text: string) => page.locator('.row', { hasText: text });

test('一覧に fixtures のタスクが出る', async ({ page }) => {
  await page.goto('/');
  const list = page.locator('section[data-group="note"]');
  await expect(list.locator('.row', { hasText: '資料を作る（定例）' })).toBeVisible();
  await expect(list.locator('.row', { hasText: '週次レビューの準備' })).toBeVisible();
  await expect(list.locator('.row', { hasText: '小見出しの下のタスク' })).toBeVisible();
  // 完了済みも元の位置に取り消し線つきで出る
  await expect(list.locator('.row.done', { hasText: '植物に水をやる' })).toBeVisible();
  // ## Todo の外（## Habits）は出ない
  await expect(list.locator('.row', { hasText: '筋トレ' })).toHaveCount(0);
});

test('期限別の表示に切り替えられる', async ({ page }) => {
  await page.goto('/');
  await page.locator('button[data-view="due"]').click();
  await expect(page.locator('button[data-view="due"]')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('section[data-group="note"]')).toHaveCount(0);
  // 期限 2026-11-26 は今日より前なので期限切れ、期限の無いタスクは期限なしに入る
  await expect(page.locator('section[data-group="overdue"] .row', { hasText: '資料を作る（定例）' })).toBeVisible();
  await expect(page.locator('section[data-group="none"] .row', { hasText: '存在しないリンクのタスク' })).toBeVisible();
});

test('チェックで完了になり、ノートに [x] が書かれる', async ({ page }) => {
  expect(readFileSync(NOTE, 'utf-8')).toContain('- [ ] 買い物リストを作る #home');
  await page.goto('/');
  const target = row(page, '買い物リストを作る');
  await expect(target).not.toHaveClass(/\bdone\b/);

  await target.getByRole('checkbox', { name: '完了' }).click();

  await expect(target).toHaveClass(/\bdone\b/);
  await expect.poll(() => readFileSync(NOTE, 'utf-8')).toContain('- [x] 買い物リストを作る #home');
});
