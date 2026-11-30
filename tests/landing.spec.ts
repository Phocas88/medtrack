import { test, expect } from '@playwright/test';

test('anonymous buyers can view the complete page and reach the pilot form', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  const response = await page.goto('/');
  expect(response?.status()).toBe(200);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Know what’s in stock and where to find it.');
  await expect(page.locator('body')).not.toContainText(/\b(?:free trial|14.day trial|start (?:a |your )?trial)\b/i);
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  await expect(nav.getByRole('link')).toHaveText(['Contact', 'Features', 'Integrations', 'Live demo', 'Pricing', 'Products', 'Sign in', 'Solutions', 'Warehouse AI']);
  await expect(nav).toBeVisible();
  await expect(page.getByRole('button', { name: 'Menu', exact: true })).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1024);
  await nav.getByRole('link', { name: 'Pricing' }).click();
  await expect(page).toHaveURL(/#pricing$/);
  const pricing = page.locator('#pricing');
  await expect(pricing).toContainText('$89');
  await expect(pricing.getByRole('heading', { name: 'Compare pricing and features' })).toBeVisible();
  await pricing.getByRole('radio', { name: 'Annual', exact: true }).check();
  await expect(pricing).toContainText('$948 billed annually');
  await page.getByRole('banner').getByRole('link', { name: 'Request a pilot' }).click();
  await expect(page).toHaveURL(/#contact$/);
  await expect(page.getByLabel('Work email')).toBeVisible();
});

test('demo roles are available and marketing makes no compliance guarantee', async ({ page }) => {
  await page.goto('/demo');
  await expect(page.getByRole('heading', { name: 'See Invexiqs in action' })).toBeVisible();
  await expect(page.locator('[aria-label="Demo roles"] button')).toHaveCount(4);
  await expect(page.getByRole('button', { name: /Management Desktop/ })).toBeEnabled();
  await expect(page.locator('body')).not.toContainText(/100%.*compliant|free trial/i);
});

test('contact reports provider failure and acknowledges only accepted submissions', async ({ page }) => {
  await page.goto('/#contact');
  await page.getByLabel('Contact name').fill('Fixture Name');
  await page.getByLabel('Business name').fill('Sample Wholesale');
  await page.getByLabel('Work email').fill('fixture@example.test');
  await page.getByLabel('What workflow would you like to improve?').fill('We want to organize our inventory counts.');
  let attempts = 0;
  await page.route('**/api/contact', async (route) => {
    attempts++;
    await route.fulfill(attempts === 1
      ? { status: 503, json: { error: 'Try again later' } }
      : { status: 202, json: { status: 'accepted' } });
  });
  const send = page.getByRole('button', { name: 'Send inquiry' });
  await send.click();
  await expect(page.locator('form').getByRole('alert')).toHaveText('Try again later');
  await send.click();
  await expect(page.getByRole('status')).toContainText('Your inquiry was received.');
});

