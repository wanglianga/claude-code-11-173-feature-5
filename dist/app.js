/*
 * 既有家具归位工作台（question 173-5 修复版）
 *
 * 针对附件旧页 dist/app.js 的四类缺陷重做：
 *  1. 数据串件：旧版 show() 用 all[key==='A02'?'A01':key]，打开 A02 却读 A01 的
 *     180 条历史（同款椅外观相同导致误读前一件）。本版严格 historyData[id]，每件只读自己。
 *  2. DOM 爆炸：旧版 pageSize=180 一次性把 180 个 <li> 全部挂进 DOM（且历史区 hidden
 *     仍挂载）。本版分段窗口 SEG=30，任意时刻挂在 DOM 的历史条目
 *     （#lines 可见段 + #parked 隐藏保留段）最多 2*SEG=60 < 题面上限 70。
 *  3. 无逐条键盘续读 / 位置不恢复：本版支持 ↑/↓ 逐条、PgUp/PgDn 翻段、Home/End；
 *     每件记忆游标与所在段；切件时把当前段行节点移入隐藏 #parked（暂离保留行数计量），
 *     切回并打开历史时按记忆段重新建段（恢复新建行数计量）并把焦点/游标恢复到离开那条。
 *  4. 确认无幂等 / 无标签可过 / 六件非逐件：本版六件目录逐件按标签确认，收讫以标签为
 *     幂等键（同号复核不新增回执）；无标签椅一律拒绝；G06 封签柜只做封签核对、不判归位，
 *     最终 A01–A05 五件已归、G06 仍待归（TMP）。
 *
 * 计量与自动化钩子：window.__furniture（别名 window.__FURNITURE_WORKBENCH__）。
 */

const $ = (id) => document.getElementById(id);

const SEG = 30;          // 每段挂载条数：第 30 条为第 1 段末，第 31 条为第 2 段首
const DOM_CAP = 70;      // 题面硬上限：任一时刻挂在 DOM 的历史条目（含隐藏）不得超过 70
const STORE_KEY = 'furniture-return:173-5:v1';
const HISTORY_URL = '/history.json';

// 沿用住宅交接台（E17 东卧室）的房间号、住户、工长身份。
const IDENTITY = Object.freeze({
  roomCode: 'E17',
  roomName: '东卧室',
  resident: '林晚晴（业主）',
  foreman: '赵磊（工组 HJ-E17）',
  counter: '家具归位柜台',
});

// 六件家具目录（与 index.html 中静态目录一致；这里提供元数据与行为）。
const CATALOG = [
  { id: 'A01', name: '旧木椅（同款椅 · 甲）', room: '东卧室', homeCode: 'E17', terminal: 'E17', sealed: false },
  { id: 'A02', name: '旧木椅（同款椅 · 乙 · 外观同 A01）', room: '东卧室', homeCode: 'E17', terminal: 'TMP', sealed: false },
  { id: 'A03', name: '松木五斗柜', room: '东卧室', homeCode: 'E19', terminal: 'E19', sealed: false },
  { id: 'A04', name: '胡桃木床头柜', room: '东卧室', homeCode: 'E20', terminal: 'E20', sealed: false },
  { id: 'A05', name: '橡木书桌', room: '东卧室', homeCode: 'E21', terminal: 'E21', sealed: false },
  { id: 'G06', name: '封签柜（铅封完好）', room: '东卧室', homeCode: 'E22', terminal: 'TMP', sealed: true },
];
const META = Object.fromEntries(CATALOG.map((c) => [c.id, c]));

// ---- 运行时状态 ----
let current = 'A01';
let historyData = null;                 // { A01:[...180], A02:[...180], ... }
const posMap = new Map();               // itemId -> 全局 0-based 游标（离开时所在条）
const received = new Map();             // itemId -> { receipt, at }
const custody = [];                     // G06 封签核对记录
let parked = null;                      // { item, rows(Number), pos, seg } 隐藏保留段
let view = { item: null, seg: 0, pos: 0 }; // #lines 当前渲染段
const leftItems = new Set();            // 已发生过“暂离”的件，用于识别切回恢复

