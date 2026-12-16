import { test, expect, type Page } from '@playwright/test';

declare let queue: Array<{ text: string; selection: unknown }>;
declare let run: any;
declare let ws: any;
declare let serverVerified: boolean;
declare let agentConfigured: boolean;
declare let callPlugin: (method: string, params?: Record<string, unknown>, timeoutMs?: number) => Promise<any>;
declare let scheduleQueue: () => void;
declare let startRun: (id: string, text: string, selection: unknown) => void;
declare let finishRun: (status: string) => void;
declare let connect: () => void;
declare let info: any;
declare const token: string;
declare function hmacSha256Hex(key: string, data: string): string;

type Fixture = Record<string, any>;

const base = {
  fileName: 'Design file - Turn Random',
  pageName: 'Design Inspo',
  model: 'deepseek-flash'
};

const selectionFixture: Fixture = {
  ...base,
  screen: 'empty',
  selectionCount: 3,
  selectionIds: ['12:34', '56:78', '90:12'],
  selectionPageId: '0:1',
  selectionPageName: 'Design Inspo'
};

const successFixture: Fixture = {
  ...base,
  screen: 'success',
  prompt: 'rename the PocketApp color style',
  response: '**Done.** The style is renamed everywhere it is used.',
  steps: [
    { name: 'get_styles', arguments: { type: 'PAINT' }, ok: true, summary: 'Read paint styles', duration: 0.4 },
    { name: 'rename_style', arguments: { name: 'PocketApp', newName: 'New Color Style' }, ok: true, summary: 'Renamed the style', duration: 0.7 }
  ],
  result: { total: 12, nodes: [{ id: '1:1', name: 'PocketApp' }] }
};

const failedFixture: Fixture = {
  ...base,
  screen: 'failed',
  prompt: 'rename the PocketApp color style',
  response: '**I wasn’t able to complete this one.**\n\nThe style could not be found.',
  steps: [
    { name: 'get_styles', arguments: {}, ok: true, summary: 'Read paint styles', duration: 0.4 },
    { name: 'rename_style', arguments: {}, ok: false, summary: 'Style not found', duration: 0.8 }
  ]
};

async function loadFixture(page: Page, fixture: Fixture): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/apps/plugin/dist/ui.html?fixture=1');
  await page.evaluate(value => window.postMessage({ type: 'pholly-fixture', fixture: value }, '*'), fixture);
  await expect(page.locator('#statusLabel')).toHaveText(fixture.screen === 'disconnected' ? 'Disconnected' : 'Connected');
  return errors;
}

for (const state of ['empty', 'selection', 'streaming', 'failed', 'success', 'settings', 'disconnected']) {
  test(`fixture ${state} renders without page errors`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`/apps/plugin/dev/states.html?state=${state}`);
    const frame = page.frameLocator('iframe');
    await expect(frame.locator('.app')).toBeVisible();
    await expect(frame.locator('#statusLabel')).toHaveText(state === 'disconnected' ? 'Disconnected' : 'Connected');
    expect(errors).toEqual([]);
  });
}

test('empty state fits a 360x575 window without overflow', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 575 });
  const errors = await loadFixture(page, { ...base, screen: 'empty' });
  await expect(page.locator('.empty-heading')).toBeVisible();
  const overflow = await page.evaluate(() => {
    const root = document.documentElement;
    const app = document.querySelector('.app') as HTMLElement;
    return {
      documentX: root.scrollWidth - root.clientWidth,
      appX: app.scrollWidth - app.clientWidth,
      appY: app.scrollHeight - app.clientHeight
    };
  });
  expect(overflow.documentX).toBeLessThanOrEqual(0);
  expect(overflow.appX).toBeLessThanOrEqual(0);
  expect(overflow.appY).toBeLessThanOrEqual(0);
  expect(errors).toEqual([]);
});

test('theme toggle switches between light, dark, and system', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 575 });
  const errors = await loadFixture(page, { ...base, screen: 'empty' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.locator('#settingsButton').click();
  await page.locator('#themeDark').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('#themeDark')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#themeLight').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.locator('#themeSystem').click();
  await expect(page.locator('#themeSystem')).toHaveAttribute('aria-pressed', 'true');
  expect(errors).toEqual([]);
});