test('mobile navigation stays within the viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 820 });
  await page.goto('/');
  const menu = page.getByRole('button', { name: 'Menu', exact: true });
  const nav = page.getByRole('navigation', { name: 'Mobile navigation' });
  await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeHidden();
  await expect(nav).toBeHidden();
  await menu.click();
  await nav.getByRole('link', { name: 'Warehouse AI' }).click();
  await expect(page).toHaveURL(/#warehouse-ai$/);
  await expect(nav).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Know what needs attention before it slows the shift.' })).toBeInViewport();
  await menu.click();
  await nav.getByRole('link', { name: 'Integrations' }).click();
  await expect(page).toHaveURL(/#integrations$/);
  await expect(page.getByRole('heading', { name: 'Connect your systems at launch' })).toBeInViewport();
  await menu.click();
  await page.keyboard.press('Escape');
  await expect(nav).toBeHidden();
  await expect(menu).toBeFocused();
  await menu.click();
  await nav.getByRole('link', { name: 'Live demo' }).click();
  await expect(page).toHaveURL(/\/demo$/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('visitors can follow stock through the warehouse on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto('/');
  const stages = page.getByRole('group', { name: 'Warehouse workflow stages' });
  await expect(stages.getByRole('button', { name: 'Receive' })).toHaveAttribute('aria-pressed', 'true');
  await stages.getByRole('button', { name: 'Store' }).click();
  await expect(page.getByText('Bin A-03-02')).toBeVisible();
  await stages.getByRole('button', { name: 'Pick' }).click();
  await expect(page.getByText('8 picked')).toBeVisible();
  await stages.getByRole('button', { name: 'Ship' }).click();
  await expect(page.getByText('16 left in stock')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('visitors can explore all six add-ons from the landing page', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 820 });
  await page.goto('/');
  await page.getByRole('link', { name: 'Explore the add-ons' }).click();
  await expect(page).toHaveURL(/#suite$/);

  const tabs = page.getByRole('tablist', { name: 'Invexiqs products' });
  await expect(tabs.getByRole('tab')).toHaveCount(6);
  const purchasing = tabs.getByRole('tab', { name: 'Purchasing' });
  await expect(purchasing).toHaveAttribute('aria-selected', 'true');
  await purchasing.focus();
  await page.keyboard.press('ArrowRight');
  await expect(tabs.getByRole('tab', { name: 'Analytics' })).toHaveAttribute('aria-selected', 'true');

  for (const [name, slug, example] of [
    ['Purchasing', 'purchasing', 'PO-1072'],
    ['Analytics', 'analytics', 'Inventory movement by SKU'],
    ['Commerce', 'commerce', 'Wholesale order'],
    ['POS', 'pos', 'Trade counter checkout'],
    ['Shipping', 'shipping', 'Freight load FL-1042'],
    ['Manufacturing', 'manufacturing', 'Production order WO-418'],
  ]) {
    await tabs.getByRole('tab', { name, exact: true }).click();
    const panel = page.getByRole('tabpanel', { name, exact: true });
    await expect(panel).toContainText(example);
    await expect(panel).toContainText('Sample data');
    await expect(panel.getByRole('link', { name: 'Explore ' + name })).toHaveAttribute('href', '/suite/' + slug);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  }

  await page.getByRole('link', { name: 'Explore Manufacturing' }).click();
  await expect(page).toHaveURL(/\/suite\/manufacturing$/);
  await expect(page.getByRole('heading', { name: 'Add-on Features' })).toBeVisible();
  await expect(page.getByRole('main').getByRole('link', { name: 'Create a prelaunch account' })).toHaveAttribute('href', '/auth/signup');
});

test('homepage links visitors to signup and starts a warehouse demo session', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'From signup to your first receipt' })).toBeVisible();
  await page.getByRole('main').getByRole('link', { name: 'Create a prelaunch account' }).click();
  await expect(page).toHaveURL(/\/auth\/signup$/);
  await expect(page.getByText(/scheduled to launch in June 2027/i)).toBeVisible();
  await expect(page.getByLabel(/company.*organization/i)).toBeVisible();

  await page.route('**/api/demo/session', async route => {
    expect(route.request().method()).toBe('POST');
    await route.fulfill({ status: 303, headers: { location: '/demo?notice=busy' } });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Explore Live Demo', exact: true }).first().click();
  await expect(page).toHaveURL(/\/demo\?notice=busy$/);
  await expect(page.getByRole('main').getByRole('alert')).toContainText('Demo sessions are busy.');
});

test.describe('signup submission against a mocked Auth provider', () => {
  test.use({ bypassCSP: true });

  test('prelaunch signup checks both passwords and submits only after review', async ({ page }) => {
    const sent: Record<string, unknown>[] = [];
    await page.route('**/auth/v1/signup**', async route => {
      const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
      if (route.request().method() === 'OPTIONS') {
        await route.fulfill({ status: 204, headers });
        return;
      }
      sent.push(route.request().postDataJSON());
      await route.fulfill({ status: 200, headers, json: { id: '10000000-0000-4000-8000-000000000079', email: 'signup@example.test' } });
    });
    await page.goto('/auth/signup');
    await page.getByLabel('Full name').fill('Test Buyer');
    await page.getByLabel('Work email').fill('signup@example.test');
    await page.getByLabel('Password (at least 8 characters)', { exact: true }).fill('FixturePass123!');
    await page.getByLabel('Confirm password').fill('WrongPass123!');
    await page.getByLabel('Company / Organization Name').fill('Test Distributor');
    await page.getByLabel('Business phone (optional)').fill('+1 202 555 0180');
    await page.getByLabel('Business street address').fill('12 Example Road');
    await page.getByLabel('City', { exact: true }).fill('Washington');
    await page.getByLabel('Country', { exact: true }).fill('United States');
    await page.getByRole('button', { name: 'Review details' }).click();
    await expect(page.getByText('The passwords must match.')).toBeVisible();
    expect(sent).toHaveLength(0);
    await page.getByLabel('Confirm password').fill('FixturePass123!');
    await page.getByRole('button', { name: 'Review details' }).click();
    await expect(page.getByRole('heading', { name: 'Review your account details' })).toBeFocused();
    await expect(page.getByText('12 Example Road, Washington, United States')).toBeVisible();
    await expect(page.getByText('FixturePass123!')).toHaveCount(0);
    const submit = page.getByRole('button', { name: 'Confirm and create account' });
    await expect(submit).toBeDisabled();
    await page.getByRole('button', { name: 'Edit details' }).click();
    await expect(page.getByLabel('Full name')).toHaveValue('Test Buyer');
    await page.getByRole('button', { name: 'Review details' }).click();
    await page.getByRole('checkbox', { name: /I confirm/ }).check();
    await submit.click();
    await expect(page.getByText('Check Your Email')).toBeVisible();
    expect(sent).toHaveLength(1);
    expect(sent[0].data).toEqual({
      full_name: 'Test Buyer', company_name: 'Test Distributor',
      organization_profile: { address: '12 Example Road, Washington, United States', business_phone: '+1 202 555 0180' },
    });
  });
});

test('public resources and help work before signup', async ({ page }) => {
  await page.route('**/api/public-help', route => route.fulfill({ json: { topic: 'pricing' } }));
  await page.goto('/');
  const footer = page.getByRole('contentinfo');
  await footer.getByRole('button', { name: 'Ask Invexiqs' }).click();
  const chat = page.getByRole('dialog');
  await chat.getByRole('button', { name: 'Launch and signup' }).click();
  await expect(chat.getByText(/scheduled for June 2027/)).toBeVisible();
  await chat.getByRole('textbox', { name: 'Your question' }).fill('Can I pay yearly?');
  await chat.getByRole('button', { name: 'Ask', exact: true }).click();
  await chat.getByRole('link', { name: 'Compare pricing and features' }).click();
  await expect(page).toHaveURL(/\/#pricing$/);
  await expect(chat).toBeHidden();
  await expect(page.getByRole('columnheader', { name: /Growth/ })).toBeVisible();
  await page.getByRole('radio', { name: 'Annual', exact: true }).check();
  await expect(page.getByText(/\$948 billed annually/)).toBeVisible();
  await expect(page.getByRole('row', { name: /Stock by bin and lot/ })).toHaveText(/Included.*Included.*Included/);
  await expect(page.getByRole('searchbox', { name: 'Search features' })).toHaveCount(0);
  await expect(page.getByRole('row', { name: /Pick-bin replenishment/ })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 820 });
  await expect(page.getByRole('columnheader', { name: /Growth/ })).toBeHidden();
  const planSelector = page.getByRole('combobox', { name: 'Plan to view' });
  await expect(planSelector).toHaveText('Starter');
  await planSelector.click();
  await page.getByRole('option', { name: 'Growth', exact: true }).click();
  await expect(page.getByRole('columnheader', { name: /Growth/ })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: /Starter/ })).toBeHidden();
  await expect(page.getByRole('row', { name: /Stock by bin and lot/ })).toBeVisible();
  await expect(page.getByRole('row', { name: /Pick-bin replenishment/ })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByRole('contentinfo').getByRole('link', { name: 'Barcode and bin labels' }).click();
  await page.getByLabel('Bin code or SKU').fill('A-01-03');
  await page.getByRole('button', { name: 'Generate Code 128' }).click();
  await expect(page.getByRole('link', { name: 'Download barcode for printing' })).toBeVisible();
  await page.getByLabel('Average daily demand (units)').fill('12');
  await page.getByLabel('Supplier lead time (days)').fill('5');
  await page.getByLabel('Safety stock (units)').fill('20');
  await page.getByRole('button', { name: 'Calculate reorder point' }).click();
  await expect(page.getByText('Reorder at 80 units.')).toBeVisible();
});

test('warehouse demo keeps scanner, receiving, and fulfillment on sample data', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 820 });
  await page.goto('/demo/sample-order');
  await expect(page.locator('a[href^="/auth"], a[href="/ship"], a[href="/receive"], a[href="/scan"]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Inspect SO-1046' }).click();
  const task = page.getByRole('dialog');
  await task.getByRole('button', { name: 'Check shipping readiness' }).click();
  await expect(task.getByRole('status')).toContainText('12 more are needed');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Receive stock' }).click();
  await task.getByRole('button', { name: 'Record sample receipt' }).click();
  await expect(task.getByRole('status')).toContainText('now has 24 units');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Scanner' }).click();
  await task.getByLabel('Bin code').fill('C-03-01');
  await task.getByRole('button', { name: 'Look up bin' }).click();
  await expect(task.getByRole('status')).toContainText('24 units on hand');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Review sample fulfillment' }).click();
  await task.getByRole('button', { name: 'Check shipping readiness' }).click();
  await expect(task.getByRole('status')).toContainText('has enough sample stock');
  await expect(page).toHaveURL(/\/demo\/sample-order$/);
});

