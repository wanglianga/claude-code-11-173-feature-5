// 既有家具归位工作台（question 173-5）Chromium 验证脚本（Playwright）。
//
// 完整复刻题面序列：
//   目录冷开 -> 键盘打开 A01 流转历史 -> 逐条到第 30、31 条（跨段）->
//   切 A02 并读末条（须为 A02 · 180 · TMP，不得串成 A01/E17）->
//   切回 A01 再开历史须恢复到离开前所在段（第 2 段 31–60，游标 31）->
//   返回 A02 目录入口且焦点回到 #A02 -> 实际确认 A02 归位 ->
//   无标签椅被拒、同号复核无新增回执、逐件确认 A01/A03/A04/A05 ->
//   五件已归且 G06 待归（TMP）。
//
// 全程用 MutationObserver + 4ms 采样统计挂在 DOM 的 li[data-history-row] 峰值
// （#lines 可见段 + #parked 隐藏段都计入），硬上限 70。
// 运行：node verify.mjs（优先解析 tests/node_modules 的 playwright；
//       若未 npm install，则回退到本机全局预装的 /opt/node-22/lib/node_modules/playwright）。
//       也可用 BASE_URL 改地址。
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const BASE = process.env.BASE_URL || 'http://127.0.0.1:8080';
const ROW_CAP = 70;

const results = {
  startedAt: new Date().toISOString(),
  base: BASE,
  question: '173-5',
  checks: [],
  metrics: {},
  coldProbe: null,
  scenario: null,
};
let failures = 0;

function check(name, ok, detail = '') {
  results.checks.push({ name, ok: !!ok, detail: String(detail) });
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
}

async function loadPlaywright() {
  try {
    return await import('playwright');
  } catch {
    return await import(pathToFileURL('/opt/node-22/lib/node_modules/playwright/index.js').href);
  }
}

// 页面侧常驻计量：从首个文档开始采样历史条目与全部 <li> 的 DOM 峰值。
const CAP_MONITOR = `
  window.__cap = { maxHist: 0, maxAllLi: 0, ticks: 0, mutations: 0, histSeries: [] };
  const histCount = () => document.querySelectorAll('li[data-history-row]').length;
  const allLiCount = () => document.querySelectorAll('li').length;
  const sample = () => {
    const h = histCount(), a = allLiCount();
    if (h > window.__cap.maxHist) { window.__cap.maxHist = h; window.__cap.histSeries.push({ t: performance.now(), h }); }
    if (a > window.__cap.maxAllLi) window.__cap.maxAllLi = a;
    window.__cap.ticks += 1;
  };
  setInterval(sample, 4);
  sample();
  const startObserver = () => {
    try {
      new MutationObserver(() => { window.__cap.mutations += 1; sample(); })
        .observe(document, { childList: true, subtree: true });
    } catch (e) { window.__cap.observerError = String(e); }
  };
  if (document.documentElement) startObserver();
  else document.addEventListener('readystatechange', startObserver, { once: true });
`;

async function readHistoryData() {
  const resp = await fetch(`${BASE}/history.json`);
  if (!resp.ok) throw new Error(`无法读取 history.json: ${resp.status}`);
  return resp.json();
}