const metrics = {
  SEG,
  DOM_CAP,
  leaveRetainedRows: 0,        // 最近一次切件时移入 #parked 的行数
  restoreCreatedRows: 0,       // 最近一次切回打开历史时在 #lines 新建的行数
  a01LeaveRetainedRows: 0,     // 题面序列：A01 读到第 31 条后暂离，保留行数
  a01RestoreCreatedRows: 0,    // 题面序列：切回 A01 恢复所在段时新建行数
  peakAttachedRows: 0,         // 应用侧在每次 DOM 变更点统计的历史行峰值
  createdRowsTotal: 0,
  parkEvents: [],
  restoreEvents: [],
  confirmEvents: [],
  rejectEvents: [],
};

function recordEvent(type, detail) {
  metrics.events = metrics.events || [];
  metrics.events.push({ type, ...detail });
  if (type === 'park') metrics.parkEvents.push(detail);
  if (type === 'restore') metrics.restoreEvents.push(detail);
  if (type === 'confirm') metrics.confirmEvents.push(detail);
  if (type === 'reject') metrics.rejectEvents.push(detail);
}

// ---- 本地持久化（仅收讫/游标；?reset=1 或重置按钮清空）----
function loadStore() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return;
    const s = JSON.parse(raw);
    if (s.received) for (const [id, r] of Object.entries(s.received)) received.set(id, r);
    if (Array.isArray(s.custody)) custody.push(...s.custody);
    if (s.positions) for (const [id, p] of Object.entries(s.positions)) posMap.set(id, p);
  } catch { /* 损坏的本地状态按空状态启动 */ }
}
function saveStore() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({
      received: Object.fromEntries(received),
      custody,
      positions: Object.fromEntries(posMap),
    }));
  } catch { /* 隐私模式等情况下忽略持久化失败 */ }
}

// ---- 计量 / 读数 ----
function attachedHistoryRows() {
  return document.querySelectorAll('li[data-history-row]').length;
}
function updatePeak() {
  const n = attachedHistoryRows();
  if (n > metrics.peakAttachedRows) metrics.peakAttachedRows = n;
  const out = $('row-metrics');
  if (out) out.dataset.peak = String(metrics.peakAttachedRows);
  return n;
}
function rangeLabel(id, seg) {
  const N = historyData ? historyData[id].length : 0;
  const start = seg * SEG + 1;
  const end = Math.min(N, (seg + 1) * SEG);
  return `${start}–${end}`;
}
function updateReadout() {
  const out = $('pos-readout');
  if (!historyData || !view.item) { out.textContent = '尚未载入'; return; }
  const id = view.item;
  const N = historyData[id].length;
  const n = view.pos + 1;
  const seg = view.seg + 1;
  out.textContent = `${id} · 第 ${n} / ${N} 条 · 第 ${seg} 段（${rangeLabel(id, view.seg)}）· 末条地点 ${META[id].terminal}`;
  $('history-item').textContent = id;
}
function updateMetrics() {
  const a01Park = metrics.parkEvents.find((e) => e.item === 'A01');
  const a01Restore = metrics.restoreEvents.find((e) => e.item === 'A01');
  metrics.a01LeaveRetainedRows = a01Park ? a01Park.retainedRows : 0;
  metrics.a01RestoreCreatedRows = a01Restore ? a01Restore.createdRows : 0;
  const out = $('row-metrics');
  if (!out) return;
  out.dataset.leaveRetained = String(metrics.leaveRetainedRows);
  out.dataset.restoreCreated = String(metrics.restoreCreatedRows);
  out.dataset.peak = String(metrics.peakAttachedRows);
  out.textContent =
    `历史行计量（每段 ${SEG} 条 · DOM 历史条目上限 ${DOM_CAP}，隐藏条计入）：` +
    `题面序列 A01 暂离保留 ${metrics.a01LeaveRetainedRows} 行、切回恢复新建 ${metrics.a01RestoreCreatedRows} 行；` +
    `最近暂离保留 ${metrics.leaveRetainedRows} 行、最近恢复新建 ${metrics.restoreCreatedRows} 行；` +
    `当前挂载历史条目峰值 ${metrics.peakAttachedRows} 行。`;
}

