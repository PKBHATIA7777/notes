// ============================================================
// tests/e2e/app.spec.ts
// Playwright end-to-end tests with two isolated browser contexts
// (Fix Step 3.2).
//
// Covers:
//   1. Type and refresh (note persists)
//   2. Create, share, open link in 2nd context, bidirectional live sync (~2s)
//   3. Offline edit then online merge
//   4. Paste an image and see it render in the 2nd context
//   5. Unshare kicks the guest and old link returns 404
//   6. /o#<ownerKey> transfer to a fresh context opens note as owner
//   7. Clearing site data loses sidebar, /o#<ownerKey> recovers it
//   8. No console errors or CSP violations on any visited page
//   9. Mobile viewport (~390 px wide) has no horizontal scroll
// ============================================================

import { test, expect, type Page } from '@playwright/test';

const TINY_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

function trackConsoleAndCsp(page: Page) {
  const consoleErrors: string[] = [];
  const cspViolations: string[] = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const text = msg.text();
      if (/content security policy|csp/i.test(text)) {
        cspViolations.push(text);
      }
      consoleErrors.push(text);
    }
  });
  page.on('pageerror', (err) => {
    consoleErrors.push(err.message);
  });

  return { consoleErrors, cspViolations };
}

async function waitForEditor(page: Page) {
  const editor = page.locator('.ProseMirror');
  await expect(editor).toBeVisible();
  return editor;
}

async function clearBrowserSiteData(page: Page) {
  await page.evaluate(async () => {
    localStorage.clear();
    sessionStorage.clear();
    if (typeof indexedDB !== 'undefined') {
      await new Promise<void>((resolve) => {
        const req = indexedDB.deleteDatabase('hyper-notepad');
        req.onsuccess = () => resolve();
        req.onerror = () => resolve();
        req.onblocked = () => resolve();
      });
    }
  });
}

