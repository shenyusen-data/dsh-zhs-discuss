// ==UserScript==
// @name         DSH 智慧树讨论区自动回答
// @namespace    dsh-ocs-bridge/zhs-discuss
// @version      1.3.0
// @description  在智慧树课程问答中调用本机答题桥，默认仅试填，支持单题、列表连答和提交核对。
// @match        https://qah5.zhihuishu.com/qa.html*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @connect      127.0.0.1
// @run-at       document-idle
// @noframes
// ==/UserScript==

(() => {
  'use strict';

  const ORIGIN = 'https://qah5.zhihuishu.com';
  if (window.top !== window || location.origin !== ORIGIN || location.pathname !== '/qa.html') return;

  const PORT = 38471;
  const PREFIX = 'dsh.zhs.discuss.';
  const TICKET = PREFIX + 'open.v2';
  const LOCK = PREFIX + 'writer.v2';
  const PROMPT = '用中文回答课程讨论题，约80～120字。直接写一段观点和理由，可举例。不要编造个人经历、引用或数据。题意不清只返回 UNKNOWN。';
  const $ = (root, selector) => root.querySelector(selector);
  const all = (root, selector) => Array.from(root.querySelectorAll(selector));
  const norm = value => String(value ?? '').replace(/[\s\u200b\ufeff]+/g, ' ').trim();
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  class Problem extends Error {}
  function fail(message) { throw new Problem(message); }
  function describe(error) {
    // 不透传服务端消息、网页文本、异常堆栈或浏览器路径。
    return error instanceof Problem ? error.message : '操作中断，请核对页面、脚本权限和浏览器存储。';
  }
  function route(win = window) {
    const { origin, pathname, hash } = win.location;
    if (origin !== ORIGIN || pathname !== '/qa.html') return {};
    const [path, query = ''] = hash.split('?');
    const home = /^#\/web\/home\/([^/]+)\/?$/.exec(path);
    const detail = /^#\/web\/questionDetail\/([^/]+)\/([^/]+)\/?$/.exec(path);
    if (!home && !detail) return {};
    const params = new URLSearchParams(query);
    return {
      course: (home || detail)[1], qid: detail?.[2], kind: home ? 'home' : 'detail',
      recruit: params.get('recruitId') || '', role: params.get('role') || '',
    };
  }
  function visible(el) {
    if (!el?.isConnected || !el.getClientRects().length) return false;
    const win = el.ownerDocument.defaultView;
    for (let p = el; p && p.nodeType === 1; p = p.parentElement) {
      const css = win.getComputedStyle(p);
      if (css.display === 'none' || css.visibility === 'hidden' || css.opacity === '0') return false;
    }
    return true;
  }
  function first(root, selector) { return all(root, selector).find(visible); }
  function activeTab() {
    return norm(first(document, '.qa-list-container .tab-item.active .tab-name')?.textContent);
  }
  function titleOf(el) {
    if (!el) return '';
    // 只裁剪尾部的计数栏，保留题干中的数字与“回答”等词。
    return norm(el.innerText || el.textContent)
      .replace(/\s*(?:[·|｜•]\s*)?\d[\d,，.]*\s*万?\+?\s*(?:个)?回答\s*(?:[·|｜•]\s*)?\d[\d,，.]*\s*万?\+?\s*(?:人)?围观(?:\s*[·|｜•]?\s*\d[\d,，.]*\s*(?:点赞|收藏|评论|浏览))*\s*(?:…|\.{3})?$/u, '')
      .trim();
  }
  const comparable = value => norm(value).normalize('NFKC').replace(/\s+/g, '');
  const detailTitle = doc => titleOf(first(doc, '.questionDetail-div .question-content'));
  const editor = doc => first(doc, '.questionDialog .comment-input textarea, .questionDialog textarea');
  const canUse = el => el && !el.disabled && !el.matches('[aria-disabled="true"], .is-disabled, .disabled');
  const readyButton = ta => all(ta.closest('.questionDialog'), '.up-btn.set-btn')
    .find(el => visible(el) && canUse(el) && norm(el.textContent) === '立即发布');
  const captcha = doc => first(doc, '#captchaYidunTest iframe, #captchaYidunTest canvas, .yidun_panel, .yidun_popup, .yidun_modal, iframe[src*="yidun"], iframe[src*="cstaticdun"]');
  const banned = doc => first(doc, '.bannedDialog, .banned-dialog, [class*="bannedov"], [class*="bannded"]');

  // v1 的题面哈希只用于兼容旧记录。不把临时缺少按钮的题永久标成已答。
  function legacyHash(text) {
    let h = 2166136261;
    for (const char of norm(text).split('')) h = Math.imul(h ^ char.charCodeAt(0), 16777619);
    return (h >>> 0).toString(36);
  }
  async function digest(str) {
    const buffer = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
    return [...new Uint8Array(buffer)].map(n => n.toString(16).padStart(2, '0')).join('');
  }
  async function recordFor(course, qid, titles = []) {
    const prefix = PREFIX + 'history.v2.' + await digest(course) + '.';
    const key = prefix + await digest(JSON.stringify([course, qid]));
    return {
      read() {
        const value = localStorage.getItem(key);
        if (value === 'released') return null;
        if (value) return value === 'done' ? 'done' : 'pending';
        if (localStorage.getItem(prefix + 'ignoreOld')) return null;
        const old = JSON.parse(localStorage.getItem(PREFIX + 'done.v1') || '{}');
        return titles.some(t => t && old?.[course + ':' + legacyHash(t)]) ? 'legacy' : null;
      },
      write(value) {
        try {
          localStorage.setItem(key, value);
          if (localStorage.getItem(key) !== value) fail('记录校验失败，请核对本题。');
        } catch { fail('无法保存提交记录，请检查站点存储并核对本题。'); }
      },
    };
  }
  async function exclusive(fn) {
    if (!navigator.locks?.request) fail('浏览器不支持跨标签页互斥，请使用新版 Chromium。');
    return navigator.locks.request(LOCK, { ifAvailable: true }, lock => {
      if (!lock) fail('另一个标签页正在处理，请先停止该任务。');
      return fn();
    });
  }

  // 仅向回环地址发送请求。口令只在发起页的内存中，健康检查不附带口令。
  function bridge(run, question) {
    if (typeof GM_xmlhttpRequest !== 'function') fail('缺少 GM_xmlhttpRequest，请检查脚本管理器授权。');
    const post = question !== undefined;
    const url = new URL('http://127.0.0.1:' + run.port + (post ? '/tiku' : '/health')).href;
    const timeout = post ? 120000 : 6000;
    const payload = post ? {
      title: question, options: '', type: 'completion', reasoningEffort: 'low', systemPrompt: PROMPT,
      ...(run.secret ? { token: run.secret } : {}),
    } : undefined;
    return new Promise((resolve, reject) => {
      let request, settled = false;
      const finish = (error, data) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        run.cancelRequest = null;
        if (error) reject(new Problem(error));
        else resolve(data);
      };
      function cancel(reason) {
        finish(reason);
        try { request?.abort(); } catch { /* 已经结束 */ }
      }
      const network = () => finish('无法连接本机端口 ' + run.port + '，请检查 DSH 和脚本授权。');
      const expired = () => cancel(post ? '生成超时，本题不会自动重试。' : '连接超时，请核对端口。');
      // 某些管理器在 fetch 模式下不执行 timeout。
      const timer = setTimeout(expired, timeout);
      run.cancelRequest = cancel;
      try {
        request = GM_xmlhttpRequest({
          method: post ? 'POST' : 'GET', url, timeout, anonymous: true, redirect: 'error',
          headers: post ? { 'Content-Type': 'application/json; charset=utf-8' } : {},
          data: post ? JSON.stringify(payload) : undefined,
          onerror: network, ontimeout: expired, onabort: () => finish('请求已中止。'),
          onload(res) {
            if (settled) return;
            if (res.finalUrl && res.finalUrl !== url) return finish('答题桥地址发生跳转，已停止。');
            if (res.status === 401 || res.status === 403) return finish('口令验证失败，请核对答题桥口令。');
            if (!res.status) return network();
            if (res.status < 200 || res.status >= 300) return finish('答题桥 HTTP ' + Number(res.status) + '，请检查端口与接口。');
            let json;
            try { json = JSON.parse(res.responseText); }
            catch { return finish('接口没有返回 JSON，请确认端口属于答题桥。'); }
            if (!post) return finish(json?.ok === true ? null : '答题桥健康检查失败。');
            const raw = json?.data?.answer;
            if (json?.code !== 0 || typeof raw !== 'string') return finish('答题桥未生成有效回答，请检查模型设置。');
            const answer = norm(raw).replace(/^(?:答|回答|我的回答)[：:]\s*/, '').replace(/^["“‘']+|["”’']+$/g, '').trim();
            if (answer.length < 4 || /^(?:UNKNOWN\b|NULL\b|UNDEFINED\b|N\/A\b|无法回答|无法确定)/i.test(answer))
              return finish('回答过短或内容未知，已停止。');
            if (answer.length > 500) return finish('回答超过 500 字符，未截断或提交。');
            finish(null, answer);
          },
        });
      } catch { network(); }
    });
  }

  // 列表页是唯一执行方。详情页只报到并提供停止按钮，不能自行认领旧任务。
  let current = null;
  let linked = false;
  const STATUS = PREFIX + 'status';
  const STOP = PREFIX + 'stop';
  function notify(doc, state) {
    doc.dispatchEvent(new CustomEvent(STATUS, { detail: JSON.stringify(state) }));
  }
  function progress(run, text) {
    status(text);
    if (run.childDoc) notify(run.childDoc, { text, active: true });
  }
  function stop(run, reason = '已停止') {
    if (run.stopped) return;
    run.stopped = reason;
    run.cancelRequest?.(reason);
    progress(run, run.sent ? '已点发布，正在核对本题，不再继续。' : reason);
  }
  function originalPage(run) {
    const here = route();
    return here.kind === run.page.kind && here.course === run.page.course &&
      here.qid === run.page.qid && here.recruit === run.page.recruit && here.role === run.page.role &&
      (here.kind !== 'home' || activeTab() === run.tab);
  }
  function guard(run) {
    if (run.stopped) fail(run.stopped);
    if (!originalPage(run)) fail('课程或列表标签已变化，已停止。');
    if (!run.target) return;
    const { win, doc, qid, title, recruit, role } = run.target;
    if (win.closed || doc !== win.document) fail('详情页已关闭或重载，已停止。');
    const there = route(win);
    if (there.qid !== qid || there.course !== run.page.course || there.recruit !== recruit || there.role !== role)
      fail('详情页已关闭或题目已切换，已停止。');
    if (title && comparable(detailTitle(doc)) !== comparable(title)) fail('详情题面已变化，已停止。');
    if (banned(doc)) fail('页面提示限制发言，已停止。');
    if (captcha(doc)) fail('需要人工验证，请处理后重新检查本题。');
  }
  async function wait(run, read, ms, message) {
    const end = Date.now() + ms;
    do {
      guard(run);
      const result = read();
      if (result) return result;
      await sleep(140);
    } while (Date.now() < end);
    guard(run);
    fail(message);
  }
  function announce() {
    // window.open 会在创建同源新窗口时复制发起页的 sessionStorage。
    // 仅传一次性随机号，不传网址、题面、回答或口令。
    if (!window.opener || route().kind !== 'detail') return;
    let ticket;
    try {
      ticket = sessionStorage.getItem(TICKET);
      if (!ticket) return;
      sessionStorage.removeItem(TICKET);
      window.opener.postMessage({ type: TICKET, ticket }, ORIGIN);
    } catch { /* 无法联系发起页时保持手动模式 */ }
  }
  async function openDetail(run, item) {
    const ticket = crypto.randomUUID();
    let child;
    function receive(event) {
      if (child || event.origin !== ORIGIN || event.data?.type !== TICKET ||
          event.data.ticket !== ticket || event.source?.opener !== window) return;
      child = event.source;
    }
    window.addEventListener('message', receive);
    try {
      sessionStorage.setItem(TICKET, ticket);
      item.el.click();
      const win = await wait(run, () => child, 16000, '详情页未连接，请检查弹窗权限和脚本注入，或改用详情页单题。');
      const there = route(win);
      if (!there.qid || there.course !== run.page.course ||
          (there.recruit && run.page.recruit && there.recruit !== run.page.recruit) ||
          (there.role && run.page.role && there.role !== run.page.role) ||
          (item.qid && there.qid !== item.qid)) fail('课程或题号不一致，未处理新标签页。');
      const doc = win.document;
      run.childDoc = doc;
      run.onStop = () => stop(run);
      doc.addEventListener(STOP, run.onStop);
      progress(run, '已连接列表，正在核对题目…');
      return win;
    } finally {
      window.removeEventListener('message', receive);
      if (sessionStorage.getItem(TICKET) === ticket) sessionStorage.removeItem(TICKET);
    }
  }
  function releaseChild(run, text, close = false, preview = false) {
    if (run.childDoc) {
      const doc = run.childDoc;
      doc.removeEventListener(STOP, run.onStop);
      run.childDoc = null;
      try {
        notify(doc, { active: false, text, preview });
        if (close && run.target?.win.document === doc) run.target.win.close();
      } catch { /* 对方可能已经关页 */ }
    } else if (preview) watchManual();
    run.target = null;
  }

  // 点击前订阅页面提示。只接纳新增或内容变化的消息，旧成功提示和弹窗消失都不能证明成功。
  const MESSAGES = '.el-message__content, .el-message, [role="alert"], .el-notification__content';
  function watchResult(doc, ta, onCaptcha) {
    const existing = new Map(all(doc, MESSAGES).map(el => [el, norm(el.textContent)]));
    let finish;
    const outcome = new Promise(resolve => { finish = resolve; });
    const start = Date.now();
    let ended = false, closedAt = 0, verifying = false, successAt = 0, interval;
    const observer = new MutationObserver(check);
    function end(state) {
      if (ended) return;
      ended = true;
      observer.disconnect();
      clearInterval(interval);
      finish(state);
    }
    function check() {
      if (ended) return;
      try {
        if (!doc.defaultView || doc.defaultView.closed || doc.defaultView.document !== doc) return end('unknown');
        const now = Date.now();
        const messages = all(doc, MESSAGES).filter(el => {
          const content = norm(el.textContent);
          return content && existing.get(el) !== content && visible(el);
        });
        if (banned(doc) || messages.some(el =>
          el.closest('.el-message--error, .el-message--warning') ||
          /失败|错误|重复|已回答|已答过|禁言|违规|不能|字数|不足|过长|频繁|稍后|重试|未登录|未成功|不成功|达到上限|未能?发布|没有发布|请登录/.test(el.textContent)
        )) return end('error');
        if (captcha(doc)) {
          if (!verifying) onCaptcha();
          verifying = true;
          closedAt = 0;
          successAt = 0;
        } else {
          if (!successAt && messages.some(el =>
            /^(?:您的?|本条)?(?:回答|回复|评论)?\s*发布成功(?:$|[\s！!。.,，、；~～])/.test(norm(el.textContent))
          )) successAt = now;
          if (successAt && now - successAt >= 350) return end('done');
          if (!visible(ta) && !closedAt) closedAt = now;
          if (closedAt && now - closedAt > 3500 && !successAt) return end('unknown');
        }
        if (now - start >= (verifying ? 180000 : 20000)) end('unknown');
      } catch { end('unknown'); }
    }
    observer.observe(doc.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class', 'style'] });
    interval = setInterval(check, 160);
    return { outcome, check, disconnect: () => end('unknown') };
  }

  function finishPost(result, record) {
    if (result === 'done') {
      record.write('done');
      return;
    }
    if (result === 'error') fail('页面提示发布失败或受限。本题已保护，请到“我的回答”核对。');
    fail('未收到新的发布成功提示。本题待核对，请查看“我的回答”，不要重复提交。');
  }

  async function publish(run, ta, answer, record) {
    const { doc } = run.target;
    const button = await wait(run, () => {
      if (editor(doc) !== ta || ta.value !== answer) fail('输入框已变化，保留当前内容，未发布。');
      return readyButton(ta);
    }, 6000, '发布按钮不可用，请检查内容或登录状态。');
    if (record.read()) fail('本题已有提交记录，请先核对。');
    const watcher = watchResult(doc, ta, () => progress(run, '请手动完成验证，脚本仅等待结果。'));
    try {
      guard(run);
      if (editor(doc) !== ta || ta.value !== answer || readyButton(ta) !== button) fail('提交条件已变化，未发布。');
      // 同一同步步骤中先写保护记录再单击。之后即使页面关闭也不自动重试。
      record.write('pending');
      run.sent = true;
      button.click();
      progress(run, '已点击发布，正在等待确认…');
      watcher.check();
      finishPost(await watcher.outcome, record);
    } finally {
      watcher.disconnect();
      run.sent = false;
    }
  }

  // 试填后若用户手动提交，也按同样的规则记账；这个监听器不会点击按钮。
  let unwatch = () => {};
  async function watchManual() {
    unwatch();
    const page = route();
    const ta = editor(document);
    if (!ta || !page.qid) return;
    const record = await recordFor(page.course, page.qid);
    const onClick = async event => {
      if (!event.isTrusted || event.target.closest('.up-btn') !== readyButton(ta) ||
          route().qid !== page.qid || route().course !== page.course) return;
      unwatch();
      try {
        record.write('pending');
        const watcher = watchResult(document, ta, () => status('请手动完成验证。'));
        status('正在核对手动提交结果…');
        finishPost(await watcher.outcome, record);
        status('手动发布成功，已记录。');
      } catch (error) { status(describe(error), true); }
    };
    document.addEventListener('click', onClick, true);
    unwatch = () => document.removeEventListener('click', onClick, true);
  }

  async function answer(run, win, item) {
    const doc = win.document;
    const { course, qid, recruit, role } = route(win);
    const target = run.target = { win, doc, qid, recruit, role };
    const title = await wait(run, () => detailTitle(doc), 15000, '没有读到题面，请检查登录状态或页面结构。');
    target.title = title;
    if (item && comparable(item.title) !== comparable(title)) fail('列表与详情题面不一致，未生成或发布。');
    const raw = first(doc, '.questionDetail-div .question-content').textContent;
    const record = await recordFor(course, qid, [title, raw, item?.raw]);
    guard(run);
    const previous = record.read();
    if (previous) return previous === 'done' ? 'recorded' : previous;

    let ta = editor(doc);
    if (!ta) {
      const until = Date.now() + 2400;
      const action = await wait(run, () => {
        const button = first(doc, '.my-answer-btn');
        if (canUse(button)) return button;
        return Date.now() >= until ? 'skip' : null;
      }, 6500, '等待回答入口超时。');
      if (action === 'skip') return 'skip';
      guard(run);
      action.click();
      ta = await wait(run, () => editor(doc), 12000, '回答框没有打开，请核对登录状态与发言权限。');
    }
    const untouched = () => {
      guard(run);
      if (editor(doc) !== ta || ta.disabled || ta.readOnly || ta.value.length)
        fail('回答框不可用或已有草稿，未覆盖原文。');
    };
    untouched();
    progress(run, '正在生成回答…');
    const monitor = setInterval(() => {
      try { guard(run); }
      catch (error) { stop(run, describe(error)); }
    }, 400);
    let answer;
    try { answer = await bridge(run, title); }
    finally { clearInterval(monitor); }
    untouched();
    if (ta.maxLength >= 0 && answer.length > ta.maxLength) fail('回答超过输入框字数限制，未提交。');
    const setter = Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, 'value').set;
    setter.call(ta, answer);
    ta.dispatchEvent(new win.Event('input', { bubbles: true }));
    ta.dispatchEvent(new win.Event('change', { bubbles: true }));
    if (ta.value !== answer || editor(doc) !== ta) fail('填写后页面内容变动，未提交。');
    if (run.preview) return 'preview';
    await publish(run, ta, answer, record);
    return 'done';
  }

  const labels = {
    done: '已确认发布成功', skip: '未见回答入口，仅本轮跳过', pending: '上次提交待核对，已跳过',
    legacy: '有旧版题面记录，已跳过', recorded: '已确认答过，已跳过',
    preview: '试运行完成，已填入回答，未发布。',
  };

  function candidates() {
    return all(document, '.qa-list-container .question-item .question-content')
      .filter(el => visible(el) && !el.closest('.assist-item'))
      .map(el => {
        const row = el.closest('.question-item');
        return { el, raw: el.textContent, title: titleOf(el), qid: row.dataset.questionId || row.dataset.qid || '' };
      }).filter(item => item.title);
  }
  async function processQuestions(run) {
    progress(run, '正在检查答题桥…');
    await bridge(run);
    guard(run);
    if (run.check) return '连接正常，仅检查了 /health，未验证口令或模型。';
    const single = run.page.kind === 'detail';
    const queue = single ? [null] : await wait(run, () => {
      const rows = candidates();
      return rows.length && rows;
    }, 12000, '当前列表没有可读的题目，请等待页面加载。');
    let count = 0, skipped = 0, pending = 0;
    for (const [index, item] of queue.entries()) {
      guard(run);
      if (item) {
        if (!visible(item.el) || titleOf(item.el) !== item.title) fail('列表内容已变化，请核对后重新开始。');
        progress(run, '核对第 ' + (index + 1) + ' / ' + queue.length + ' 题，已发布 ' + count + ' 题。');
      }
      // 有明确题号时可以直接跳过。无题号的列表必须进详情核对，避免同名题相互覆盖。
      const known = item?.qid && (await recordFor(run.page.course, item.qid, [item.title, item.raw])).read();
      guard(run);
      const result = known ? (known === 'done' ? 'recorded' : known) :
        await answer(run, single ? window : await openDetail(run, item), item);
      const text = labels[result];
      log(text);
      releaseChild(run, text, !single && result !== 'preview', result === 'preview');
      if (single || result === 'preview') return text;
      if (result === 'done') count++;
      else {
        skipped++;
        if (result === 'pending') pending++;
      }
      if (run.stopped || count >= run.max) break;
      if (result === 'done' && index + 1 < queue.length && run.delay) {
        const end = Date.now() + run.delay * 1000;
        progress(run, '已发布 ' + count + ' 题，等待 ' + run.delay + ' 秒…');
        while (Date.now() < end && !run.stopped) {
          guard(run);
          await sleep(Math.min(250, end - Date.now()));
        }
      }
    }
    return (run.stopped || '本轮完成') + '，发布 ' + count + ' 题，跳过 ' + skipped + ' 题' +
      (pending ? '（含待核对 ' + pending + ' 题）' : '') + '。';
  }

  async function start(check) {
    if (current || linked) return;
    let run;
    try {
      const page = route();
      if (!check && !page.kind) fail('请进入课程问答列表或题目详情。');
      const single = page.kind === 'detail';
      const port = number('port', 1, 65535, '端口');
      const max = check || single ? 1 : number('max', 1, 100, '最多回答');
      const delay = check || single ? 0 : number('delay', 0, 3600, '题间隔');
      const preview = ui('dry').checked;
      if (!check && !preview) {
        if (!window.confirm('将以当前登录账号在' + (single ? '本题' : '当前列表') +
            '实际发布最多 ' + max + ' 条自动生成的回答。提交后停止无法撤回，确认开始吗？')) return;
      }
      if (typeof GM_setValue === 'function') GM_setValue('bridgePort', port);
      run = current = {
        page, port, check, max, delay, preview, tab: activeTab(),
        secret: check ? '' : password.value, stopped: '', sent: false,
      };
      if (!check) password.value = '';
      refresh();
      const result = check ? await processQuestions(run) : await exclusive(() => processQuestions(run));
      status(result);
    } catch (error) {
      const text = describe(error);
      status(text, !run?.stopped);
      if (run) releaseChild(run, text);
    } finally {
      if (run) {
        run.secret = '';
        current = null;
        ui('dry').checked = true;
      }
      refresh();
    }
  }

  async function resetRecords() {
    if (current || linked) return;
    try {
      await exclusive(async () => {
        const page = route();
        if (!page.course) fail('请先进入课程。');
        if (page.qid) {
          const record = await recordFor(page.course, page.qid, [detailTitle(document)]);
          if (!record.read()) return status('本题没有保护记录。');
          if (!confirm('解除本题的本地防重保护后可以再次提交，不会删除网站回答。请先核实“我的回答”中确实没有该条。确认解除吗？')) return;
          record.write('released');
          return status('已解除本题保护，请先试填。');
        }
        if (!confirm('将重置本课程全部已答和待核对标记，并忽略旧版记录。以后可能重复提交，不会删除网站回答。确认重置吗？')) return;
        const prefix = PREFIX + 'history.v2.' + await digest(page.course) + '.';
        for (const key of Object.keys(localStorage)) if (key.startsWith(prefix)) localStorage.removeItem(key);
        localStorage.setItem(prefix + 'ignoreOld', '1');
        status('本课程记录已重置。');
      });
    } catch (error) { status(describe(error), true); }
  }

  // 面板与网页样式隔离。口令框使用独立的关闭式 Shadow DOM，不回填、不持久化。
  let view, password;
  const ui = name => view.getElementById('dsh-discuss-' + name);
  function number(name, min, max, label) {
    const value = ui(name).value.trim();
    if (!/^\d+$/.test(value) || +value < min || +value > max)
      fail(label + '应为 ' + min + ' 到 ' + max + ' 之间的整数。');
    return +value;
  }
  function log(message) {
    const list = ui('logs');
    const line = document.createElement('li');
    line.textContent = new Date().toLocaleTimeString('zh-CN', { hour12: false }) + '  ' + message;
    list.prepend(line);
    if (list.childElementCount > 8) list.lastChild.remove();
  }
  function status(text, error = false) {
    ui('status').textContent = text;
    ui('status').classList.toggle('error', error);
    if (error) {
      ui('panel').hidden = false;
      log(text);
    }
  }
  function refresh() {
    const busy = !!current || linked;
    const kind = route().kind;
    const preview = ui('dry').checked;
    ui('batch').hidden = kind !== 'home';
    ui('start').hidden = kind !== 'home';
    ui('single').hidden = kind !== 'detail';
    ui('start').textContent = preview ? '试填一道' : '自动连答';
    ui('single').textContent = preview ? '试填当前题' : '发布当前题';
    ui('clear').textContent = kind === 'detail' ? '解除本题保护' : '重置本课程记录';
    ui('note').textContent = preview ? '只填写，停留在第一道可回答的题目。' : '会实际提交回答，开始前需确认。';
    for (const name of ['start', 'single', 'clear', 'check', 'max', 'delay', 'dry', 'port']) ui(name).disabled = busy;
    password.disabled = busy;
    ui('stop').disabled = !busy;
    ui('fab').classList.toggle('busy', busy);
    ui('fab').textContent = busy ? '处理中' : '问答';
    ui('mode').textContent = linked ? '由列表控制' : kind === 'home' ? '列表' : kind === 'detail' ? '单题' : '待进入问答';
    ui('settings').hidden = linked;
    ui('options').hidden = linked;
  }
  function mount() {
    const root = document.createElement('div');
    root.id = 'dsh-discuss-root';
    view = root.attachShadow({ mode: 'open' });
    view.innerHTML = `
      <style>
        :host{all:initial;position:fixed;right:18px;bottom:18px;z-index:2147483600;font:14px/1.55 system-ui,"Microsoft YaHei",sans-serif;color:#192d3d}
        *{box-sizing:border-box} [hidden]{display:none!important}
        section{width:min(334px,calc(100vw - 36px));max-height:calc(100vh - 100px);overflow:auto;border:1px solid #d9e5ed;
          background:#fff;border-radius:18px;margin-bottom:10px;padding:18px;box-shadow:0 10px 44px #122f4a26}
        header,.row{display:flex;align-items:center;gap:10px} header{margin-bottom:14px} b{font-size:17px;letter-spacing:.03em}
        small{background:#e7f5f2;color:#106659;padding:2px 8px;border-radius:6px;font-size:12px}
        label,.row>*{flex:1}label{display:block;font-size:13px;color:#385269}
        input[type=number]{display:block;width:100%;border-radius:7px;border:1px solid #c8d6df;padding:7px 9px;margin-top:5px;font:inherit}
        input[type=checkbox]{accent-color:#11776e;margin:0 7px 0 0;vertical-align:middle;width:15px;height:15px}
        button{appearance:none;cursor:pointer;border:0;border-radius:9px;padding:9px 12px;color:#244b61;background:#eaf0f4;font:inherit;font-weight:600}
        button:hover:enabled{filter:brightness(.94)} button:disabled{opacity:.5;cursor:default}
        button.primary,#dsh-discuss-fab{background:#116e65;color:white}
        #dsh-discuss-fab{display:block;margin-left:auto;border-radius:24px;padding:12px 18px;box-shadow:0 4px 16px #132d412b}
        #dsh-discuss-fab.busy{background:#234b78} #dsh-discuss-stop{flex:.55;color:#993d39;background:#fff0ed}
        #dsh-discuss-dry:not(:checked)~span{color:#923e22}
        #dsh-discuss-status{font-size:13px;color:#115d55;background:#edf8f5;border-radius:9px;padding:10px 12px;margin-top:12px;overflow-wrap:anywhere}
        #dsh-discuss-status.error{color:#993d39;background:#fff0ed}
        .toggle{margin-top:14px;font-weight:600} p,ol{margin:4px 0 12px;color:#586d7f;font-size:12px}
        summary{cursor:pointer;color:#36596d;font-size:13px}details{padding-top:12px;border-top:1px solid #e7edf1;margin-top:12px}
        details .row{margin-top:8px;align-items:end}#dsh-discuss-check{flex:none;font-size:13px}
        ol{list-style:none;padding:0;margin:6px 0 0;font-variant-numeric:tabular-nums;white-space:pre-wrap}
        #dsh-discuss-clear{font-weight:400;background:none;color:#526779;font-size:12px;padding:9px 0 0}
      </style>
      <section id="dsh-discuss-panel" hidden aria-label="讨论区助手">
        <header><b>讨论区助手</b><small id="dsh-discuss-mode"></small></header>
        <div id="dsh-discuss-settings">
          <div class="row" id="dsh-discuss-batch">
            <label>最多回答（题）<input id="dsh-discuss-max" type="number" min="1" max="100" value="5"></label>
            <label>间隔（秒）<input id="dsh-discuss-delay" type="number" min="0" max="3600" value="20"></label>
          </div>
          <label class="toggle"><input id="dsh-discuss-dry" type="checkbox" checked><span>只填充，不发布</span></label>
          <p id="dsh-discuss-note"></p>
        </div>
        <div class="row">
          <button id="dsh-discuss-start" class="primary">试填一道</button>
          <button id="dsh-discuss-single" class="primary">试填当前题</button>
          <button id="dsh-discuss-stop" disabled>停止</button>
        </div>
        <div id="dsh-discuss-status" role="status">先检查连接，再试填一道。</div>
        <details id="dsh-discuss-options">
          <summary>答题桥设置 · 127.0.0.1</summary>
          <div class="row">
            <label>端口<input id="dsh-discuss-port" type="number" min="1" max="65535"></label>
            <button id="dsh-discuss-check">测试连接</button>
          </div>
          <div id="dsh-discuss-password"></div>
          <p>口令仅用于本轮。测试连接不发送题目或口令。</p>
        </details>
        <details><summary>最近操作</summary><ol id="dsh-discuss-logs"></ol></details>
        <button id="dsh-discuss-clear">重置本课程记录</button>
      </section>
      <button id="dsh-discuss-fab" aria-label="切换讨论区助手">问答</button>`;
    password = document.createElement('input');
    password.type = 'password';
    password.autocomplete = 'off';
    password.placeholder = '答题桥口令（可选）';
    password.setAttribute('aria-label', '答题桥口令');
    password.style.cssText = 'box-sizing:border-box;width:100%;border:1px solid #c8d6df;padding:8px;border-radius:7px;margin:10px 0 2px;font:13px system-ui';
    ui('password').attachShadow({ mode: 'closed' }).append(password);
    document.body.append(root);
    ui('port').value = typeof GM_getValue === 'function' ? GM_getValue('bridgePort', PORT) : PORT;
    ui('fab').onclick = () => { ui('panel').hidden = !ui('panel').hidden; };
    ui('dry').onchange = refresh;
    for (const name of ['start', 'single', 'check']) {
      ui(name).onclick = event => { if (event.isTrusted) start(name === 'check'); };
    }
    ui('stop').onclick = () => {
      if (current) stop(current);
      if (linked) document.dispatchEvent(new Event(STOP));
    };
    ui('clear').onclick = event => { if (event.isTrusted) resetRecords(); };
    document.addEventListener(STATUS, event => {
      if (current || !window.opener || typeof event.detail !== 'string') return;
      const state = JSON.parse(event.detail);
      linked = !!state.active;
      status(state.text);
      if (state.preview) watchManual();
      refresh();
    });
    window.addEventListener('pagehide', () => {
      if (current) stop(current);
      password.value = '';
      unwatch();
    });
    window.addEventListener('hashchange', () => {
      if (current && !originalPage(current)) stop(current, '页面已切换，已停止。');
      unwatch();
      refresh();
      announce();
    });
    refresh();
    announce();
  }

  function boot() {
    if (!document.getElementById('dsh-discuss-root')) mount();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
})();