test('AI examples and floating help remain usable on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 820 });
  await page.goto('/');
  const launcher = page.getByRole('button', { name: 'Ask Invexiqs' });
  const initial = await launcher.boundingBox();
  const preview = page.getByRole('article', { name: 'Sample Warehouse AI answers' });
  await preview.getByRole('button', { name: 'Order readiness' }).click();
  await expect(preview.getByText(/leaving 12 units to source/)).toBeVisible();
  await preview.getByRole('button', { name: 'Stock and bins' }).click();
  await expect(preview.getByText(/North Warehouse records a balance of 12/)).toBeVisible();
  await preview.getByRole('button', { name: 'Shift briefing' }).click();
  await expect(preview.getByText('53 h since last update', { exact: true })).toBeVisible();
  for (const tag of ['dd', 'dt']) {
    const positions = await preview.locator(`dl ${tag}`).evaluateAll(elements => elements.map(element => element.getBoundingClientRect().top));
    expect(positions).toHaveLength(3);
    expect(new Set(positions).size).toBe(1);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const scrolled = await launcher.boundingBox();
  expect(scrolled?.y).toBe(initial?.y);
  await launcher.click();
  await expect(page.getByRole('dialog', { name: 'Ask Invexiqs' })).toBeVisible();
});

test('Warehouse AI sends a visitor to sign in and keeps the return destination', async ({ page }) => {
  await page.goto('/#warehouse-ai');
  await page.getByRole('link', { name: 'Sign in to Warehouse AI' }).click();
  await expect(page).toHaveURL(/\/auth\/login\?redirect=%2Finventory-assistant$/);
  await expect(page.getByRole('textbox', { name: /warehouse question/i })).toHaveCount(0);
});
