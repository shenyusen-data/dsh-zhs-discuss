'use strict';
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { test, before, after } = require('node:test');
const script = fs.readFileSync(path.join(__dirname, '..', 'dsh-zhs-discuss.user.js'), 'utf8');
const fixture = fs.readFileSync(path.join(__dirname, 'mock.html'), 'utf8');
const base = 'https://qah5.zhihuishu.com/qa.html';
const detail = '#/web/questionDetail/garden/b?recruitId=demo';
const list = '#/web/home/garden?recruitId=demo';
const ui = (page, name) => page.locator('#dsh-discuss-' + name);
const message = page => ui(page, 'status').textContent();
const clicks = page => count(page, 'clicks');
const posts = page => count(page, 'posted');
const count = (page, key) => page.evaluate(k => Number(localStorage.getItem('test.' + k) || 0), key);
const states = page => page.evaluate(() => Object.keys(localStorage)
  .filter(k => k.includes('history.v2.')).map(k => localStorage.getItem(k)).sort());
async function ready(page) {
  await page.waitForFunction(() => {
    const shadow = document.getElementById('dsh-discuss-root')?.shadowRoot;
    return shadow && shadow.getElementById('dsh-discuss-stop').disabled;
  }, null, { polling: 60 });
}
async function hasRequest(page) {
  await page.waitForFunction(() => localStorage.getItem('test.requests'), null, { polling: 50 });
}
async function start(page, { publish = false, single = false, max = 2, delay = 0 } = {}) {
  if (!single) {
    await ui(page, 'max').fill(String(max));
    await ui(page, 'delay').fill(String(delay));
  }
  await ui(page, 'dry').setChecked(!publish);
  await ui(page, single ? 'single' : 'start').click();
}
let browser;
before(async () => {
  const app = process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' };
  browser = await chromium.launch({ ...app, headless: true });
});
after(async () => { await browser?.close(); });

function scenario(title, options, check, initial = list) {
  test(title, { timeout: 30000 }, async () => {
    const context = await browser.newContext({ serviceWorkers: 'block', offline: true });
    const html = fixture.replace('/*scenario*/ {}', () => JSON.stringify(options))
      .replace('<!--script-->', () => '<script>' + script + '</script>');
    const errors = [];
    context.on('page', p => {
      p.setDefaultTimeout(12000);
      p.on('dialog', d => options.decline ? d.dismiss() : d.accept());
      p.on('pageerror', e => errors.push(e.message));
    });
    await context.route('**/*', route => {
      const req = route.request();
      if (req.url().split('#')[0] !== base || req.resourceType() !== 'document') return route.abort();
      return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html });
    });
    async function open(hash) {
      const p = await context.newPage();
      await p.goto(base + hash);
      await ui(p, 'fab').click();
      return p;
    }
    try {
      const page = await open(initial);
      await check(page, context, open);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
}

scenario('默认只试填，清理统计栏，不依赖发布按钮，不产生保护记录', { noEnable: true }, async (p, context) => {
  assert.equal(await ui(p, 'dry').isChecked(), true);
  await start(p);
  await ready(p);
  assert.match(await message(p), /试运行完成/);
  assert.equal(await clicks(p), 0);
  assert.deepEqual(await states(p), []);
  const child = context.pages().find(tab => tab !== p);
  assert.ok((await child.locator('textarea').inputValue()).length > 10);
  const calls = await p.evaluate(() => window.calls);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].title, '怎样记录叶片的变化？');
  assert.equal(calls[1].type, 'completion');
  assert.deepEqual(calls[1].keys, ['options', 'reasoningEffort', 'systemPrompt', 'title', 'type']);
});