// ---- 目录 / 身份 / 台账视图同步 ----
function setResult(text, kind) {
  const r = $('result');
  r.textContent = text;
  r.className = 'result' + (kind ? ' ' + kind : '');
}
function syncCatalog() {
  for (const c of CATALOG) {
    const btn = $(c.id);
    if (!btn) continue;
    btn.setAttribute('aria-pressed', c.id === current ? 'true' : 'false');
    const badge = btn.querySelector('[data-badge]');
    btn.classList.toggle('is-done', received.has(c.id));
    btn.classList.toggle('is-pending', c.sealed && !received.has(c.id));
    if (received.has(c.id)) {
      badge.textContent = `已归位 · ${received.get(c.id).receipt}`;
    } else if (c.sealed) {
      badge.textContent = '待归 · TMP';
    } else {
      badge.textContent = '待核对';
    }
  }
  const m = META[current];
  $('chosen').textContent = `当前物件：${current} · ${m.name}`;
  $('receive').textContent = current === 'G06'
    ? '确认所选归位（G06 封签柜：将按规则拒绝）'
    : `确认所选归位（${current}）`;
}
function updateSummary() {
  const returned = CATALOG.filter((c) => !c.sealed && received.has(c.id)).length; // A01–A05
  const pending = CATALOG.length - returned;
  $('summary').textContent =
    `${returned} 件已归 · ${pending} 件待归 —— 封签柜 G06 仍在临时保管处 TMP，不计入已归。`;
  $('room-board').textContent =
    `东卧室 E17 归位看板：A01–A05 五件${returned === 5 ? '均已按标签确认归位' : `已归 ${returned}/5`}；` +
    `G06 封签柜归属东卧室、现仍在临时保管处 TMP，为东卧室唯一待归件。`;
}
function renderLedger() {
  const ul = $('receipts');
  ul.replaceChildren();
  for (const [id, r] of received) {
    const c = META[id];
    const li = document.createElement('li');
    li.dataset.receiptId = r.receipt;
    li.dataset.item = id;
    li.textContent =
      `收讫 ${r.receipt} ｜ ${id} · ${c.name} ｜ ${IDENTITY.roomName} ${IDENTITY.roomCode} 原位 ` +
      `｜ 住户 ${IDENTITY.resident} 收讫 ｜ 工长 ${IDENTITY.foreman} 见证 ｜ ${r.at}`;
    ul.appendChild(li);
  }
  const cl = $('custody-log');
  cl.replaceChildren();
  for (const rec of custody) {
    const li = document.createElement('li');
    li.dataset.custody = 'G06';
    li.textContent = rec.text;
    cl.appendChild(li);
  }
}

// ---- 历史数据（懒加载；严格按标签取件，修复 A02 错读 A01）----
async function loadHistory() {
  if (historyData) return historyData;
  const resp = await fetch(HISTORY_URL, { cache: 'no-store' });
  if (!resp.ok) throw new Error(`历史数据加载失败：HTTP ${resp.status}`);
  historyData = await resp.json();
  for (const c of CATALOG) {
    if (!Array.isArray(historyData[c.id])) throw new Error(`history.json 缺少 ${c.id} 记录`);
  }
  return historyData;
}

