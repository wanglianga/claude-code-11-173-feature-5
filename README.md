# 既有家具归位工作台（question 173-5）

家具归位柜台的浏览器演练：业主在柜台核对旧椅与封签柜，工作人员逐件按标签确认实物收讫，
并查看每件家具各自的交接流转历史。本交付在既有“住宅区域交接台”工程骨架（静态服务器、
Docker/Compose、Playwright 验证）上**新增并完成了正确版“既有家具归位工作台”**，
沿用房间号 **E17 · 东卧室**、**住户 林晚晴（业主）**、**工长 赵磊（工组 HJ-E17）** 身份，
收讫回执与封签核对记录均携带该身份。

这是**纯前端静态发布版 + 标准库静态服务器**：无后端写入、无数据库、不接真实门锁；
业务状态仅保存在浏览器 `localStorage`。

## 一、题面场景与交付对照

| 题面要求 | 本交付实现 |  Chromium 实测 |
| --- | --- | --- |
| 六件家具逐件按标签确认 | 目录固定六张标签卡 `A01 A02 A03 A04 A05 G06`，每张可键盘/鼠标选中，再点“确认所选归位”逐件出回执；**无 A03–A05 批量按钮** | 六件目录齐全；A01–A05 逐件确认生成 5 张 `R-FN-*` |
| A01/A02 同款椅各 180 条，末条分别为原位 E17、临时区 TMP | `dist/history.json` 中 A01/A02 数组**原样保留附件数据**（各 180 条，末条 `A01 · 180 · E17`、`A02 · 180 · TMP`）；渲染严格按 `historyData[id]` 取件 | A01 末条 E17、A02 末条 TMP 断言通过 |
| 旧页换到同款椅仍读到前一件历史 | 修复附件 `app.js` 的串件 bug：旧代码 `all[key==='A02'?'A01':key]` 导致 A02 永远读 A01；新版无此分支 | A02 末段 30 行全部 `data-item="A02"`，末条为 TMP 而非 E17 |
| 键盘打开 A01 历史，依次到第 30、31 条 | 目录按钮与“打开流转历史”均为原生按钮，可纯键盘操作；历史列表支持 `↑/↓` 逐条、`PgUp/PgDn` 翻段、`Home/End` 首尾；roving tabindex + 焦点行 | 29 次 `↓` 到第 30 条（第 1 段末），再 1 次到第 31 条（跨进第 2 段 31–60），焦点在第 31 行 |
| 暂离另一件再回来，从原来所在段续读 | 每件记忆全局游标与所在段；切件时当前段行节点移入隐藏 `#parked` 保留；切回后重开历史按记忆段重建并把游标/焦点恢复到离开那条 | 切 A02 读末条后切回 A01，重开即恢复“第 31/180 · 第 2 段（31–60）”，焦点回第 31 条 |
| 返回 A02 目录入口、焦点回到该件，再实际确认归位 | 激活 `#A02` 目录项后 `document.activeElement` 为 `#A02`；随后确认 A02 生成 `R-FN-A02` | 焦点断言 `active=A02`；A02 归位回执生成 |
| 挂在 DOM 的历史条目任一点 ≤ 70，隐藏条也计入 | 分段窗口 `SEG=30`：`#lines` 仅挂当前段 ≤30 行；`#parked` 隐藏保留段 ≤30 行；任意时刻历史行总数 ≤ **60**（结构上界 2×30） | 页面内 MutationObserver+4ms 采样峰值 **60**；应用计数峰值 60；全文档 `<li>` 峰值 66，均 ≤70 |
| 提交“暂离时保留行数 / 恢复时新建行数” | 页面 `#row-metrics` 实时显示，`window.__furniture.metrics` 与 `tests/results/furniture-metrics.json` 记录；验证脚本用独立 MutationObserver 复核新建数 | **暂离保留 30 行；恢复新建 30 行**（独立观察者一致） |
| 无标签椅被拒 | “确认无标签椅”只出拒绝结论，不产生回执 | 拒绝文案含“无标签/拒绝”，台账数不变 |
| 同号复核无新增回执 | 收讫以标签为幂等键 `R-FN-<标签>`；重复确认返回“同号复核”同一回执 | A02、A01 重复确认后台账始终 5 张、单件回执各 1 张 |
| 五件已归且 G06 待归 | A01–A05 可归位；G06 是封签柜，点“确认归位”被规则拒绝，只能“核对 G06 封签”留临时保管记录；看板/摘要/徽标一致 | 终态 `received=[A01..A05]`，摘要“5 件已归 · 1 件待归”，G06 徽标“待归 · TMP”，封签记录 1 条且不进归位台账 |

## 二、相对附件旧页（fixture `dist/app.js`）的缺陷修复

