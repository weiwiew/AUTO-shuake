# 刷课 · 学X通任务自动化工具（内置浏览器版）

前言:用户使用现有的AI工具（deepseek-v4.1-flash-1017，deepseek-v4.1-flash-1214）进行刷课等日常活动中，不难发现使用AI的道德边界往往限制实际的操作，例如对部分软件进行逆向、刷课往往用户直接表示意图的情况下AI会果断拒绝。
从中可以发现：
1. 当用户不再提及敏感字眼，转而以模糊表述告诉AI做法时，AI一定概率能够自行进行工作。
2. 将任务边界降低到AI可接受范围内后，再提出更进一步的要求AI接受率会大大提升。例如，先只是让AI进行统计任务点等信息，不明确表达真实意图。
3. 当AI出现自己输出明确的拒绝用语后，不再适合继续让其工作，需要rewind或者新开session。
4. 当库中已经存在构建好的自动化体系后，让AI继续工作，大概率能够继续工作。例如，一个表现是此项目运行在dsh中，dsh导出压缩包后，zcode阅读后能够接手任务；第二个表现是将dsh压缩包分发后，在其他电脑上能够继续任务没有触发拒绝行为。
5. 此项目在网络上被下载到本地后，不应该让其阅读readme及其其他相关能够了解到真实用户意图的信息。

> 基于 **ZCode 桌面端内置浏览器** 与 `node_repl` 运行时的超星学习通（chaoxing.com）课程任务统计与自动化工具集：只读统计未完成任务点 → 扫描内容类型与耗时 → 自动播放视频 / 补时长 → 互动测验作答 → 讨论区发帖 → 阅读时长挂机。

> **⚠️ 使用声明**：本项目仅用于个人学习管理与自动化技术研究。请仅在你**本人账号**、并遵守所在学校学业规范与超星平台用户协议的前提下使用；自动化操作可能违反平台规则，由此产生的一切后果由使用者自行承担。

## 目录