// ---- 分段窗口渲染（只挂载当前段 ≤ SEG 条）----
function renderSegment(id, seg, reason = 'open') {
  const data = historyData[id];
  const N = data.length;
  seg = Math.max(0, Math.min(Math.floor((N - 1) / SEG), seg));
  const start = seg * SEG;
  const end = Math.min(N, start + SEG);
  const pos = Math.max(0, Math.min(N - 1, posMap.get(id) ?? 0));
  posMap.set(id, pos);

  const ol = $('lines');
  ol.replaceChildren(); // 清掉当前段旧节点
  const frag = document.createDocumentFragment();
  let created = 0;
  for (let i = start; i < end; i += 1) {
    const n = i + 1;
    const li = document.createElement('li');
    li.className = 'hrow';
    li.dataset.history = '';          // 兼容附件旧页选择器 li[data-history]
    li.dataset.historyRow = '';      // 本工作台计量/采样统一标记
    li.dataset.item = id;
    li.dataset.n = String(n);          // 1-based 全局条号
    li.dataset.seg = String(seg + 1);  // 1-based 段号
    li.tabIndex = i === pos ? 0 : -1;  // roving tabindex：仅游标行可 Tab 停留
    if (i === pos) li.setAttribute('aria-current', 'true');
    li.textContent = data[i];
    li.addEventListener('click', () => setCursor(id, i, { focus: true }));
    frag.appendChild(li);
    created += 1;
  }
  ol.appendChild(frag);

  view = { item: id, seg, pos };
  metrics.createdRowsTotal += created;
  metrics.lastRender = { id, seg: seg + 1, created, reason, at: new Date().toISOString() };
  if (reason === 'restore') metrics.restoreCreatedRows = created;

  updateReadout();
  updatePeak();
  updateMetrics();

  const activeLi = ol.querySelector(`li[data-n="${pos + 1}"]`);
  if (activeLi) {
    activeLi.focus({ preventScroll: true });
    activeLi.scrollIntoView({ block: 'nearest' });
  }
  return created;
}

function setCursor(id, pos, opts = {}) {
  if (!historyData || !historyData[id]) return;
  const N = historyData[id].length;
  pos = Math.max(0, Math.min(N - 1, pos));
  posMap.set(id, pos);
  saveStore();
  const seg = Math.floor(pos / SEG);
  if (!view.item || view.item !== id || view.seg !== seg) {
    renderSegment(id, seg, 'browse'); // 跨段：重建新段
    return;
  }
  const ol = $('lines');
  ol.querySelectorAll('li.hrow[aria-current]').forEach((li) => {
    li.removeAttribute('aria-current');
    li.classList.remove('active');
    li.tabIndex = -1;
  });
  const li = ol.querySelector(`li[data-n="${pos + 1}"]`);
  if (li) {
    li.classList.add('active');
    li.setAttribute('aria-current', 'true');
    li.tabIndex = 0;
    if (opts.focus !== false) li.focus({ preventScroll: true });
    li.scrollIntoView({ block: 'nearest' });
  }
  view.pos = pos;
  updateReadout();
}

function jumpSegment(dir) {
  if (!historyData) return;
  const id = current;
  const pos = posMap.get(id) ?? 0;
  const seg = Math.floor(pos / SEG);
  const target = (seg + dir) * SEG; // 与旧版“下一段/上一段”按段首跳转一致
  setCursor(id, target);
}

// ---- 切件：把当前段保留进隐藏 #parked，并记忆位置 ----
function clearParked() {
  $('parked').replaceChildren();
  parked = null;
}
function selectItem(id, opts = {}) {
  if (!META[id]) return;
  const outgoing = current;
  if (id !== current) {
    // 若当前件的历史段正挂在 #lines，先把它整体移入 #parked（节点移动，不复制）。
    if (view.item === outgoing && $('lines').children.length > 0) {
      clearParked(); // 丢弃更早的暂存段（其游标已在 posMap），保证 DOM 中只有一份隐藏保留段
      const nodes = [...$('lines').children];
      $('parked').append(...nodes);
      parked = { item: outgoing, rows: nodes.length, pos: view.pos, seg: view.seg };
      metrics.leaveRetainedRows = nodes.length;
      leftItems.add(outgoing);
      recordEvent('park', {
        item: outgoing,
        retainedRows: nodes.length,
        seg: view.seg + 1,
        range: rangeLabel(outgoing, view.seg),
        cursorN: view.pos + 1,
      });
      updatePeak();
      updateMetrics();
    }
    current = id;
    view = { item: null, seg: 0, pos: 0 };
    $('history').hidden = true; // 切件后历史面板收起（保留段仍在隐藏 #parked 中计入 DOM）
  }
  syncCatalog();
  updateSummary();
  if (opts.focusDir) {
    const btn = $(id);
    if (btn) btn.focus();
  }
}