test('selection attachment warns when the canvas selection changes', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 575 });
  const errors = await loadFixture(page, selectionFixture);
  await expect(page.locator('.use-selection')).toContainText('Use selection · 3');
  const tools = await page.locator('.composer-tools').evaluate(element => ({ scroll: element.scrollWidth, client: element.clientWidth }));
  expect(tools.scroll).toBeLessThanOrEqual(tools.client + 1);

  await page.locator('.use-selection').click();
  const chip = page.locator('.selection-attachment');
  await expect(chip).toContainText('3 nodes attached');
  await expect(chip).not.toHaveClass(/is-stale/);

  await page.evaluate(() => {
    window.postMessage({
      pluginMessage: {
        type: 'selection',
        count: 3,
        nodeIds: ['9:9', '8:8', '7:7'],
        truncated: false,
        pageId: '0:1',
        pageName: 'Design Inspo'
      }
    }, '*');
  });
  await expect(chip).toHaveClass(/is-stale/);
  await expect(page.locator('.selection-attachment-refresh')).toBeVisible();

  await page.locator('.selection-attachment-refresh').click();
  await expect(chip).not.toHaveClass(/is-stale/);
  await expect(chip).toContainText('3 nodes attached');
  expect(errors).toEqual([]);
});

test('expand steps applies to finished cards immediately', async ({ page }) => {
  const errors = await loadFixture(page, successFixture);
  const card = page.locator('.progress-card').last();
  await expect(card).toHaveJSProperty('open', false);
  await expect(page.locator('.result-card')).toContainText('12 layers linked');
  await expect(page.getByRole('button', { name: 'Select in Figma' })).toBeEnabled();

  await page.locator('#settingsButton').click();
  await page.locator('#expandSwitch').click();
  await page.locator('#settingsBack').click();
  await expect(card).toHaveJSProperty('open', true);

  await page.locator('#settingsButton').click();
  await page.locator('#expandSwitch').click();
  await page.locator('#settingsBack').click();
  await expect(card).toHaveJSProperty('open', false);
  expect(errors).toEqual([]);
});