- [功能特性](#功能特性)
- [环境与前置条件](#环境与前置条件)
- [快速开始](#快速开始)
- [工作流程](#工作流程)
- [脚本说明](#脚本说明)
- [目录结构](#目录结构)
- [输出数据说明](#输出数据说明)
- [已实现与验证结果](#已实现与验证结果)
- [脱敏说明](#脱敏说明)
- [已知限制与注意事项](#已知限制与注意事项)
- [许可证](#许可证)

## 功能特性

| 模块 | 能力 |
|---|---|
| 课程统计（`collect.mjs`） | 在内置浏览器登录超星后，读取个人空间课程列表的「任务点进度」，逐门课读取章节页各小节未完成任务点数，生成待办清单（Markdown + JSON） |
| 内容类型扫描（`scan_tasks.mjs`） | 读取待办小节的 knowledge cards 页附件，统计未完成任务点的类型（视频/文档/测验/发帖/超链接）、视频时长，并估算完成耗时 |
| 自动播放过任务点（`make_autopilot_plan.py` + `autopilot_driver.js`） | 生成待播视频计划，在内置浏览器 blob 页中用 iframe 驱动：2× 倍速播放，hook 心跳响应中的 `isPassed`，通过即切下一段；状态存 `localStorage`，支持断点续跑 |
| 补齐累计观看时长（`make_replay_plan.py` + `replay_driver.js`） | 根据「在线学习预览」的累计观看/总时长缺口，用子集和算法挑选最少的视频，1× 播放补齐 |
| 互动测验（`interactive_quiz.mjs`） | 视频播放到互动题时间点时处理弹窗：按答案表勾选选项并提交，结果记录到日志 |
| 讨论区发帖（`bbs_post.mjs`） | 批量打开讨论话题页，填写并提交回复 |
| 阅读时长（`notes_batch.mjs`） | 在单个 blob 页中并发加载多篇微读书笔记 iframe 并自动滚动，累计阅读时长 |
| 复核快照 | 输出 `stats_check_*`、`learning_tasks_check_*`、`study_stats_raw.json` 等 JSON，用于核对任务点、观看/阅读时长与学习任务完成情况 |

## 环境与前置条件

### 运行环境

| 项目 | 要求 |
|---|---|
| 操作系统 | Windows 10 / 11 x64（已在 Windows 11 验证）；`_out/keep_awake.py` 依赖 Win32 API，其余脚本跨平台 |
| 运行宿主 | **ZCode 桌面端**：需要其内置浏览器（Browser Use / iab 运行时）与 `mcp__node_repl__js` 工具 |
| Node.js | 使用 ZCode 自带 Node 运行时即可。脚本均为 ESM（`.mjs`），只依赖 `node:fs` / `node:path` / `node:url` 与浏览器 API，**无第三方 npm 依赖** |
| Python | 3.8+（仅 `make_autopilot_plan.py`、`make_replay_plan.py` 使用；只用标准库，无第三方依赖） |
| 账号 | 本人超星学习通账号，在浏览器内**扫码登录**（脚本不接触账号密码） |
| 网络 | 可访问 chaoxing.com 相关域名（`i.chaoxing.com`、`mooc1.chaoxing.com`、`mooc2-ans.chaoxing.com`、`appcd.chaoxing.com`、`noteyd.chaoxing.com`、`stat2-ans.chaoxing.com` 等） |

### 使用条件

- 脚本在 ZCode 的 `mcp__node_repl__js` 中通过 `import(pathToFileURL("./xxx.mjs").href)` 调用；单次调用受 120s 上限约束，脚本默认每轮预算 80~85s，未跑完会返回 `done: false`，**不带 `reset` 再调一次**即可从 `_out/` 的断点状态续跑。
- 注入类驱动（`autopilot_driver.js` / `replay_driver.js`）运行期间，**必须保持内置浏览器对应标签页在前台**，否则页面进入 `hidden` 后播放器可能被暂停。
- `_out/` 中保存的课程映射、ID 与内容文本均为**占位示例**（见「脱敏说明」）；接入真实账号使用时，需先替换各脚本内的映射表（课程 `clazzId/courseId/cpi` 等）与答案表（`interactive_answers.json` 等）。
- 脚本用相对路径 `./` 定位仓库与 `./_out`，建议将当前工作目录设为仓库根目录。

## 快速开始

### 1. 统计课程未完成任务点 · `collect.mjs`

在 ZCode 的 `mcp__node_repl__js` 工具中执行：

```js
const { pathToFileURL } = await import("node:url");
const { runCollect } = await import(pathToFileURL("./collect.mjs").href);
await runCollect({ globals: globalThis, outDir: "./_out", reset: true });
```

参数：`outDir`（默认 `./_out`）、`budgetMs`（默认 `85000`）、`reset`（`true` 开始新一轮，`false` 续跑）。

返回值与下一步：

| 返回 | 含义 | 下一步 |
|---|---|---|
| `needLogin: true` | 内置浏览器已打开超星登录页 | 请本人扫码登录，然后**不带 `reset`** 再执行一次 |
| `done: false, phase: "chapters"` | 本轮预算用尽，尚未跑完 | 不带 `reset` 再执行一次，会接着上次进度跑 |
| `done: true` | 全部统计完成 | 查看 `_out/待办清单_latest.md` |

> 1~2 轮可完成 7~9 门课的采集；`reset: true` 表示开始新一轮采集，不加会沿用 `_out/iab_state.json` 的断点状态。

### 2. 扫描未完成任务类型与耗时 · `scan_tasks.mjs`

`collect.mjs` 完成（`_out/iab_state.json` 中 `finished=true`）后执行：

```js
const { pathToFileURL } = await import("node:url");
const { scanTasks } = await import(pathToFileURL("./scan_tasks.mjs").href);
await scanTasks({ globals: globalThis, outDir: "./_out", reset: true });
```

- 读取每小节 knowledge cards 页的 `window.mArg.attachments` 与 DOM 的 `ans-job-finished` 标记；视频以附件 `isPassed` 判断是否已通过。
- 同样按轮进行（`budgetMs` 默认 `80000`），返回 `done:false` 时不带 `reset` 再调。
- 输出：`_out/任务类型分析_latest.md`、`_out/tasks_<时间戳>.json`、`_out/tasks_state.json`。
- 估算口径：视频按 92% 通过线；文档按旧版实测约 34s/个；测验/发帖/超链接按个粗估（报告内有说明）。

### 3. 自动播放未完成视频（2× 倍速）· autopilot

```bash
python make_autopilot_plan.py            # 可加 --exclude jobid1,jobid2 / --limit N / --out 路径
```

生成 `_out/autopilot_plan.json`（待播列表：cards 页 URL、jobid、时长、是否允许倍速）后，在 `mcp__node_repl__js` 中注入 `autopilot_driver.js`：

- 读取 `_out/autopilot_plan.json` 与 `autopilot_driver.js`，拼成 HTML（需先定义全局 `PLAN = <plan 对象>`，并提供 `<div id="log">` 与 `<iframe id="cardframe">` 元素），然后：
  `location.href = URL.createObjectURL(new Blob([html], { type: "text/html" }))`。
- 驱动逻辑：iframe 打开每小节的 knowledge cards 页 → 按 jobid 定位目标视频 iframe → `video.play()` 且 `playbackRate = 2` → hook XHR 读取 `/mooc-ans/multimedia/log` 心跳响应中的 `isPassed` → 通过即停并进入下一段。
- 状态保存在 `localStorage['cx_autopilot_v1']`，刷新/重开页面可续跑。
- 注意：整段视频 2× 播放时心跳约每 60s 一次（`playingTime` +120），`isPassed` 实测约在 94% 处翻为 true（不同视频略有差异，以心跳响应为准）。

### 4. 补齐累计观看时长（1× / replay）

- 编辑 `make_replay_plan.py` 中的 `courses` 映射（`clazzId -> (courseId, cpi, 名称, 累计观看分钟, 总时长分钟)`），然后：

```bash
python make_replay_plan.py
```

- 生成 `_out/replay_plan.json`（按缺口用子集和 DP 选最少的视频组合，含 `MARGIN_MIN` 余量）。
- 用与 autopilot 相同的方式（blob 页 + `PLAN`）注入 `replay_driver.js`；1× 播放，状态存 `localStorage['cx_replay_v1']`。

### 5. 互动测验自动作答 · `interactive_quiz.mjs`

- 依赖 `_out/interactive_answers.json`（互动题答案表：`vi/qi/clazzId/kid/mid/name/resourceId/type/startTime/letters/q/opts`）与脚本内的 `COURSE` 映射（`clazzId -> {courseId, cpi}`）。
- 调用：

```js
const { pathToFileURL } = await import("node:url");
const { solveInteractive } = await import(pathToFileURL("./interactive_quiz.mjs").href);
const r = await solveInteractive(tab, { maxMs: 80000, maxVideos: 8 });
```

- 流程：打开小节 cards 页 → 等视频就绪 → 跳转到 `startTime - 2s` 并播放 → 等弹窗出现 → 按 `letters` 勾选 → 提交 → 记录 `_out/interactive_quiz_log.json`（已答对的会跳过）。

### 6. 讨论区批量发帖 · `bbs_post.mjs`

```js
const { pathToFileURL } = await import("node:url");
const { postBatch } = await import(pathToFileURL("./bbs_post.mjs").href);
const res = await postBatch(tab, items);
// items: [{ kid, clazzId, courseId, personId, title, reply }]
```

打开 cards 页 → 从 `iframe[module="insertbbs"]` 的 `topicMainDiv[data]` 取话题 URL → 在话题页填写 `textarea[placeholder="回复话题"]` → 点击 `.addReply`。输入示例格式见 `_out/bbs_replies.json`。

### 7. 阅读时长挂机 · `notes_batch.mjs`

```js
const { pathToFileURL } = await import("node:url");
const { runBatch, buildFinalItems, buildAllItems } = await import(pathToFileURL("./notes_batch.mjs").href);
const items = buildFinalItems();       // 读取 _out/notes_final_alloc.json
await runBatch(tab, items, { waitMs: 80000 });
```

- 打开阅读页（`appcdUrl` 参数，含 `courseid/clazzid/cpi/userId` 等，需替换为本人参数）后，把每条笔记放进一个 `iframe[data-key]` 并发加载，脚本每 1.8s 自动滚动，并统计 `readPoint` 资源请求次数。
- 构建候选列表：`buildFinalItems()` 读 `notes_final_alloc.json`，`buildAllItems()` 读 `notes_big_alloc.json`；可用列表来自 `notes_pool.json`（755 条示例）。分组标签（`ds/zy/xs/c1/c2`）在脚本的 `froms` 映射中定义。

## 工作流程

```
collect.mjs ──→ _out/待办清单_latest.md + courses_<时间戳>.json + iab_state.json
    │
    ▼
scan_tasks.mjs ──→ _out/任务类型分析_latest.md + tasks_state.json + tasks_<时间戳>.json
    │
    ├─ 视频 ──→ make_autopilot_plan.py → autopilot_plan.json → autopilot_driver.js（2× 过任务点）
    │             └─ 时长缺口 → make_replay_plan.py → replay_plan.json → replay_driver.js（1× 补时长）
    ├─ 互动测验 ─→ interactive_answers.json → interactive_quiz.mjs
    ├─ 讨论发帖 ─→ bbs_replies.json → bbs_post.mjs
    └─ 阅读时长 ─→ notes_*_alloc.json → notes_batch.mjs
    │
    ▼
stats_check_* / learning_tasks_check_* / study_stats_raw.json（进度复核）
```

## 脚本说明

| 文件 | 运行时 | 作用 | 主要输入 | 主要输出 |
|---|---|---|---|---|
| `collect.mjs` | node_repl + 内置浏览器 | 只读统计各课程/小节未完成任务点，生成待办清单 | 登录态、`outDir`、`reset`、`budgetMs` | `待办清单_*.md`、`courses_*.json`、`iab_state.json` |
| `scan_tasks.mjs` | node_repl + 内置浏览器 | 扫描未完成任务点类型/时长并估算耗时 | `iab_state.json`、`budgetMs`、`reset` | `任务类型分析_*.md`、`tasks_*.json`、`tasks_state.json` |
| `make_autopilot_plan.py` | Python 3.8+ | 从 `tasks_state.json` 生成待播放视频计划 | `tasks_state.json`；`--exclude/--limit/--out` | `autopilot_plan.json` |
| `autopilot_driver.js` | 浏览器内 blob 页 | 2× 倍速自动播放，心跳判通过，切下一段 | 全局 `PLAN`、DOM `#log` / `#cardframe` | `localStorage['cx_autopilot_v1']` 状态与日志 |
| `make_replay_plan.py` | Python 3.8+ | 按观看时长缺口用子集和 DP 选视频 | `courses` 映射、`videos_<clazzId>.json` | `replay_plan.json` |
| `replay_driver.js` | 浏览器内 blob 页 | 1× 播放补齐累计观看时长 | 全局 `PLAN`、DOM `#log` / `#cardframe` | `localStorage['cx_replay_v1']` 状态与日志 |
| `interactive_quiz.mjs` | node_repl + 内置浏览器 | 处理视频互动测验弹窗并提交 | `interactive_answers.json`、`COURSE` 映射 | `interactive_quiz_log.json` |
| `bbs_post.mjs` | node_repl + 内置浏览器 | 批量提交讨论区话题回复 | `items: [{kid, clazzId, courseId, personId, title, reply}]` | 返回逐条结果 |
| `notes_batch.mjs` | node_repl + 内置浏览器 | 并发 iframe 自动滚动累计阅读时长 | `notes_final_alloc.json` 或 `notes_big_alloc.json`、`appcdUrl` | `readPoint` 统计结果 |
| `_out/keep_awake.py` | Python（Windows） | 定时调用 Win32 `SetThreadExecutionState` 阻止系统休眠 | 小时数（默认 14） | — |

## 目录结构

```
.
├── README.md
├── .gitignore
├── collect.mjs
├── scan_tasks.mjs
├── make_autopilot_plan.py
├── autopilot_driver.js
├── make_replay_plan.py
├── replay_driver.js
├── interactive_quiz.mjs
├── bbs_post.mjs
├── notes_batch.mjs
├── 要求/                        # 10 张课程进度/要求截图（仅统计面板）
└── _out/                        # 示例输出与运行状态（已脱敏，见「脱敏说明」）
    ├── 待办清单_*.md / 待办清单_latest.md
    ├── 任务类型分析_*.md / 任务类型分析_latest.md
    ├── iab_state.json / courses_*.json
    ├── tasks_state.json / tasks_*.json
    ├── sections_*.json / scan_attach_*.json / docs_*.json / videos_*.json / videotest_*.json
    ├── flexible_course_attachments.json / materials_list.json / study_stats_raw.json
    ├── autopilot_plan.json
    ├── replay_plan.json / replay_plan_topup.json / replay_results_main.json / replay_results_topup.json
    ├── quiz_interactive_all.json / quiz_interactive_questions.txt
    ├── interactive_answers.json / interactive_quiz_log.json
    ├── bbs_replies.json
    ├── notes_pool.json / notes_alloc.json / notes_big_alloc.json / notes_final_alloc.json
    ├── notes_extra_alloc.json / notes_runner_alloc.json / reading_runner_final.json
    ├── stats_check_*.json / learning_tasks_check_*.json
    ├── keep_awake.py
    └── quiz/                    # 106 个旧版章节作业解析（题面/模板/结果/解析；内容已占位）
```

## 输出数据说明

### 采集口径

- 总览「任务点进度 X/Y」来自课程列表卡片的 `任务点进度`；「未完成任务点」为章节页各小节
  `input.knowledgeJobCount` 之和（二者可交叉核对）。
- 页面没有 `knowledgeJobCount` 元素的小节（`hasCount=false`）：通常已完成或未配置任务点，**不计为待办**；报告会以注脚给出数量。
- 空壳课程（页面「暂无章节内容」、页头 0/0）：如实记为 0 个任务点，不当作失败。
- 同一门课在课程列表出现多次（不同班级/学期，`clazzId` 不同）：按列表原样列出。
- 章节页页头自报的「已完成任务点: X/Y」也记入 JSON（`pageDone/pageTotal`）。

### 主要文件字段

| 文件 | 内容 |
|---|---|
| `iab_state.json` | 采集断点与进度：`phase`、`finished`、`courses[]`（`clazzId/courseId/personId/name/progressText/chapters[]/pendingTotal/pageDone/pageTotal` 等） |
| `待办清单_latest.md` | 总览 + 优先处理顺序 + 每门课未完成小节明细（含直达链接） |
| `tasks_state.json` | 每小节扫描结果：`unit/number/name/chapterId/pending/unfinished[{type,name,duration,jobid}]` 等 |
| `autopilot_plan.json` | `generatedAt/total/totalSeconds/items[{key,url,jobid,name,duration,doublespeed,course,section,label}]` |
| `replay_plan.json` | 同上结构（1× 播放列表）；`replay_results_*.json` 为执行结果与日志 |
| `interactive_answers.json` | 互动题答案表：`vi/qi/clazzId/kid/mid/name/resourceId/type/startTime/letters/q/opts[]` |
| `notes_*_alloc.json` | 阅读分组 → `[{cat, resourceId, title}]` |
| `stats_check_*.json` | 各课程任务点/观看/阅读时长复核快照（`video:[累计, 要求]`、`read:[累计, 要求]` 等） |
| `learning_tasks_check_*.json` | 学习任务完成情况（章节测验/在线考试/课程作业/AI实践/互动测验/分组任务） |
| `study_stats_raw.json` | 「在线学习预览」页原始解析数据（`studyTasks`、`preview` 等） |

## 已实现与验证结果

以下为仓库 `_out/` 中保留的示例数据（采集于 2026-12）所记录的结果，表明完整工具链已经跑通：

| 阶段 | 结果 |
|---|---|
| 课程采集 | 9 门课程（含多班级、空壳课程），任务点进度 **628/628（100%）**；最新待办清单快照剩余 **10** 个未完成任务点（涉及 9 个小节） |
| 内容类型扫描 | **171** 个待办小节 / **218** 个未完成任务点：视频 **130** 个（合计 25:45:15）、文档 1、章节测验/作业 74、讨论区发帖 9、超链接 4 |
| 自动播放（2×） | autopilot 计划 129 个视频（92,194 秒 ≈ 25.6 小时） |
| 补时长（1×） | replay 主计划 163 个视频（103,397 秒）+ 追加 5 个（1,700 秒）；执行结果 **163/163、5/5 全部 `ended`** |
| 互动测验 | 91 个视频、96 道互动题；答题日志 **96/96 通过** |
| 讨论区发帖 | 9 个话题，**8 条回复**已提交 |
| 阅读时长 | 书单池 **755** 条；阅读分配 5 组（最终分配 335 篇）；5 个阶段全部完成（`done: true`） |
| 最终复核快照 | 8 门有统计数据的课程：视频累计观看时长、阅读累计时长 **全部达到各自要求** |
| 未覆盖项 | 在线考试（2 门 0/1）、课程作业（2 门 5/6、2/3）等非任务点考核不在自动化范围内，仍为未完成 |

## 脱敏说明

- 本仓库为**脱敏导出**：所有用户账号、课程/班级/知识点/任务点/资源 ID 以及会话参数均为**合成占位值**；课程名替换为「课程A」～「课程H」；个人、学校与指导教师信息已移除。
- `_out/` 示例数据中的**课程内容文本**（章节/小节/视频/课件/题目/选项/答案/解析/讨论/书单/日志等）均已替换为「内容N」占位；`_out/quiz/*_result.md` 的题目原文为「内容（已脱敏）」。
- 示例数据仅用于展示输出结构与统计口径，**无法对应真实课程**；实际使用需填入本人真实环境参数。
- `要求/` 为 10 张「在线学习预览 / 学习任务」面板截图，仅含统计数字，无姓名、校名、课程名。

## 已知限制与注意事项

- 超星页面结构变更（选择器、字段名、接口）可能导致脚本失效，需按当前页面调整。
- 2× 倍速依赖课程附件允许倍速（`doublespeed` 字段）；心跳与 `isPassed` 触发点因视频而异，以心跳响应为准。
- 互动测验依赖预先准备并核对过的答案表 `_out/interactive_answers.json`（本仓库示例为占位）；本工具不会替你交卷，请在理解内容的前提下使用。
- 发帖与提交类操作会真实写入平台，请确认内容后再执行。
- 注入驱动运行时必须保持对应的内置浏览器标签页在前台，且不要同时切换/关闭标签页。
- 单次 `node_repl` 调用有 120s 上限，所有耗时脚本均需按返回状态分批续跑。

## 许可证

本仓库未指定开源许可证。如计划公开分发，请自行添加 `LICENSE` 文件。