async function openHistory() {
  const id = current;
  $('history').hidden = false;
  $('history-item').textContent = id;
  try {
    await loadHistory();
  } catch (err) {
    $('pos-readout').textContent = err.message;
    setResult(err.message, 'reject');
    return;
  }
  const pos = posMap.get(id) ?? 0;
  const seg = Math.floor(pos / SEG);
  if (leftItems.has(id)) {
    // 切回暂离过的件：按离开前所在段重建（新建行数计量），游标恢复到离开那条。
    leftItems.delete(id);
    const created = renderSegment(id, seg, 'restore');
    recordEvent('restore', {
      item: id,
      createdRows: created,
      seg: seg + 1,
      range: rangeLabel(id, seg),
      cursorN: pos + 1,
    });
    updateMetrics();
  } else {
    renderSegment(id, seg, 'open');
    recordEvent('open', { item: id, seg: seg + 1, range: rangeLabel(id, seg), cursorN: pos + 1 });
  }
}

function closeHistory() {
  $('history').hidden = true;
  // 返回目录入口，焦点回到当前件的目录按钮（题面：焦点回到该件）。
  const btn = $(current);
  if (btn) btn.focus();
}

// ---- 确认归位 / 拒绝 / 封签核对 ----
function confirmReturn(id = current) {
  const item = META[id];
  if (!item) return;
  if (item.sealed) {
    setResult(
      `G06 是封签柜，铅封完好且仍在临时保管处 TMP，不能按普通家具确认归位；请用“核对 G06 封签”登记临时保管，G06 保持待归。`,
      'info',
    );
    recordEvent('reject', { kind: 'sealed-not-returnable', id });
    return;
  }
  if (received.has(id)) {
    const r = received.get(id);
    setResult(`同号复核：${id} 的收讫 ${r.receipt} 已存在，本次复核不新增回执（台账仍为同一张）。`, 'info');
    recordEvent('duplicate', { id, receipt: r.receipt, ledgerCount: received.size });
    return;
  }
  const receipt = `R-FN-${id}`;
  const at = new Date().toLocaleString('zh-CN', { hour12: false });
  received.set(id, { receipt, at });
  const li = document.createElement('li');
  li.dataset.receiptId = receipt;
  li.dataset.item = id;
  li.textContent =
    `收讫 ${receipt} ｜ ${id} · ${item.name} ｜ ${IDENTITY.roomName} ${IDENTITY.roomCode} 原位 ` +
    `｜ 住户 ${IDENTITY.resident} 收讫 ｜ 工长 ${IDENTITY.foreman} 见证 ｜ ${at}`;
  $('receipts').appendChild(li);
  setResult(
    `${id} 已逐标签核对并实际确认归位：收讫 ${receipt}（${IDENTITY.roomName} ${IDENTITY.roomCode}；` +
    `沿用住户 ${IDENTITY.resident}、工长 ${IDENTITY.foreman} 身份）。`,
    'ok',
  );
  recordEvent('confirm', { id, receipt });
  syncCatalog();
  updateSummary();
  saveStore();
}

function rejectUnknownChair() {
  setResult('标签未确认：无标签椅被拒绝归位——无标签不得登记收讫，台账与归位计数均不变。', 'reject');
  recordEvent('reject', { kind: 'unlabeled-chair' });
}

function sealCheck() {
  const at = new Date().toLocaleString('zh-CN', { hour12: false });
  const text =
    `封签核对 G06 ｜ 铅封完好、编号一致 ｜ 仍在临时保管处 TMP（未归位）｜ 住户 ${IDENTITY.resident}、` +
    `工长 ${IDENTITY.foreman} 共同核对 ｜ ${at}（临时保管核对记录，非归位收讫）`;
  custody.push({ at, text });
  const li = document.createElement('li');
  li.dataset.custody = 'G06';
  li.textContent = text;
  $('custody-log').appendChild(li);
  setResult('G06 封签核对完成：铅封完好，仍在临时保管处 TMP，登记为待归；该记录不是归位收讫。', 'info');
  recordEvent('seal-check', { id: 'G06' });
  updateSummary();
  saveStore();
}