test('failed runs stay readable and offer retry', async ({ page }) => {
  const errors = await loadFixture(page, failedFixture);
  await expect(page.locator('.progress-title')).toHaveText('Methods tried');
  await expect(page.locator('.feedback-row')).toBeVisible();
  await expect(page.locator('.result-card')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('queued follow-ups wait for a reconnect and then send', async ({ page }) => {
  await loadFixture(page, { ...base, screen: 'empty' });
  const before = await page.evaluate(() => {
    (window as any).__sent = [];
    callPlugin = method => Promise.resolve(method === 'get_changes' ? { total: 0, nodes: [] } : { cleared: true });
    ws = { send(data: string) { (window as any).__sent.push(JSON.parse(data)); } };
    agentConfigured = true;
    serverVerified = false;
    queue = [{ text: 'resume after reconnect', selection: null }];
    startRun('disconnect-run', 'first prompt', null);
    finishRun('failed');
    return { queued: queue.length, sent: (window as any).__sent.length };
  });
  expect(before).toEqual({ queued: 1, sent: 0 });
  await expect(page.locator('.progress-title')).toHaveText('Methods tried');

  await page.evaluate(() => {
    serverVerified = true;
    scheduleQueue();
  });
  await page.waitForFunction(() => (window as any).__sent.some((message: any) => message.type === 'prompt'));
  const sent = await page.evaluate(() => (window as any).__sent.find((message: any) => message.type === 'prompt'));
  expect(sent.text).toBe('resume after reconnect');
  await expect(page.locator('.msg-user').last()).toContainText('resume after reconnect');
  expect(await page.evaluate(() => queue.length)).toBe(0);
});

test('failed runs surface partial changes without trusting a failed reset', async ({ page }) => {
  await loadFixture(page, { ...base, screen: 'empty' });
  await page.evaluate(() => {
    callPlugin = method => Promise.resolve(
      method === 'get_changes' ? { total: 2, nodes: [{ id: '1:1', name: 'Card' }] } : { cleared: true }
    );
    ws = { send() {} };
    agentConfigured = true;
    serverVerified = true;
    startRun('failed-change', 'partial edit', null);
    finishRun('failed');
  });
  const first = page.locator('.result-card').last();
  await expect(first).toContainText('2 layers changed');
  await expect(first.getByRole('button', { name: 'Select in Figma' })).toBeEnabled();

  await page.evaluate(() => {
    startRun('failed-reset', 'stale change', null);
    run.changesResetFailed = true;
    finishRun('failed');
  });
  const second = page.locator('.result-card').last();
  await expect(second).toContainText('2 layers changed');
  await expect(second).toContainText('Change history may include edits from an earlier run.');
  await expect(second.getByRole('button', { name: 'Select in Figma' })).toBeDisabled();
});

test('clicking an empty-state suggestion fills the prompt and enables Send', async ({ page }) => {
  await loadFixture(page, { ...base, screen: 'empty' });
  const suggestion = page.locator('#emptySuggestions .suggestion').first();
  await expect(suggestion).toBeVisible();
  await suggestion.click();
  await expect(page.locator('#prompt')).not.toHaveValue('');
  await expect(page.locator('#send')).toBeEnabled();
});

test('deeply nested blockquotes render without crashing the renderer', async ({ page }) => {
  const deep = { ...successFixture, response: '>'.repeat(2000) + ' deep quote' };
  const errors = await loadFixture(page, deep);
  await expect(page.locator('.response-body')).toContainText('deep quote');
  expect(errors).toEqual([]);
});

test('reconnect closes the previous socket before dialing a new one', async ({ page }) => {
  await loadFixture(page, { ...base, screen: 'empty' });
  const result = await page.evaluate(() => {
    const created: any[] = [];
    (window as any).WebSocket = class {
      url: string;
      readyState = 1;
      closed = false;
      onopen: unknown = null;
      onmessage: unknown = null;
      onerror: unknown = null;
      onclose: unknown = null;
      constructor(url: string) { this.url = url; created.push(this); }
      send() {}
      close() { this.closed = true; this.readyState = 3; }
    };
    connect();
    const first = created[created.length - 1];
    connect();
    const second = created[created.length - 1];
    return {
      count: created.length,
      firstClosed: first.closed,
      firstOnCloseCleared: first.onclose === null,
      secondClosed: second.closed
    };
  });
  expect(result).toEqual({ count: 2, firstClosed: true, firstOnCloseCleared: true, secondClosed: false });
});

test('reconnect stays on Reconnecting… across transient FILE_BUSY and reaches Connected', async ({ page }) => {
  await loadFixture(page, { ...base, screen: 'empty' });
  const statuses = await page.evaluate(async () => {
    const seen: string[] = [];
    const label = document.getElementById('statusLabel')!;
    const observer = new MutationObserver(() => {
      if (label.textContent) seen.push(label.textContent);
    });
    observer.observe(label, { childList: true, characterData: true, subtree: true });

    info = { fileKey: 'qa-file', name: 'QA File', pageId: '0:1', pageName: 'Page 1', editorType: 'figma' };
    let attempts = 0;
    (window as any).WebSocket = class {
      readyState = 1;
      onopen: ((e?: any) => void) | null = null;
      onmessage: ((e: any) => void) | null = null;
      onerror: ((e?: any) => void) | null = null;
      onclose: ((e?: any) => void) | null = null;
      constructor() {
        attempts += 1;
        const attempt = attempts;
        setTimeout(() => {
          this.onopen?.();
          if (attempt === 2) {
            this.onmessage?.({ data: JSON.stringify({ type: 'error', code: 'FILE_BUSY', message: 'Busy' }) });
            return;
          }
          if (attempt >= 3) {
            const nonce = 'a'.repeat(64);
            const serverNonce = 'b'.repeat(64);
            this.onmessage?.({ data: JSON.stringify({ type: 'challenge', nonce, serverNonce }) });
            const mac = hmacSha256Hex(token, `ready\u0000${nonce}.${serverNonce}\u0000qa-file`);
            this.onmessage?.({ data: JSON.stringify({ type: 'ready', fileKey: 'qa-file', mac }) });
          }
        }, 0);
      }
      send() {}
      close() {
        this.readyState = 3;
        this.onclose?.();
      }
    };

    connect();
    await new Promise(r => setTimeout(r, 20));
    connect();
    await new Promise(r => setTimeout(r, 200));
    observer.disconnect();
    return seen;
  });
  expect(statuses).toContain('Reconnecting…');
  expect(statuses).not.toContain('Disconnected');
  expect(statuses[statuses.length - 1]).toBe('Connected');
});

test('markdown renderer safely escapes script tags and dangerous links', async ({ page }) => {
  const markdownFixture = {
    ...base,
    screen: 'success',
    prompt: 'markdown safety check',
    response: 'Here is `<script>alert(1)</script>` and [bad link](javascript:alert(1)) and [good link](https://example.com/safe).',
    steps: []
  };
  const errors = await loadFixture(page, markdownFixture);

  // 1. Script tag is rendered as text and no <script> element exists in the assistant response
  await expect(page.locator('.response-body script')).toHaveCount(0);
  await expect(page.locator('.response-body')).toContainText('<script>alert(1)</script>');

  // 2. javascript: href is NOT created
  await expect(page.locator('.response-body a[href^="javascript:"]')).toHaveCount(0);

  // 3. https:// link IS created with safe attributes
  const safeLink = page.locator('.response-body a[href="https://example.com/safe"]');
  await expect(safeLink).toBeVisible();
  await expect(safeLink).toHaveAttribute('target', '_blank');
  await expect(safeLink).toHaveAttribute('rel', 'noreferrer noopener');

  expect(errors).toEqual([]);
});
