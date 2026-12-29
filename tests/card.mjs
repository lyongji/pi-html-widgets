// 用隔离 Chromium 加载真实卡片，模拟宿主消息，不连接 Pi Web 或本机存储。
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';

const { chromium } = await import('playwright-core').catch((error) => {
  if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
  return import('../tmp/node_modules/playwright-core/index.mjs');
});
const source = await readFile(new URL('../web/card.ts', import.meta.url), 'utf8');
const script = stripTypeScriptTypes(source).replace('export default function widgetCard', 'function widgetCard');
const widget = {
  id: '01234567-1234-4123-8123-012345678901', name: '窄屏测试组件', version: 1, revision: 0,
  state: { count: 0 }, html: '<!doctype html><button>分享</button><div id="slot" style="height:120px"></div>',
};
const child = { ...widget, id: '01234567-1234-4123-8123-012345678902', name: '子组件', html: '<p>子组件</p>' };
const initial = { widget, children: [{ widget: child }] };
const WAIT_MS = 5000;
const LATE_MS = 15400;
const browser = await chromium.launch({ executablePath: chromium.executablePath() });

async function mount(page) {
  page.setDefaultTimeout(WAIT_MS);
  await page.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: `<!doctype html>
    <html class="fill"><style>html,body{margin:0;height:100%}#card{padding:8px 10px;box-sizing:border-box}</style>
    <div id="card"></div></html>` }));
  await page.goto('https://widget.test/');
  await page.addScriptTag({ content: script });
  await page.evaluate((props) => {
    window.messages = [];
    window.card = {
      el: document.querySelector('#card'), props,
      send(message) { window.messages.push(message); return true; },
      done() { throw new Error('不应关闭宿主'); },
    };
    window.handle = window.widgetCard(window.card);
  }, initial);
  return readyFrame(page, widget.name);
}

async function readyFrame(page, name) {
  const target = await page.locator(`iframe[title="${name}"]`).elementHandle();
  const ready = await target.contentFrame();
  assert.ok(ready);
  await ready.waitForFunction(() => window.pi?.state.value !== undefined);
  return ready;
}

async function update(page, props) {
  await page.evaluate((next) => {
    window.card.props = next;
    window.handle.update(window.card);
  }, { ...initial, ...props });
}

async function nextMessage(page) {
  await page.waitForFunction(() => window.messages.length > 0);
  return page.evaluate(() => window.messages.shift());
}

async function save(page, frame, count) {
  await frame.evaluate((value) => {
    window.result = window.pi.state.change((draft) => { draft.count = value; })
      .then((state) => state.count, (error) => error.message);
  }, count);
  const envelope = await nextMessage(page);
  const request = envelope.type === 'child' ? envelope.message : envelope;
  assert.equal(request.type, 'change');
  assert.equal(request.state.count, count);
  return request;
}

async function testSaves(page, frame) {
  const first = await save(page, frame, 1);
  await update(page, { ack: first.requestId, error: '保存失败' });
  assert.equal(await frame.evaluate(() => window.result), '保存失败');
  const retry = await save(page, frame, 1);
  assert.equal(retry.revision, 0);
  await update(page, { ack: retry.requestId, widget: { ...widget, state: retry.state, revision: 1 } });
  assert.equal(await frame.evaluate(() => window.result), 1);
  await update(page, initial);
  const late = await save(page, frame, 2);
  assert.equal(late.revision, 1, '旧快照不得回退修订');
  // 复现原先的 15～16 秒窗口：外层已结束等待，迟到的快照仍应生效。
  await page.clock.fastForward(LATE_MS);
  assert.match(await frame.evaluate(() => window.result), /超时/);
  assert.doesNotMatch(await page.locator('.pi-widget-header').innerText(), /保存中/);
  await update(page, { ack: late.requestId, widget: { ...widget, state: late.state, revision: 2 } });
  await frame.waitForFunction(() => window.pi.state.value.count === 2);
  assert.match(await frame.evaluate(() => window.result), /超时/, '不重复结算已超时的请求');
  const after = await save(page, frame, 3);
  assert.equal(after.revision, 2);
  await update(page, { ack: after.requestId, widget: { ...widget, state: after.state, revision: 3 } });
  assert.equal(await frame.evaluate(() => window.result), 3);
  console.log('通过：失败重试、旧修订保护、15.4 秒迟到确认与后续保存');
}