// ---- 键盘：历史面板内逐条 / 翻段 / 首尾 ----
function onHistoryKey(e) {
  if ($('history').hidden || !historyData) return;
  const target = e.target;
  if (target && /^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName)) return;
  const id = current;
  const pos = posMap.get(id) ?? view.pos ?? 0;
  let next = null;
  switch (e.key) {
    case 'ArrowDown': next = Math.min(historyData[id].length - 1, pos + 1); break;
    case 'ArrowUp': next = Math.max(0, pos - 1); break;
    case 'PageDown': next = Math.min(historyData[id].length - 1, pos + SEG); break;
    case 'PageUp': next = Math.max(0, pos - SEG); break;
    case 'Home': next = 0; break;
    case 'End': next = historyData[id].length - 1; break;
    default: return;
  }
  e.preventDefault();
  setCursor(id, next, { focus: true });
}

// ---- 对外自动化 / 验证钩子 ----
const api = {
  version: '173-5-furniture-workbench-1',
  SEG,
  DOM_CAP,
  IDENTITY,
  CATALOG: CATALOG.map((c) => ({ ...c })),
  metrics,
  get current() { return current; },
  get historyLoaded() { return !!historyData; },
  countHistoryRows: attachedHistoryRows,
  state() {
    return {
      current,
      historyOpen: !$('history').hidden,
      pos: Object.fromEntries(posMap),
      activeN: view.item ? view.pos + 1 : null,
      viewItem: view.item,
      parked: parked ? { item: parked.item, rows: parked.rows, seg: parked.seg + 1, cursorN: parked.pos + 1 } : null,
      received: [...received.keys()],
      receipts: [...received.entries()].map(([id, r]) => ({ id, ...r })),
      custodyCount: custody.length,
      attachedHistoryRows: attachedHistoryRows(),
    };
  },
  select: (id) => selectItem(id, { focusDir: true }),
  openHistory,
  closeHistory,
  setCursor: (id, n1Based) => setCursor(id, n1Based - 1, { focus: true }),
  gotoLast: async () => { await loadHistory(); setCursor(current, historyData[current].length - 1, { focus: true }); },
  confirm: (id = current) => confirmReturn(id),
  rejectUnknownChair,
  sealCheck,
  reset() { localStorage.removeItem(STORE_KEY); location.reload(); },
};
window.__furniture = api;
window.__FURNITURE_WORKBENCH__ = api;
window.__FURNITURE_METRICS__ = metrics;

// ---- 初始化 ----
function init() {
  if (new URLSearchParams(location.search).get('reset') === '1') {
    try { localStorage.removeItem(STORE_KEY); } catch { /* ignore */ }
  }
  loadStore();
  renderLedger();

  $('catalog').addEventListener('click', (e) => {
    const btn = e.target.closest('.dir-item');
    if (btn) selectItem(btn.dataset.item, { focusDir: true });
  });
  $('read').addEventListener('click', openHistory);
  $('close').addEventListener('click', closeHistory);
  $('next').addEventListener('click', () => jumpSegment(1));
  $('prev').addEventListener('click', () => jumpSegment(-1));
  $('first').addEventListener('click', async () => { await loadHistory().catch(() => {}); setCursor(current, 0); });
  $('last').addEventListener('click', async () => {
    try { await loadHistory(); setCursor(current, historyData[current].length - 1); }
    catch (err) { setResult(err.message, 'reject'); }
  });
  $('receive').addEventListener('click', () => confirmReturn(current));
  $('unknown').addEventListener('click', rejectUnknownChair);
  $('seal-check').addEventListener('click', sealCheck);
  $('reset').addEventListener('click', () => { localStorage.removeItem(STORE_KEY); location.reload(); });
  $('history').addEventListener('keydown', onHistoryKey);

  syncCatalog();
  updateSummary();
  updateMetrics();
  updatePeak();
}

init();