1. **数据串件（核心 bug）**：旧 `show()` 用 `all[key==='A02'?'A01':key]`，A02 打开的是 A01 的 180 条。新版 `loadHistory()` 后只取 `historyData[id]`，六件数据严格隔离。
2. **DOM 条目爆炸**：旧版 `pageSize=180` 一次渲染全部记录，且历史区 `hidden` 时 180 个 `<li>` 仍挂在 DOM。新版改为每段 30 条的窗口渲染，冷开目录时 **0 条历史行**，历史 JSON 也在首次打开历史时才懒加载。
3. **没有逐条键盘续读、位置不恢复**：旧版只有“下一段/末段”整页跳转且 `retain=false`。新版实现方向键逐条、跨段自动重建、每件游标/段记忆，以及“切件保留段 → 切回按段恢复”。
4. **切件保留逻辑半成品**：旧版虽有 `#parked` 容器与 `retain` 开关，但默认关闭且交换逻辑会把两段都长期挂在 DOM。新版用单一隐藏保留槽 + 游标持久化，保证隐藏行同样受 70 条上限约束，并对“保留/新建”行数计数。
5. **确认无幂等、无标签可通过、非逐件**：新版逐标签确认、标签级幂等收讫、无标签拒绝、G06 封签柜不可判归位。

## 三、目录结构

```
.
├── dist/                        # 浏览器发布版（可直接静态托管，Docker 仅 COPY 此目录）
│   ├── index.html               # 家具归位工作台单页（目录/身份栏/历史面板/台账/计量）
│   ├── app.js                   # 状态机、分段窗口、键盘续读、暂离-恢复、幂等收讫、计量钩子
│   ├── history.json             # 六件流转记录：A01/A02 为附件原始 180+180（末条 E17/TMP），
│   │                            #   A03=48(E19)、A04=36(E20)、A05=52(E21)、G06=64(TMP，含封签核验)
│   └── lab.json                 # 演练服务器配置（当前无注入延迟）
├── server.py                    # 标准库静态服务器（no-store；保留按 lab.json 注入延迟的能力）
├── tests/
│   ├── verify.mjs               # 本题 Chromium/Playwright 验证（59 项断言，复刻题面键盘序列）
│   ├── package.json             # playwright 1.65.1
│   └── results/                 # 验证产物：verify.md / verify.json / furniture-metrics.json / 截图
├── Dockerfile                   # python:3.12-slim，COPY server.py + dist，EXPOSE 8080，带健康检查
├── docker-compose.yml           # 一键启动 handover-console:1.0.0，端口 8080
└── README.md
```

自动化钩子（供外部校验/二次脚本使用）：页面加载后暴露
`window.__furniture`（别名 `window.__FURNITURE_WORKBENCH__`）与
`window.__FURNITURE_METRICS__`，提供 `state()/select()/openHistory()/setCursor()/gotoLast()/confirm()/
rejectUnknownChair()/sealCheck()` 与 `metrics`（含 `parkEvents`、`restoreEvents`、
`a01LeaveRetainedRows`、`a01RestoreCreatedRows`、`peakAttachedRows`）。
历史行同时带 `data-history`（兼容附件选择器）与 `data-history-row`、`data-item`、`data-n`（1-based 条号）、
`data-seg`（1-based 段号）。

## 四、本地启动

### 方式 A：Python 标准库（无需安装依赖，推荐用于验证）

```bash
cd /workspace/173-feature-5
python3 server.py dist --port 8080
# 容器内固定解释器：
/opt/python-3.12/bin/python3 server.py dist --port 8080
```

浏览器打开：**http://127.0.0.1:8080/** （即 `dist/index.html`，家具归位工作台）。
所有响应带 `Cache-Control: no-store`，冷开统计可复现。

也可用附件自带的复现入口托管同一 `dist`：`python lab.py dist`（位于解压附件目录），它会打印随机端口地址。

### 方式 B：Docker 一键启动

```bash
cd /workspace/173-feature-5
docker compose up --build
# 访问 http://127.0.0.1:8080/
```

> 本隔离容器内没有 Docker 守护进程/CLI（`which docker` 为空），Dockerfile 与 Compose 已按要求交付、
> 路径与 `COPY dist` 均已核对，但**未在本机实际构建运行**；功能验证全部使用方式 A + Chromium 完成。

## 五、测试账号与身份说明

本演练**没有登录体系、没有账号密码**：页面即“家具归位柜台”工作台，打开即可操作。
“沿用房间号、住户及工长身份”体现为页面顶部身份栏与每张收讫/封签记录中的固定上下文：

- 房间号：**E17 · 东卧室**（与既有交接台的东卧室 E17、交接单号 HJ-E17 一致；A01 末条地点即原位 E17）；
- 住户：**林晚晴（业主）**；
- 工长：**赵磊（工组 HJ-E17）**；
- 柜台：家具归位柜台（工作人员）。

重置演练：打开 `http://127.0.0.1:8080/?reset=1` 会清空本机 `localStorage` 中的收讫/游标后全新开始；
页面上的“重置本台演练”按钮等价（清空后刷新）。验证脚本每次使用禁缓存的全新浏览器上下文，结果可重复。

## 六、本题验证方式（Chromium）