async function testCompose(page, frame) {
  const mountChild = () => frame.evaluate((id) => window.pi.widgets.mount(id, '#slot'), child.id);
  await mountChild();
  const first = await readyFrame(page, child.name);
  const late = await save(page, first, 7);
  await page.clock.fastForward(LATE_MS * 2);
  assert.match(await first.evaluate(() => window.result), /超时/);
  const newer = { ...child, revision: 1, state: late.state };
  await update(page, { children: [{ widget: newer, ack: late.requestId }] });
  await first.waitForFunction(() => window.pi.state.value.count === 7);
  await update(page, initial);
  await frame.evaluate(() => window.pi.widgets.unmount('#slot'));
  await page.locator('iframe[title="子组件"]').waitFor({ state: 'detached' });
  await mountChild();
  const second = await readyFrame(page, child.name);
  assert.equal(await second.evaluate(() => window.pi.state.value.count), 7);
  console.log('通过：子组件超时后同步、旧修订保护、卸载重挂');
}

async function testUi(page, frame) {
  const header = page.locator('.pi-widget-header');
  const refresh = header.getByRole('button', { name: '刷新' });
  assert.equal(await page.evaluate(() => document.querySelector('iframe').getBoundingClientRect().right
    === document.querySelector('.pi-widget-header').getBoundingClientRect().right), true);
  await refresh.click();
  assert.deepEqual(await nextMessage(page), { type: 'refresh' });
  await update(page, { refreshing: true });
  assert.equal(await refresh.isDisabled(), true);
  assert.match(await header.getByRole('status').innerText(), /刷新中/);
  await update(page, initial);
  assert.equal(await refresh.isEnabled(), true);

  const dialog = page.getByRole('dialog', { name: '确认发送给当前 Agent' });
  for (const action of ['Escape', '取消', '确认发送']) {
    await frame.evaluate(() => {
      window.result = window.pi.send({ count: 42 }).then(() => '已提交', (error) => error.message);
    });
    await page.getByRole('button', { name: '查看待发送' }).click();
    await dialog.waitFor({ state: 'visible' });
    assert.match(await dialog.innerText(), /"count":42/);
    assert.equal(await page.evaluate(() => document.activeElement.textContent), '取消');
    assert.equal(await page.evaluate(() => document.querySelector('dialog').matches(':modal')), true);
    if (action === 'Escape') await page.keyboard.press('Escape');
    else await dialog.getByRole('button', { name: action }).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('iframe')), true);
    if (action !== '确认发送') {
      assert.match(await frame.evaluate(() => window.result), /取消/);
      assert.equal(await page.evaluate(() => window.messages.length), 0);
      continue;
    }
    const share = await nextMessage(page);
    assert.equal(share.type, 'share');
    assert.deepEqual(JSON.parse(share.json), { count: 42 });
    await update(page, { shareAck: { requestId: share.requestId } });
    assert.equal(await frame.evaluate(() => window.result), '已提交');
  }
  console.log('通过：窄屏对齐、刷新反馈、分享初始焦点、Esc、取消和确认');
}

try {
  const page = await browser.newPage({ viewport: { width: 320, height: 540 } });
  await page.clock.install();
  const frame = await mount(page);
  await testUi(page, frame);
  await testSaves(page, frame);
  await testCompose(page, frame);
  assert.equal(await page.evaluate(() => {
    window.handle.dispose();
    window.handle.dispose();
    return window.card.el.childElementCount;
  }), 0);
  console.log('卡片浏览器回归通过，重复 dispose 后无残留节点');
} finally {
  await browser.close();
}