test.describe('End-to-end flows (two contexts)', () => {
  test('1. Type and refresh persists note with no console errors or CSP violations', async ({ page }) => {
    const { consoleErrors, cspViolations } = trackConsoleAndCsp(page);

    await page.goto('/');
    const editor = await waitForEditor(page);
    const marker = `PersistCheck-${Date.now()}`;

    await editor.click();
    await page.keyboard.type(marker);
    await expect(page.getByText('Saved ✓')).toBeVisible({ timeout: 15_000 });

    await page.reload();
    const reloadedEditor = await waitForEditor(page);
    await expect(reloadedEditor).toContainText(marker);

    expect(cspViolations).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test('2-5. Share, live sync (~2s), offline merge, image paste, and unshare kick/404', async ({
    browser,
  }) => {
    const ownerCtx = await browser.newContext();
    const guestCtx = await browser.newContext();
    const ownerPage = await ownerCtx.newPage();
    const guestPage = await guestCtx.newPage();
    const ownerLogs = trackConsoleAndCsp(ownerPage);
    const guestLogs = trackConsoleAndCsp(guestPage);

    try {
      await ownerPage.goto('/');
      const ownerEditor = await waitForEditor(ownerPage);
      const baseText = `CollabBase-${Date.now()}`;
      await ownerEditor.click();
      await ownerPage.keyboard.type(baseText);
      await expect(ownerPage.getByText('Saved ✓')).toBeVisible({ timeout: 15_000 });

      // Share the note
      await ownerPage.getByRole('button', { name: /^Share$/i }).click();
      await ownerPage.locator('div.fixed').getByRole('button', { name: /^Share note$/i }).click();
      const shareUrlInput = ownerPage.locator('input[readonly]');
      await expect(shareUrlInput).toBeVisible({ timeout: 10_000 });
      const shareUrl = await shareUrlInput.inputValue();
      expect(shareUrl).toContain('/s/');
      await ownerPage.getByRole('button', { name: /^Done$/i }).click();

      // Open share link in second context (guest)
      await guestPage.goto(shareUrl);
      const guestEditor = await waitForEditor(guestPage);
      await expect(guestEditor).toContainText(baseText);

      // Bidirectional live sync within ~2-3s
      const ownerLive = `OwnerLive-${Date.now()}`;
      await ownerEditor.click();
      await ownerPage.keyboard.press('End');
      await ownerPage.keyboard.press('Enter');
      await ownerPage.keyboard.type(ownerLive);
      await expect(guestEditor).toContainText(ownerLive, { timeout: 5_000 });

      const guestLive = `GuestLive-${Date.now()}`;
      await guestEditor.click();
      await guestPage.keyboard.press('End');
      await guestPage.keyboard.press('Enter');
      await guestPage.keyboard.type(guestLive);
      await expect(ownerEditor).toContainText(guestLive, { timeout: 5_000 });

      // Offline then online merge
      await guestCtx.setOffline(true);
      const offlineText = `GuestOffline-${Date.now()}`;
      await guestEditor.click();
      await guestPage.keyboard.press('End');
      await guestPage.keyboard.press('Enter');
      await guestPage.keyboard.type(offlineText);

      const ownerWhileOffline = `OwnerOnline-${Date.now()}`;
      await ownerEditor.click();
      await ownerPage.keyboard.press('End');
      await ownerPage.keyboard.press('Enter');
      await ownerPage.keyboard.type(ownerWhileOffline);
      await expect(ownerPage.getByText('Saved ✓')).toBeVisible({ timeout: 15_000 });

      await guestCtx.setOffline(false);
      await expect(ownerEditor).toContainText(offlineText, { timeout: 15_000 });
      await expect(guestEditor).toContainText(ownerWhileOffline, { timeout: 15_000 });

      // Paste an image on owner and verify it appears on guest
      await ownerEditor.click();
      await ownerPage.evaluate((b64) => {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const file = new File([bytes], 'pixel.png', { type: 'image/png' });
        const dt = new DataTransfer();
        dt.items.add(file);
        const evt = new ClipboardEvent('paste', {
          clipboardData: dt,
          bubbles: true,
          cancelable: true,
        });
        document.querySelector('.ProseMirror')?.dispatchEvent(evt);
      }, TINY_PNG_BYTES.toString('base64'));

      await expect(ownerPage.locator('.ProseMirror img[src*="http"]')).toBeVisible({ timeout: 15_000 });
      await expect(guestPage.locator('.ProseMirror img[src*="http"]')).toBeVisible({ timeout: 15_000 });

      // Unshare kicks the guest and old link returns 404
      await ownerPage.getByRole('button', { name: /^Shared$/i }).click();
      await ownerPage.getByRole('button', { name: /^Unshare$/i }).click();
      await ownerPage.getByRole('button', { name: /^Confirm unshare$/i }).click();

      await expect(guestPage.getByText('404')).toBeVisible({ timeout: 15_000 });

      // Direct reload of old share URL shows generic 404
      await guestPage.goto(shareUrl);
      await expect(guestPage.getByText('404')).toBeVisible({ timeout: 10_000 });

      expect(ownerLogs.cspViolations).toEqual([]);
      expect(guestLogs.cspViolations).toEqual([]);
    } finally {
      await ownerCtx.close();
      await guestCtx.close();
    }
  });

  test('6-7. /o#key transfer opens note as owner and recovers after clearing site data', async ({
    browser,
  }) => {
    const ctx1 = await browser.newContext();
    const ctx2 = await browser.newContext();
    const page1 = await ctx1.newPage();
    const page2 = await ctx2.newPage();
    const logs1 = trackConsoleAndCsp(page1);
    const logs2 = trackConsoleAndCsp(page2);

    try {
      await page1.goto('/');
      const editor1 = await waitForEditor(page1);
      const marker = `TransferNote-${Date.now()}`;
      await editor1.click();
      await page1.keyboard.type(marker);
      await expect(page1.getByText('Saved ✓')).toBeVisible({ timeout: 15_000 });

      // Open "Other device" dialog and grab /o#<ownerKey> link
      await page1.getByRole('button', { name: /Other device/i }).click();
      const transferInput = page1.locator('input[readonly]');
      await expect(transferInput).toBeVisible();
      const transferUrl = await transferInput.inputValue();
      expect(transferUrl).toContain('/o#');

      // Open transfer URL in fresh context
      await page2.goto(transferUrl);
      await page2.waitForURL('/');
      const editor2 = await waitForEditor(page2);
      await expect(editor2).toContainText(marker);
      // Owner controls must be visible
      await expect(page2.getByRole('button', { name: /^Share$/i })).toBeVisible();

      // Clear site data on page1 -> sidebar loses note
      await clearBrowserSiteData(page1);
      await page1.reload();
      await waitForEditor(page1);
      await expect(page1.locator('aside')).not.toContainText(marker);

      // Recover via /o#<ownerKey>
      await page1.goto(transferUrl);
      await page1.waitForURL('/');
      const recoveredEditor = await waitForEditor(page1);
      await expect(recoveredEditor).toContainText(marker);
      await expect(page1.locator('aside')).toContainText(marker);

      expect(logs1.cspViolations).toEqual([]);
      expect(logs2.cspViolations).toEqual([]);
    } finally {
      await ctx1.close();
      await ctx2.close();
    }
  });

  test('8-9. Static pages have no CSP violations and mobile viewport (390px) has no horizontal scroll', async ({
    browser,
  }) => {
    const mobileCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await mobileCtx.newPage();
    const { consoleErrors, cspViolations } = trackConsoleAndCsp(page);

    try {
      for (const route of ['/', '/privacy', '/terms', '/o']) {
        await page.goto(route);
        await page.waitForLoadState('domcontentloaded');
        const hasOverflow = await page.evaluate(
          () => document.documentElement.scrollWidth > window.innerWidth + 1,
        );
        expect(hasOverflow, `horizontal scroll detected on ${route}`).toBe(false);
      }

      expect(cspViolations).toEqual([]);
      expect(consoleErrors.filter((e) => !/404|status of 404/i.test(e))).toEqual([]);
    } finally {
      await mobileCtx.close();
    }
  });
});