scenario('只用当前标签的题，跳过无入口题，跨页发布两次，重跑不再生成或提交', {}, async (p, ctx) => {
  await p.getByText('精华', { exact: true }).click();
  await start(p, { publish: true });
  await ready(p);
  assert.match(await message(p), /发布 2 题，跳过 1 题/);
  assert.equal(await posts(p), 2);
  assert.equal(await count(p, 'requests'), 2);
  assert.deepEqual(await states(p), ['done', 'done']);
  await start(p, { publish: true });
  await ready(p);
  assert.match(await message(p), /发布 0 题，跳过 3 题/);
  assert.equal(await count(p, 'requests'), 2);
  assert.equal(await clicks(p), 2);
  assert.equal(ctx.pages().length, 1);
});

scenario('生成期间从列表停止，取消请求且不填不发', { latency: 1800 }, async (p, ctx) => {
  await start(p, { publish: true });
  await hasRequest(p);
  await ui(p, 'stop').click();
  await ready(p);
  assert.match(await message(p), /已停止/);
  assert.equal(await count(p, 'aborts'), 1);
  assert.equal(await clicks(p), 0);
  assert.equal(await ctx.pages()[1].locator('textarea').inputValue(), '');
  assert.deepEqual(await states(p), []);
});

scenario('旧成功提示和弹窗关闭不能误判成功，刷新重跑也不重发', { noMessage: true, oldSuccess: true }, async p => {
  await start(p, { publish: true });
  await ready(p);
  assert.match(await message(p), /待核对/);
  assert.equal(await posts(p), 0);
  assert.deepEqual(await states(p), ['pending']);
  await p.reload();
  await ui(p, 'fab').click();
  await start(p, { publish: true });
  await ready(p);
  assert.equal(await clicks(p), 1);
  assert.equal(await count(p, 'requests'), 1);
  assert.match(await message(p), /待核对 1 题/);
});

scenario('点击发布后再停止，只核对本题，不处理下一道', { postDelay: 950, list: ['b', 'c'] }, async p => {
  await start(p, { publish: true });
  await p.waitForFunction(() => localStorage.getItem('test.clicks'), null, { polling: 50 });
  await ui(p, 'stop').click();
  await ready(p);
  assert.match(await message(p), /已停止，发布 1 题/);
  assert.equal(await clicks(p), 1);
  assert.equal(await count(p, 'opened'), 1);
  assert.deepEqual(await states(p), ['done']);
});

scenario('从详情页停止列表任务，不留失控的发布操作', { latency: 2600 }, async (p, ctx) => {
  await start(p, { publish: true });
  await hasRequest(p);
  const child = ctx.pages()[1];
  await ui(child, 'fab').click();
  await ui(child, 'stop').click();
  await ready(p);
  assert.match(await message(p), /已停止/);
  assert.equal(await clicks(p), 0);
  assert.deepEqual(await states(p), []);
});

scenario('单题入口也检查已答记录，换课后相同题号独立处理', {}, async (p, ctx, open) => {
  await start(p, { publish: true, single: true });
  await ready(p);
  assert.equal(await posts(p), 1);
  await start(p, { publish: true, single: true });
  await ready(p);
  assert.match(await message(p), /已确认答过/);
  assert.equal(await count(p, 'requests'), 1);
  const other = await open(detail.replace('garden', 'garden-other'));
  await start(other, { publish: true, single: true });
  await ready(other);
  assert.equal(await posts(p), 2);
  await ui(other, 'clear').click();
  await other.waitForFunction(() => Object.values(localStorage).includes('released'));
  assert.deepEqual(await states(p), ['done', 'released']);
}, detail);

scenario('两个列表同时启动，另一页不能覆盖正在执行的任务', { latency: 1900 }, async (p, ctx, open) => {
  const sibling = await open(list);
  await start(p, { publish: true });
  await hasRequest(p);
  await start(sibling, { publish: true });
  await ready(sibling);
  assert.match(await message(sibling), /另一个标签页/);
  await ready(p);
  assert.equal(await clicks(p), 1);
  assert.equal(await posts(p), 1);
  assert.equal(await count(p, 'requests'), 1);
});