// ---------- 一、目录冷开 / 懒加载探针（禁缓存真冷开） ----------
async function coldOpenProbe(browser, history) {
  const context = await browser.newContext({ cacheEnabled: false });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const paths = [];
  page.on('response', (r) => paths.push(new URL(r.url()).pathname));

  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#catalog .dir-item', { timeout: 8000 });
  await page.waitForFunction(() => window.__furniture && window.__furniture.version, { timeout: 8000 });

  const dirIds = await page.$$eval('#catalog .dir-item', (bs) => bs.map((b) => b.dataset.item));
  check('[冷开] 目录一次性列出六件家具标签', dirIds.length === 6 &&
    ['A01', 'A02', 'A03', 'A04', 'A05', 'G06'].every((id) => dirIds.includes(id)),
    dirIds.join(','));

  const identity = await page.evaluate(() => ({
    room: document.getElementById('room-context').textContent,
    resident: document.getElementById('resident').textContent,
    foreman: document.getElementById('foreman').textContent,
    identityText: document.querySelector('.identity').textContent,
    h1: document.querySelector('h1').textContent,
  }));
  check('[冷开] 沿用房间号 E17 / 东卧室', identity.room.includes('E17') && identity.room.includes('东卧室'), identity.room);
  check('[冷开] 沿用住户身份', identity.identityText.includes('住户') && identity.resident.includes('林晚晴'), identity.resident);
  check('[冷开] 沿用工长身份（HJ-E17）', identity.identityText.includes('工长') && identity.foreman.includes('赵磊') && identity.foreman.includes('HJ-E17'), identity.foreman);
  check('[冷开] 标题为既有家具归位工作台', identity.h1.includes('既有家具归位'), identity.h1);

  const coldRows = await page.locator('li[data-history-row]').count();
  check('[冷开] 目录冷开不挂载任何历史条目（0 行）', coldRows === 0, `rows=${coldRows}`);
  check('[冷开] 冷开阶段未请求 history.json（历史懒加载）', !paths.includes('/history.json'), paths.join(', '));
  check('[冷开] 冷开无页面脚本错误', errors.length === 0, errors.join(' | '));

  // 键盘打开 A01 并直达末条，确认冷开上下文数据正确（末条 E17）。
  await page.focus('#A01');
  await page.keyboard.press('Enter');
  await page.focus('#read');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#lines li[data-n="1"]', { timeout: 8000 });
  await page.keyboard.press('End');
  await page.waitForFunction(() => document.querySelector('#lines li[aria-current="true"]')?.dataset.n === '180', { timeout: 5000 });
  const a01Last = await page.locator('#lines li[aria-current="true"]').textContent();
  check('[冷开] 键盘打开 A01 并 End 到末条为 A01 · 180 · E17', a01Last.trim() === history.A01[179], a01Last.trim());
  check('[冷开] 打开历史后才请求 history.json（恰好一次）', paths.filter((p) => p === '/history.json').length === 1,
    paths.filter((p) => p.includes('history')).join(','));

  await page.screenshot({ path: join(HERE, 'results', 'shot-cold-a01-end.png'), fullPage: true });
  await context.close();
  results.coldProbe = { dirIds, paths, errors, a01Last: a01Last.trim() };
}

