import { createHash } from 'node:crypto';
import { expect, test } from '@playwright/test';

test('the landing page links to installation options without overflowing on a small phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto('/');
  await page.getByRole('link', { name: 'Get the app' }).click();
  await expect(page).toHaveURL(/#platforms$/);
  const platforms = page.getByRole('navigation', { name: 'Apps and downloads' });
  await expect(platforms.getByRole('link')).toHaveCount(3);
  for (const [label, logo, anchor] of [
    ['Download Invexiqs for Android', 'google-play', 'android'],
    ['Install Invexiqs on iPhone and iPad', 'app-store', 'ios'],
    ['Download Invexiqs for Windows', 'windows', 'windows'],
  ]) {
    const link = platforms.getByRole('link', { name: label });
    await expect(link).toHaveAttribute('href', '/install#' + anchor);
    const mark = link.locator(`img[src="/branding/platforms/${logo}.svg"]`);
    await expect(mark).toBeVisible();
    await expect.poll(() => mark.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    await link.click();
    await expect(page).toHaveURL(new RegExp('/install#' + anchor + '$'));
    await expect(page.locator('#' + anchor).locator(`img[src="/branding/platforms/${logo}.svg"]`)).toBeVisible();
    await page.goBack();
  }
  await platforms.getByRole('link', { name: 'Install Invexiqs on iPhone and iPad' }).click();
  await expect(page).toHaveURL(/\/install#ios$/);
  const apple = page.getByRole('region', { name: 'Invexiqs WMS for iPhone and iPad' });
  await expect(apple.locator('img[src="/branding/platforms/app-store.svg"]')).toBeVisible();
  await expect(apple).toContainText('Add to Home Screen');
  await expect(apple).toContainText('Open as Web App');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('the public platform downloads match their published checksums', async ({ page, request }) => {
  await page.goto('/install');
  const checksumsLink = page.getByRole('link', { name: 'Download checksums' });
  const checksumResponse = await request.get((await checksumsLink.getAttribute('href'))!, { maxRedirects: 0 });
  await expect(checksumResponse).toBeOK();
  const checksums = await checksumResponse.text();

  for (const [label, signature] of [
    ['Download Windows preview (.exe)', '4d5a'],
    ['Download Android preview (.apk)', '504b0304'],
  ]) {
    const download = page.getByRole('link', { name: label });
    await expect(download).toHaveAttribute('download', '');
    const path = (await download.getAttribute('href'))!;
    const response = await request.get(path, { maxRedirects: 0 });
    await expect(response).toBeOK();
    const contents = await response.body();
    expect(contents.subarray(0, signature.length / 2).toString('hex')).toBe(signature);
    const hash = createHash('sha256').update(contents).digest('hex');
    expect(checksums).toContain(`${hash}  ${path.split('/').at(-1)}`);
  }
});

test('the installed web app gives recovery instructions when offline', async ({ context, page }) => {
  await page.goto('/install');
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  try {
    await context.setOffline(true);
    const response = await page.goto('/dashboard');
    expect(response?.status()).toBe(503);
    await expect(page.getByRole('heading', { name: 'Connection unavailable' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open your workspace' })).toHaveAttribute('href', '/dashboard');
  } finally {
    await context.setOffline(false);
  }
  await page.getByRole('link', { name: 'Open your workspace' }).click();
  await expect(page).toHaveURL(/\/auth\/login\?redirect=%2Fdashboard$/);
});