scenario('切换列表后不再提交旧任务', { latency: 950 }, async p => {
  await start(p, { publish: true });
  await hasRequest(p);
  await p.getByText('精华', { exact: true }).click();
  await ready(p);
  assert.match(await message(p), /列表标签已变化/);
  assert.equal(await clicks(p), 0);
});

scenario('用户试填后手动发布会产生记录，重跑不重复生成', {}, async (p, ctx) => {
  await start(p);
  await ready(p);
  const child = ctx.pages()[1];
  await child.locator('.up-btn').click();
  await p.waitForFunction(() => Object.values(localStorage).includes('done'), null, { polling: 80 });
  await start(p, { publish: true });
  await ready(p);
  assert.equal(await clicks(p), 1);
  assert.equal(await count(p, 'requests'), 1);
});

scenario('验证期间仅等待一次，收到成功提示后才计数', { captcha: true }, async p => {
  await start(p, { publish: true });
  await ready(p);
  assert.equal(await clicks(p), 1);
  assert.equal(await posts(p), 1);
  assert.deepEqual(await states(p), ['done']);
});

scenario('页面明确报错，旧成功提示无效，不重试、不计数', { fail: true, oldSuccess: true }, async p => {
  await start(p, { publish: true });
  await ready(p);
  assert.match(await message(p), /发布失败/);
  assert.equal(await clicks(p), 1);
  assert.equal(await posts(p), 0);
  assert.deepEqual(await states(p), ['pending']);
});

for (const [title, cfg, text, generated] of [
  ['题面不匹配', { mismatch: true }, /题面不一致/, 0],
  ['跨课程详情', { otherCourse: true }, /课程或题号不一致/, 0],
  ['保留已有草稿', { draft: true }, /已有草稿/, 0],
  ['限制发言', { ban: true }, /限制发言/, 0],
  ['占位答案', { answer: 'UNKNOWN' }, /过短或内容未知/, 1],
  ['空返回', { answer: '' }, /过短或内容未知/, 1],
  ['超长回答', { answer: '字'.repeat(501) }, /超过 500/, 1],
  ['网络失败', { network: true }, /无法连接/, 1],
  ['生成超时', { timeout: true }, /生成超时/, 1],
  ['口令错误', { reject: true }, /口令验证失败/, 1],
  ['健康检查未通过', { unhealthy: true }, /健康检查失败/, 0],
  ['非 JSON 响应', { badJSON: true }, /没有返回 JSON/, 0],
]) {
  scenario(title + '时不点击发布', cfg, async p => {
    await start(p, { publish: true });
    await ready(p);
    assert.match(await message(p), text);
    assert.equal(await count(p, 'requests'), generated);
    assert.equal(await clicks(p), 0);
    assert.deepEqual(await states(p), []);
    assert.doesNotMatch(await ui(p, 'panel').textContent(), /TEST_PRIVATE_DIAGNOSTIC|怎样记录叶片|可以每天/);
  });
}

scenario('自定义端口，健康检查不传口令，题目只在一次 POST 中发送口令', {}, async p => {
  await ui(p, 'options').locator('summary').click();
  await ui(p, 'port').fill('65536');
  await ui(p, 'check').click();
  assert.match(await message(p), /65535/);
  assert.equal(await p.evaluate(() => calls.length), 0);
  await ui(p, 'port').fill('45678');
  await ui(p, 'password').click();
  await p.keyboard.type('demo');
  await ui(p, 'check').click();
  await ready(p);
  assert.match(await message(p), /连接正常/);
  await start(p);
  await ready(p);
  const requests = await p.evaluate(() => calls);
  assert.equal(requests.length, 3);
  assert.equal(requests[0].url, 'http://127.0.0.1:45678/health');
  assert.equal(requests[2].url, 'http://127.0.0.1:45678/tiku');
  assert.deepEqual(requests.map(r => r.correctSecret), [false, false, true]);
  assert.ok(requests.every(r => r.anonymous && r.redirect === 'error'));
  assert.deepEqual(requests[2].headers, ['Content-Type']);
  assert.doesNotMatch(await p.evaluate(() => JSON.stringify([localStorage, sessionStorage, gm])), /demo|怎样记录叶片|可以每天/);
});