// ---------- 二、题面主序列 + 全程 DOM 行上限采样 ----------
async function mainScenario(browser, history) {
  const context = await browser.newContext({ cacheEnabled: false });
  await context.addInitScript(CAP_MONITOR);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + String(e)));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    // 忽略静态服务器下 favicon 等资源 404 的浏览器资源日志，脚本错误以 pageerror 为准。
    if (/Failed to load resource|favicon|ERR_|404/.test(text)) return;
    errors.push('console.error: ' + text);
  });

  await page.goto(`${BASE}/?reset=1`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#catalog .dir-item', { timeout: 8000 });
  await page.waitForFunction(() => window.__furniture, { timeout: 8000 });
  await page.waitForTimeout(120); // 让初始采样跑几轮

  const capAt = () => page.evaluate(() => ({ ...window.__cap }));
  const histRowCount = () => page.locator('li[data-history-row]').count();
  const activeN = () => page.locator('#lines li[aria-current="true"]').getAttribute('data-n');
  const readout = () => page.locator('#pos-readout').textContent();

  // 1) 键盘打开 A01 历史 -----------------------------------------------------
  await page.focus('#A01');
  await page.keyboard.press('Enter');
  await page.focus('#read');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#lines li[data-item="A01"][data-n="1"]', { timeout: 8000 });
  await page.waitForFunction(() => document.getElementById('pos-readout').textContent.includes('第 1 / 180'), { timeout: 5000 });
  check('[序列] 键盘打开 A01 流转历史，首条为 A01 · 001',
    (await page.locator('#lines li[data-n="1"]').textContent()).trim() === history.A01[0],
    (await page.locator('#lines li[data-n="1"]').textContent()).trim());
  check('[兼容] 历史行同时带旧版 data-history 与新版 data-history-row 标记（首段 30 行）',
    await page.locator('#lines li[data-history][data-history-row]').count() === 30,
    `both=${await page.locator('#lines li[data-history][data-history-row]').count()} legacyOnly=${await page.locator('#lines li[data-history]:not([data-history-row])').count()}`);

  // 2) 逐条到第 30 条 -------------------------------------------------------
  for (let i = 0; i < 29; i += 1) await page.keyboard.press('ArrowDown');
  await page.waitForFunction(() => document.querySelector('#lines li[aria-current="true"]')?.dataset.n === '30', { timeout: 5000 });
  const n30Text = (await page.locator('#lines li[aria-current="true"]').textContent()).trim();
  check('[序列] 键盘逐条到达第 30 条（第 1 段末）', (await activeN()) === '30' && n30Text === history.A01[29], `n=${await activeN()} ${n30Text}`);
  check('[序列] 第 30 条仍在首段 30 行窗口内', (await readout()).includes('第 1 段（1–30）'), await readout());

  // 3) 再按一次到第 31 条（跨段，重建第 2 段）------------------------------
  await page.keyboard.press('ArrowDown');
  await page.waitForFunction(() => document.querySelector('#lines li[aria-current="true"]')?.dataset.n === '31', { timeout: 5000 });
  const n31Text = (await page.locator('#lines li[aria-current="true"]').textContent()).trim();
  check('[序列] 再按 ↓ 到达第 31 条（进入第 2 段）', (await activeN()) === '31' && n31Text === history.A01[30], `n=${await activeN()} ${n31Text}`);
  const ro31 = await readout();
  check('[序列] 读数显示第 31/180 · 第 2 段（31–60）', ro31.includes('第 31 / 180') && ro31.includes('第 2 段（31–60）'), ro31);
  const seg2Rows = await page.$$eval('#lines li[data-history-row]', (ls) => ls.map((l) => Number(l.dataset.n)));
  check('[序列] 第 2 段仅挂载 30 行且条号为 31–60', seg2Rows.length === 30 && seg2Rows[0] === 31 && seg2Rows[29] === 60,
    `count=${seg2Rows.length} range=${seg2Rows[0]}–${seg2Rows[29]}`);
  check('[序列] 第 31 条所在行持有焦点（键盘续读位置）',
    await page.evaluate(() => document.activeElement?.dataset?.n === '31' && document.activeElement?.dataset?.item === 'A01'),
    await page.evaluate(() => `${document.activeElement?.tagName}#${document.activeElement?.id} n=${document.activeElement?.dataset?.n}`));
  await page.screenshot({ path: join(HERE, 'results', 'shot-a01-n31-seg2.png'), fullPage: true });

  // 4) 暂离 A01，切到 A02 --------------------------------------------------
  await page.focus('#A02');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.getElementById('history').hidden === true, { timeout: 5000 });
  await page.waitForFunction(() => window.__furniture.state().parked?.item === 'A01', { timeout: 5000 });
  const leaveRetained = await page.locator('#parked li[data-history-row][data-item="A01"]').count();
  const parkedState = await page.evaluate(() => window.__furniture.state().parked);
  const metricsAfterLeave = await page.evaluate(() => ({
    leave: window.__furniture.metrics.leaveRetainedRows,
    a01Leave: window.__furniture.metrics.a01LeaveRetainedRows,
  }));
  results.metrics.leaveRetainedRows = leaveRetained;
  check('[计量] 暂离 A01 时保留（隐藏 #parked）行数 = 30', leaveRetained === 30,
    `parkedDom=${leaveRetained} hook=${metricsAfterLeave.leave} a01Event=${metricsAfterLeave.a01Leave} state=${JSON.stringify(parkedState)}`);
  check('[切件] 目录当前选中 A02，历史面板已收起', (await page.textContent('#chosen')).includes('A02'), await page.textContent('#chosen'));
  await page.screenshot({ path: join(HERE, 'results', 'shot-switched-a02.png'), fullPage: true });

  // 5) 打开 A02 并读末条 ----------------------------------------------------
  await page.focus('#read');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#lines li[data-item="A02"][data-n="1"]', { timeout: 8000 });
  await page.keyboard.press('End');
  await page.waitForFunction(() => document.querySelector('#lines li[aria-current="true"]')?.dataset.n === '180', { timeout: 5000 });
  const a02LastText = (await page.locator('#lines li[aria-current="true"]').textContent()).trim();
  const roA02 = await readout();
  check('[A02] 末条严格是 A02 · 180 · TMP（数据隔离，不串 A01/E17）',
    a02LastText === history.A02[179] && a02LastText.includes('A02 · 180 · TMP') && !a02LastText.includes('E17'),
    a02LastText);
  check('[A02] 读数为第 180/180 · 第 6 段（151–180）且末条地点 TMP',
    roA02.includes('第 180 / 180') && roA02.includes('第 6 段（151–180）') && roA02.includes('TMP'), roA02);
  const a02VisibleItems = await page.$$eval('#lines li[data-history-row]', (ls) => [...new Set(ls.map((l) => l.dataset.item))]);
  check('[A02] 当前段所有行都属于 A02（无 A01 串件）', a02VisibleItems.length === 1 && a02VisibleItems[0] === 'A02',
    a02VisibleItems.join(','));
  const rowsAtA02Last = await histRowCount();
  check('[上限] A02 末段浏览时 DOM 历史条目 = 可见30 + 隐藏保留30 = 60 ≤ 70', rowsAtA02Last === 60, `rows=${rowsAtA02Last}`);
  await page.screenshot({ path: join(HERE, 'results', 'shot-a02-last-tmp.png'), fullPage: true });

  // 6) 切回 A01 -------------------------------------------------------------
  await page.focus('#A01');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.getElementById('history').hidden === true, { timeout: 5000 });
  const parkedAfterBack = await page.$$eval('#parked li[data-history-row]', (ls) => ({
    total: ls.length,
    items: [...new Set(ls.map((l) => l.dataset.item))],
  }));
  check('[切回] 切回 A01 时隐藏保留段换为 A02 的 30 行，旧 A01 暂存节点已释放',
    parkedAfterBack.total === 30 && parkedAfterBack.items.length === 1 && parkedAfterBack.items[0] === 'A02',
    JSON.stringify(parkedAfterBack));

  // 在“恢复打开”前安装独立的新建行计数器（MutationObserver）。
  await page.evaluate(() => {
    window.__restoreAdded = 0;
    const obs = new MutationObserver((muts) => {
      for (const m of muts) for (const n of m.addedNodes) {
        if (n.nodeType === 1 && n.matches && n.matches('li[data-history-row]')) window.__restoreAdded += 1;
      }
    });
    obs.observe(document.getElementById('lines'), { childList: true });
    window.__restoreObs = obs;
  });

  // 7) 重新打开 A01：必须恢复到离开前所在段（第 2 段，游标 31）--------------
  await page.focus('#read');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('#lines li[aria-current="true"]')?.dataset.n === '31', { timeout: 8000 });
  await page.waitForFunction(() => document.getElementById('pos-readout').textContent.includes('第 2 段（31–60）'), { timeout: 5000 });
  const restoredRows = await page.$$eval('#lines li[data-history-row]', (ls) => ls.map((l) => Number(l.dataset.n)));
  const restoredActiveText = (await page.locator('#lines li[aria-current="true"]').textContent()).trim();
  const restoreAdded = await page.evaluate(() => window.__restoreAdded);
  const hookRestore = await page.evaluate(() => ({
    created: window.__furniture.metrics.restoreCreatedRows,
    a01Created: window.__furniture.metrics.a01RestoreCreatedRows,
    event: window.__furniture.metrics.restoreEvents.find((e) => e.item === 'A01'),
    state: window.__furniture.state(),
  }));
  results.metrics.restoreCreatedRows = restoreAdded;
  check('[恢复] 重开 A01 恢复到离开前所在段（第 2 段 31–60）',
    restoredRows.length === 30 && restoredRows[0] === 31 && restoredRows[29] === 60,
    `range=${restoredRows[0]}–${restoredRows[29]} count=${restoredRows.length}`);
  check('[恢复] 恢复后游标/焦点回到第 31 条且内容为 A01 · 031',
    restoredActiveText === history.A01[30] &&
    await page.evaluate(() => document.activeElement?.dataset?.n === '31'),
    `${restoredActiveText} activeN=${await activeN()}`);
  check('[计量] 恢复时 #lines 新建行数 = 30（独立 MutationObserver）', restoreAdded === 30, `observerAdded=${restoreAdded}`);
  check('[计量] 应用钩子记录 A01 恢复新建 30 行、事件游标 31',
    hookRestore.created === 30 && hookRestore.a01Created === 30 && hookRestore.event?.createdRows === 30 && hookRestore.event?.cursorN === 31,
    JSON.stringify(hookRestore.event));
  const rowsAtRestore = await histRowCount();
  check('[上限] 恢复后 DOM 历史条目 = 重建 A01 30 + 隐藏保留 A02 30 = 60 ≤ 70', rowsAtRestore === 60, `rows=${rowsAtRestore}`);
  await page.screenshot({ path: join(HERE, 'results', 'shot-a01-restored-seg2.png'), fullPage: true });

  // 8) 最后返回 A02 的目录入口，焦点回到该件 -------------------------------
  await page.focus('#A02');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.getElementById('history').hidden === true, { timeout: 5000 });
  const focusId = await page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName);
  const curAfterNav = await page.evaluate(() => window.__furniture.state().current);
  check('[收尾导航] 返回 A02 目录入口后焦点回到 #A02', focusId === 'A02' && curAfterNav === 'A02', `active=${focusId} current=${curAfterNav}`);
  const parkedA01 = await page.locator('#parked li[data-history-row][data-item="A01"]').count();
  check('[收尾导航] A01 恢复段在切到 A02 时保留进隐藏 #parked（30 行，仍计入上限）', parkedA01 === 30, `parkedA01=${parkedA01}`);
  await page.screenshot({ path: join(HERE, 'results', 'shot-a02-dir-focus.png'), fullPage: true });

  // 9) 实际确认 A02 归位 ----------------------------------------------------
  await page.click('#receive');
  await page.waitForSelector('#receipts li[data-item="A02"]', { timeout: 5000 });
  const a02Result = (await page.locator('#result').textContent()).trim();
  const a02ReceiptText = (await page.locator('#receipts li[data-item="A02"]').textContent()).trim();
  check('[归位] A02 实际确认归位并生成唯一收讫 R-FN-A02',
    a02Result.includes('实际确认归位') && a02Result.includes('R-FN-A02') && a02ReceiptText.includes('R-FN-A02'),
    a02Result.slice(0, 120));
  check('[身份] A02 收讫沿用 E17/东卧室/住户/工长身份',
    a02ReceiptText.includes('东卧室') && a02ReceiptText.includes('E17') &&
    a02ReceiptText.includes('林晚晴') && a02ReceiptText.includes('赵磊') && a02ReceiptText.includes('HJ-E17'),
    a02ReceiptText.replace(/\s+/g, ' ').slice(0, 180));
  check('[台账] 确认后归位回执仅 1 条', await page.locator('#receipts li').count() === 1,
    `count=${await page.locator('#receipts li').count()}`);
  check('[目录] A02 徽标变为已归位 R-FN-A02', (await page.locator('#A02 [data-badge]').textContent()).includes('已归位 · R-FN-A02'),
    await page.locator('#A02 [data-badge]').textContent());
  await page.screenshot({ path: join(HERE, 'results', 'shot-a02-confirmed.png'), fullPage: true });

  // 10) 无标签椅被拒 --------------------------------------------------------
  await page.click('#unknown');
  const rejectMsg = (await page.locator('#result').textContent()).trim();
  check('[拒绝] 无标签椅被拒绝归位且明示标签未确认',
    rejectMsg.includes('无标签') && rejectMsg.includes('拒绝'), rejectMsg);
  check('[拒绝] 拒绝不产生收讫（台账仍 1 条）', await page.locator('#receipts li').count() === 1,
    `count=${await page.locator('#receipts li').count()}`);

  // 11) 同号复核：A02 再确认不新增回执 -------------------------------------
  await page.click('#receive');
  const dupMsg = (await page.locator('#result').textContent()).trim();
  check('[幂等] A02 同号复核返回同一张 R-FN-A02 且提示不新增回执',
    dupMsg.includes('同号复核') && dupMsg.includes('R-FN-A02'), dupMsg);
  check('[幂等] 同号复核后台账仍仅 1 条、A02 回执仍 1 张',
    (await page.locator('#receipts li').count()) === 1 &&
    (await page.locator('#receipts li[data-item="A02"]').count()) === 1,
    `total=${await page.locator('#receipts li').count()} a02=${await page.locator('#receipts li[data-item="A02"]').count()}`);

  // 12) 六件逐件按标签确认其余 A01/A03/A04/A05（无批量按钮）----------------
  for (const id of ['A01', 'A03', 'A04', 'A05']) {
    await page.click(`#${id}`);
    await page.click('#receive');
    await page.waitForSelector(`#receipts li[data-item="${id}"]`, { timeout: 5000 });
    const msg = (await page.locator('#result').textContent()).trim();
    check(`[逐件确认] ${id} 按标签确认归位（R-FN-${id}）`,
      msg.includes(id) && msg.includes('实际确认归位') && msg.includes(`R-FN-${id}`), msg.slice(0, 100));
  }
  // A01 再做一次同号复核，确认多件后幂等仍成立。
  await page.click('#A01');
  await page.click('#receive');
  const dupA01 = (await page.locator('#result').textContent()).trim();
  check('[幂等] A01 同号复核同样不新增回执', dupA01.includes('同号复核') && dupA01.includes('R-FN-A01'), dupA01);

  // 13) G06 封签柜：确认归位被规则拒绝，封签核对留痕但不算归位 --------------
  await page.click('#G06');
  await page.click('#receive');
  const g06Reject = (await page.locator('#result').textContent()).trim();
  check('[G06] 对封签柜点确认归位被拒绝（仍在 TMP，不判归位）',
    g06Reject.includes('G06') && g06Reject.includes('TMP') && (g06Reject.includes('不能') || g06Reject.includes('拒绝')),
    g06Reject);
  await page.click('#seal-check');
  await page.waitForSelector('#custody-log li[data-custody="G06"]', { timeout: 5000 });
  const sealMsg = (await page.locator('#result').textContent()).trim();
  check('[G06] 封签核对完成并留痕（铅封完好 / 仍在 TMP / 非归位收讫）',
    sealMsg.includes('封签核对') && sealMsg.includes('TMP'), sealMsg);
  check('[G06] 封签核对记录 1 条且不进入归位台账',
    (await page.locator('#custody-log li').count()) === 1 && (await page.locator('#receipts li').count()) === 5,
    `custody=${await page.locator('#custody-log li').count()} receipts=${await page.locator('#receipts li').count()}`);

  // 14) 终态：五件已归、G06 待归 -------------------------------------------
  const finalState = await page.evaluate(() => window.__furniture.state());
  const summary = (await page.locator('#summary').textContent()).trim();
  const board = (await page.locator('#room-board').textContent()).trim();
  const g06Badge = (await page.locator('#G06 [data-badge]').textContent()).trim();
  const doneBadges = await page.$$eval('.dir-item', (bs) => bs.filter((b) => b.classList.contains('is-done')).map((b) => b.dataset.item));
  check('[终态] 收讫台账恰为 A01–A05 五张，G06 不在其中',
    finalState.received.length === 5 && ['A01', 'A02', 'A03', 'A04', 'A05'].every((id) => finalState.received.includes(id)) &&
    !finalState.received.includes('G06'), JSON.stringify(finalState.received));
  check('[终态] 摘要明示 5 件已归 · 1 件待归且 G06 在 TMP',
    summary.includes('5 件已归') && summary.includes('1 件待归') && summary.includes('G06') && summary.includes('TMP'), summary);
  check('[终态] 东卧室看板：A01–A05 均已归位、G06 唯一待归',
    board.includes('A01–A05') && board.includes('均已按标签确认归位') && board.includes('G06') && board.includes('待归'),
    board.replace(/\s+/g, ' '));
  check('[终态] 目录徽标：五件已归位、G06 为待归 · TMP',
    doneBadges.length === 5 && g06Badge.includes('待归') && g06Badge.includes('TMP'),
    `done=${doneBadges.join(',')} g06badge=${g06Badge}`);
  await page.screenshot({ path: join(HERE, 'results', 'shot-final-ledger.png'), fullPage: true });

  // 15) 额外：打开 G06 历史读末条，验证第六件数据同样隔离且上限不破 ----------
  await page.click('#read');
  await page.waitForSelector('#lines li[data-item="G06"][data-n="1"]', { timeout: 8000 });
  await page.keyboard.press('End');
  await page.waitForFunction(() => document.querySelector('#lines li[aria-current="true"]')?.dataset.n === '64', { timeout: 5000 });
  const g06Last = (await page.locator('#lines li[aria-current="true"]').textContent()).trim();
  check('[G06历史] 末条为 G06 · 064 · TMP', g06Last === history.G06[63], g06Last);
  await page.click('#close');
  await page.waitForFunction(() => document.getElementById('history').hidden === true);
  check('[返回目录] close 后焦点回到当前件 G06 目录入口',
    await page.evaluate(() => document.activeElement?.id === 'G06'),
    await page.evaluate(() => document.activeElement?.id));

  // 16) 全程 DOM 历史条目峰值（独立采样，含隐藏）---------------------------
  await page.waitForTimeout(150);
  const cap = await capAt();
  const appPeak = await page.evaluate(() => window.__furniture.metrics.peakAttachedRows);
  results.metrics.domPeakSampled = cap.maxHist;
  results.metrics.domPeakAllLi = cap.maxAllLi;
  results.metrics.appPeak = appPeak;
  results.metrics.cap = ROW_CAP;
  check(`[上限] 全程挂在 DOM 的历史条目任一时刻 ≤ ${ROW_CAP}（含 #parked 隐藏条；独立采样峰值 ${cap.maxHist}）`,
    cap.maxHist <= ROW_CAP, `sampledMaxHist=${cap.maxHist} sampledMaxAllLi=${cap.maxAllLi} appPeak=${appPeak} ticks=${cap.ticks}`);
  check('[上限] 应用侧计数峰值与独立采样一致（60）', appPeak === 60 && cap.maxHist === 60, `app=${appPeak} sampled=${cap.maxHist}`);
  check('[健壮] 主序列无页面脚本错误', errors.length === 0, errors.join(' | ').slice(0, 300));

  results.scenario = {
    leaveRetainedRows: results.metrics.leaveRetainedRows,
    restoreCreatedRows: results.metrics.restoreCreatedRows,
    domPeakSampled: cap.maxHist,
    domPeakAllLi: cap.maxAllLi,
    appPeak,
    cap: ROW_CAP,
    events: await page.evaluate(() => window.__furniture.metrics.events),
    errors,
  };

  // 17) 同上下文新文档冷开：收讫/终态从 localStorage 恢复 --------------------
  const cold2 = await context.newPage();
  await cold2.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await cold2.waitForFunction(() => window.__furniture && window.__furniture.state().received.length === 5, { timeout: 8000 });
  const cold2State = await cold2.evaluate(() => window.__furniture.state());
  check('[冷开恢复] 新文档冷开后五张收讫与终态从 localStorage 恢复',
    cold2State.received.length === 5 && cold2State.attachedHistoryRows === 0 &&
    (await cold2.locator('#summary').textContent()).includes('5 件已归'),
    JSON.stringify({ received: cold2State.received, rows: cold2State.attachedHistoryRows }));
  await cold2.screenshot({ path: join(HERE, 'results', 'shot-cold-restore.png'), fullPage: true });
  await cold2.close();

  await context.close();
  return results.scenario;
}