前置：Node 22 与 Playwright 1.65.1 + Chromium 1255（本容器已全局预装，浏览器缓存位于
`~/.cache/ms-playwright/chromium-1255`；`tests/node_modules/playwright` 已软链到全局包，
`verify.mjs` 还内置了指向 `/opt/node-22/lib/node_modules/playwright` 的回退解析）。
其他机器可在 `tests/` 下 `npm install`（`package.json` 已声明 playwright 1.65.1）。

```bash
# 终端 1：启动静态服务器
python3 server.py dist --port 8080

# 终端 2：运行 Chromium 验证
cd tests
node verify.mjs            # 或 npm test；可用 BASE_URL=http://host:port 改地址
```

脚本以禁缓存上下文做真冷开，自动完成：目录冷开与懒加载探针 → 题面键盘序列
（A01 开历史→第 30/31 条→切 A02 读末条 TMP→切回 A01 恢复第 2 段第 31 条→
返回 A02 目录焦点→确认 A02）→ 无标签拒绝 → 同号复核幂等 → 逐件确认 A01/A03/A04/A05 →
G06 拒绝归位 + 封签核对 → 终态五件已归/G06 待归 → G06 历史末条 TMP →
全程 DOM 行峰值采样 → 新文档冷开恢复。产物：

- `tests/results/verify.md`：59 项断言明细表 + 事件流；
- `tests/results/verify.json`：机读全量结果；
- `tests/results/furniture-metrics.json`：本题要求提交的行数与上限；
- `tests/results/shot-*.png`：冷开、A01 第 31 条、A02 末条、恢复段、A02 目录焦点、
  A02 已确认、最终台账、冷开恢复等截图。

## 七、实测结论（2026-12-08，本容器 Chromium 1255 / Playwright 1.65.1，59/59 PASS，退出码 0）

**题面要求提交的两个行数（实测）：**

| 指标 | 数值 | 采集方式 |
| --- | --- | --- |
| 柜台暂离 A01（读到第 31 条后切去 A02）时保留的历史行数 | **30 行** | 切换瞬间 `#parked li[data-history-row][data-item=A01]` 计数 = 30；应用 `metrics.a01LeaveRetainedRows=30`；对应第 2 段 31–60 |
| 切回 A01 重新打开历史、恢复离开段时新建的历史行数 | **30 行** | 恢复前在 `#lines` 安装 MutationObserver，新建 `li[data-history-row]` 计数 = 30；应用 `metrics.a01RestoreCreatedRows=30`；恢复后焦点/游标为第 31 条 |
| 全程挂在 DOM 的历史条目峰值（含 `#parked` 隐藏条） | **60 ≤ 70** | 页面内 MutationObserver + 4ms 轮询独立采样 `maxHist=60`；应用侧 `peakAttachedRows=60`；全文档 `<li>` 峰值 66 |

业务核对（全部通过）：

- **无标签椅被拒**：“标签未确认：无标签椅被拒绝归位”，台账不新增；
- **同号复核无新增回执**：A02 重复确认返回同一张 `R-FN-A02`，A01 同理；归位台账始终 5 张；
- **五件已归**：`R-FN-A01 … R-FN-A05` 各一张，回执含 E17/东卧室、住户林晚晴、工长赵磊 HJ-E17；
- **G06 待归**：封签柜仍在临时保管处 TMP，点确认归位被规则拒绝，封签核对仅入“封签核对记录”
  （1 条），目录徽标“待归 · TMP”，东卧室看板明示“G06 为东卧室唯一待归件”；
- **数据隔离**：A02 末条实测 `A02 · 180 · TMP`，A01 末条 `A01 · 180 · E17`，互不串读；
- **键盘与焦点**：纯键盘完成打开与 30→31 跨段续读；最终 `document.activeElement.id === 'A02'`；
- **冷开**：首屏仅请求 `/` 与 `/app.js`，目录六件立即可用、历史行 0；`/history.json` 仅在首次打开历史时请求一次；
- **冷开恢复**：同浏览器新文档打开 `/`，5 张收讫与“5 件已归”从 localStorage 恢复，且不自动挂载历史行；
- 主序列无任何页面脚本错误。

## 八、边界说明

- 这是虚构演练：`history.json` 为题目附件数据（A01/A02 与附件 `dist/history.json` 内容逐字一致）
  加按同格式补全的其余四件；收讫编号 `R-FN-<标签>` 为前端幂等键，不代表真实仓储系统。
- 状态存于浏览器 `localStorage`（键 `furniture-return:173-5:v1`），不跨设备/后端一致；
  服务器 `server.py` 只做静态发布与 `lab.json` 延迟演练，不提供业务 API，因此本前端项目不涉及 OpenAPI/Swagger 要求。
- 分段大小 `SEG=30` 是为精确覆盖题面“第 30/31 条跨段”并把双容器历史行上界压到 60（< 70）；
  若调整段长，`app.js` 中 `SEG` 与验证脚本的期望需同步。