scenario('取消真实发布确认，不打开新页、不请求模型', { decline: true }, async p => {
  await start(p, { publish: true });
  await ready(p);
  assert.equal(await count(p, 'opened'), 0);
  assert.equal(await p.evaluate(() => calls.length), 0);
});

scenario('不能把“未发布成功”计为成功', { negative: true }, async p => {
  await start(p, { publish: true });
  await ready(p);
  assert.match(await message(p), /发布失败/);
  assert.equal(await posts(p), 0);
  assert.deepEqual(await states(p), ['pending']);
});

scenario('旧版题面记录仍受保护，重置只作用于当前课程', { withId: true }, async p => {
  await p.evaluate(() => {
    let hash = 2166136261;
    for (const letter of data.b) hash = Math.imul(hash ^ letter.charCodeAt(0), 16777619);
    localStorage.setItem('dsh.zhs.discuss.done.v1', JSON.stringify({ ['garden:' + (hash >>> 0).toString(36)]: 1 }));
  });
  await start(p, { publish: true });
  await ready(p);
  assert.equal(await count(p, 'opened'), 0);
  assert.match(await message(p), /跳过 1 题/);
  await ui(p, 'clear').click();
  await p.waitForFunction(() => Object.keys(localStorage).some(k => k.endsWith('.ignoreOld')));
  await start(p);
  await ready(p);
  assert.match(await message(p), /试运行完成/);
  assert.equal(await count(p, 'requests'), 1);
});

scenario('题面相同但题号不同，均可处理，重跑时有题号则不再开页', { withId: true, identical: true, list: ['b', 'c'] }, async p => {
  await start(p, { publish: true });
  await ready(p);
  assert.equal(await posts(p), 2);
  assert.deepEqual(await states(p), ['done', 'done']);
  await start(p, { publish: true });
  await ready(p);
  assert.equal(await count(p, 'opened'), 2);
  assert.equal(await clicks(p), 2);
});

scenario('生成中关闭详情页会取消请求，未发布也不记已答', { latency: 8000 }, async (p, ctx) => {
  await start(p, { publish: true });
  await hasRequest(p);
  await ctx.pages()[1].close();
  await ready(p);
  assert.match(await message(p), /已关闭/);
  assert.equal(await count(p, 'aborts'), 1);
  assert.equal(await clicks(p), 0);
  assert.deepEqual(await states(p), []);
});

scenario('异步打开详情时普通手动打开的另一个标签不能认领任务', { latency: 1200, asyncOpen: true }, async (p, ctx, open) => {
  await start(p, { publish: true });
  await hasRequest(p);
  const other = await open(detail.replace('/b?', '/c?'));
  await ready(p);
  assert.equal(await posts(p), 1);
  assert.equal(await count(p, 'requests'), 1);
  assert.equal(await other.locator('textarea').inputValue(), '');
});

scenario('输入框在生成中被用户编辑则保留草稿', { latency: 1200 }, async (p, ctx) => {
  await start(p, { publish: true });
  await hasRequest(p);
  const box = ctx.pages()[1].locator('textarea');
  await box.fill('自写的示例草稿');
  await ready(p);
  assert.match(await message(p), /已有草稿/);
  assert.equal(await box.inputValue(), '自写的示例草稿');
  assert.equal(await clicks(p), 0);
});

scenario('无入口只在本轮跳过，不写入已答历史', { list: ['a'] }, async p => {
  await start(p);
  await ready(p);
  assert.match(await message(p), /跳过 1 题/);
  assert.deepEqual(await states(p), []);
  assert.equal(await count(p, 'requests'), 0);
});