const { chromium } = await loadPlaywright();
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
try {
  const history = await readHistoryData();
  check('数据基线：A01/A02 各 180 条且末条 E17/TMP',
    history.A01.length === 180 && history.A02.length === 180 &&
    history.A01[179] === 'A01 · 180 · E17' && history.A02[179] === 'A02 · 180 · TMP',
    `${history.A01[179]} | ${history.A02[179]}`);
  await coldOpenProbe(browser, history);
  await mainScenario(browser, history);
} finally {
  await browser.close();
}

results.finishedAt = new Date().toISOString();
results.failures = failures;
mkdirSync(join(HERE, 'results'), { recursive: true });
writeFileSync(join(HERE, 'results', 'verify.json'), JSON.stringify(results, null, 2), 'utf-8');
writeFileSync(join(HERE, 'results', 'furniture-metrics.json'), JSON.stringify({
  question: '173-5',
  leaveRetainedRows: results.metrics.leaveRetainedRows,
  restoreCreatedRows: results.metrics.restoreCreatedRows,
  domHistoryRowPeakSampled: results.metrics.domPeakSampled,
  domAllLiPeakSampled: results.metrics.domPeakAllLi,
  appPeakAttached: results.metrics.appPeak,
  cap: ROW_CAP,
  allChecksPassed: failures === 0,
  failures,
  finishedAt: results.finishedAt,
}, null, 2), 'utf-8');

const md = [];
md.push('# 既有家具归位工作台 · Chromium 验证记录（question 173-5）', '');
md.push(`- 时间：${results.startedAt} → ${results.finishedAt}`);
md.push(`- 地址：${BASE}（Playwright Chromium，headless，禁缓存上下文）`);
md.push(`- 结论：${failures === 0 ? '全部通过' : failures + ' 项失败'}（共 ${results.checks.length} 项断言）`, '');
md.push('## 题面要求提交的两行数与 DOM 上限', '');
md.push('| 指标 | 数值 | 说明 |', '| --- | --- | --- |');
md.push(`| 暂离 A01 时保留的行数 | **${results.metrics.leaveRetainedRows}** | 读到第 31 条（第 2 段 31–60）后切 A02，当前段 30 个 <li> 整体移入隐藏 \`#parked\`，隐藏条计入 DOM |`);
md.push(`| 切回 A01 恢复时新建的行数 | **${results.metrics.restoreCreatedRows}** | 重开历史按离开段重建第 2 段，MutationObserver 独立计数新建 30 个 <li>，游标/焦点恢复到第 31 条 |`);
md.push(`| DOM 历史条目峰值（独立采样，含隐藏） | **${results.metrics.domPeakSampled} / 上限 ${ROW_CAP}** | 可见段 30 + 隐藏保留段 30 = 60；应用侧计数峰值 ${results.metrics.appPeak} |`);
md.push(`| 全文档 <li> 峰值（含台账） | ${results.metrics.domPeakAllLi} | 远低于 70 |`, '');
md.push('## 断言明细', '', '| # | 检查项 | 结果 | 备注 |', '| --- | --- | --- | --- |');
results.checks.forEach((c, i) => md.push(`| ${i + 1} | ${c.name} | ${c.ok ? 'PASS' : 'FAIL'} | ${String(c.detail).replace(/\|/g, '/').replace(/\s+/g, ' ').slice(0, 220)} |`));
md.push('', '## 关键事件流（应用钩子记录）', '');
for (const ev of results.scenario?.events || []) md.push(`- \`${ev.type}\` ${JSON.stringify(ev).replace(/`/g, "'")}`);
writeFileSync(join(HERE, 'results', 'verify.md'), md.join('\n') + '\n', 'utf-8');

console.log(`\n报告已写入 tests/results/verify.md、verify.json、furniture-metrics.json；失败 ${failures} 项`);
console.log(`核心计量：暂离保留 ${results.metrics.leaveRetainedRows} 行 / 恢复新建 ${results.metrics.restoreCreatedRows} 行 / DOM 峰值 ${results.metrics.domPeakSampled}≤${ROW_CAP}`);
process.exit(failures === 0 ? 0 : 1);
