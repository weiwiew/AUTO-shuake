// 未完成任务点的内容类型扫描 + 耗时估算（ZCode 内置浏览器版）
//
// 数据来源：_out/iab_state.json 里章节页读到的 pending>0 的小节。
// 对每个这样的小节，打开它的 knowledge cards 页（num=0,1,2...），读 window.mArg.attachments
// （每个任务点的 type / 名称 / 时长 / 是否已通过），直到未完成数对上章节页的 pending。
//
// 调用方式（在 ZCode 的 mcp__node_repl__js 里，和 collect.mjs 一样）：
//   const { pathToFileURL } = await import('node:url');
//   const { scanTasks } = await import(pathToFileURL('./scan_tasks.mjs').href);
//   await scanTasks({ globals: globalThis, outDir: './_out', reset: true });
//
// 每次调用在 budgetMs 内尽量多扫几个小节，状态落盘 _out/tasks_state.json，可断点续跑。

import fs from 'node:fs';
import path from 'node:path';

const CARD_BASE = 'https://mooc1.chaoxing.com/mooc-ans/knowledge/cards';

export function cardsUrl(sec, num) {
  return (
    `${CARD_BASE}?clazzid=${sec.clazzId}&courseid=${sec.courseId}&knowledgeid=${sec.chapterId}` +
    `&num=${num}&ut=s&cpi=${sec.personId}&v=2025&mooc2=1`
  );
}

// 页面内读取：mArg.attachments + 每个任务点 DOM 上的「已完成」标记（.ans-attach-ct.ans-job-finished）
// 带 knowledgeid/num 校验：页面导航可能还没换完，旧的 mArg 不能拿来当新卡的结果。
function cardProbeJs(kid, num) {
  return `(() => {
  const qs = new URLSearchParams(location.search);
  if (qs.get('knowledgeid') !== ${JSON.stringify(String(kid))} || qs.get('num') !== ${JSON.stringify(String(num))}) return null;
  const hasMarg = typeof mArg !== 'undefined' && !!mArg;
  if (hasMarg) {
    const atts = mArg.attachments || [];
    const els = Array.from(document.querySelectorAll('.ans-attach-ct'));
    const tasks = [];
    atts.forEach((a) => {
      if (!(a.jobid || a.job)) return;
      const prop = a.property || {};
      let finished = null;
      if (a.jobid) {
        const el = els.find(e => {
          const f = e.querySelector('iframe');
          const jid = f ? (f.getAttribute('jobid') || '') : '';
          return jid && (jid === String(a.jobid) || jid.indexOf(String(a.jobid)) >= 0);
        });
        if (!el) {
          // 有些任务点不是 iframe：用 aria-label（任务点已完成/未完成）兜底
          const icon = els.find(e => {
            const lab = (e.querySelector('.ans-job-icon') || {getAttribute: () => ''}).getAttribute('aria-label') || '';
            return lab && e.getAttribute('data-jobid') === String(a.jobid);
          });
          if (icon) finished = /ans-job-finished/.test(icon.className || '');
        } else finished = /ans-job-finished/.test(el.className || '');
      }
      tasks.push({
        type: a.type || prop.module || 'unknown',
        name: prop.name || a.name || prop.title || '',
        jobid: String(a.jobid || ''),
        module: prop.module || '',
        href: prop.href || '',
        workid: prop.workid || '',
        duration: Number(a.attDuration || a.duration || 0) || null,
        doublespeed: prop.doublespeed === undefined || prop.doublespeed === null ? null : String(prop.doublespeed),
        isPassed: (typeof a.isPassed === 'boolean') ? a.isPassed : null,
        finished: finished,
      });
    });
    return { state: 'ok', nAtt: atts.length, nEls: els.length, tasks: tasks };
  }
  if (document.readyState === 'complete') {
    const t = document.body ? (document.body.innerText || '') : '';
    if (/暂无内容/.test(t) && !document.querySelector('iframe')) return { state: 'empty' };
  }
  return null;
})()`;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function pad(n) { return String(n).padStart(2, '0'); }
function nowStr(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
function stampStr(d = new Date()) {
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-` +
    `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}
function mmss(sec) {
  const s = Math.round(Number(sec) || 0);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h ? `${h}:${pad(m)}:${pad(r)}` : `${m}:${pad(r)}`;
}

async function ensureAgent(globals) {
  if (globals.agent && globals.agent.browsers) return globals.agent;
  const root = process.env.ZCODE_PLUGIN_ROOT ?? process.env.CLAUDE_PLUGIN_ROOT;
  if (!root) throw new Error('ZCODE_PLUGIN_ROOT 不可用，无法加载浏览器运行时');
  const { pathToFileURL } = await import('node:url');
  const { setupBrowserRuntime } = await import(pathToFileURL(path.join(root, 'scripts', 'browser-client.mjs')).href);
  await setupBrowserRuntime({ globals });
  if (!globals.agent) throw new Error('浏览器运行时初始化失败');
  return globals.agent;
}

async function evalIn(tab, expr) {
  return await tab.playwright.evaluate(expr);
}

async function waitEval(tab, expr, timeoutMs, pollMs = 400) {
  const end = Date.now() + Math.max(0, timeoutMs);
  while (Date.now() < end) {
    try {
      const v = await evalIn(tab, expr);
      if (v) return v;
    } catch (_e) { /* 页面导航中，继续等 */ }
    await sleep(pollMs);
  }
  return null;
}

async function gotoPage(tab, url) {
  await tab.goto(url);
  try { await tab.playwright.waitForLoadState({ state: 'domcontentloaded' }); } catch (_e) {}
}

async function pickTab(browser) {
  const tabs = await browser.tabs.list();
  const ranked = tabs
    .filter((t) => /chaoxing\.com/i.test(t.url || ''))
    .sort((a, b) => (/passport/i.test(a.url || '') ? 1 : 0) - (/passport/i.test(b.url || '') ? 1 : 0));
  if (ranked.length) return await browser.tabs.get(ranked[0].id);
  const tab = await browser.tabs.new();
  try { await gotoPage(tab, 'https://i.chaoxing.com/base'); } catch (_e) {}
  return tab;
}

// ---------------------------------------------------------------------------

function taskIsDone(t) {
  // 视频的 isPassed 来自服务端附件数据，最可信，优先于 DOM class（DOM class 可能还没刷上）
  if (t.isPassed === true) return true;
  if (t.finished === true) return true;
  if (t.finished === false) return false;
  if (t.isPassed === false) return false;
  return false; // 未知按未完成（保守）
}

function buildTodo(iabState) {
  const todo = [];
  for (const c of (iabState.courses || [])) {
    for (const unit of (c.chapters || [])) {
      for (const s of (unit.sections || [])) {
        if (s.hasCount === false) continue;
        if (!s.chapterId) continue;
        const pending = Number(s.pending) || 0;
        if (pending <= 0) continue;
        todo.push({
          key: `${c.clazzId}:${s.chapterId}`,
          clazzId: c.clazzId, courseId: c.courseId, personId: c.personId,
          courseName: c.name || '', unit: unit.title || '',
          number: s.number || '', name: s.name || '',
          chapterId: String(s.chapterId), pending,
          status: 'todo',
        });
      }
    }
  }
  return todo;
}

function freshState(todo, collectedAt) {
  return {
    startedAt: nowStr(),
    collectionAt: collectedAt || null,
    total: todo.length,
    index: 0,
    finished: false,
    doneAt: null,
    sections: todo,
  };
}

function saveState(p, st) { fs.writeFileSync(p, JSON.stringify(st, null, 2), 'utf8'); }
function loadState(p) {
  if (!fs.existsSync(p)) return null;
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_e) { return null; }
}

// 扫描一个小节：返回 {cards, unfinished, error, enough}
async function scanOne(tab, sec, deadline) {
  const cards = [];
  let unfinished = [];
  let emptyRun = 0;
  let error = null;

  for (let num = 0; num < 6; num++) {
    if (Date.now() > deadline - 1500) { error = 'budget'; break; }
    const remain = Math.max(1500, deadline - Date.now());
    try {
      await gotoPage(tab, cardsUrl(sec, num));
    } catch (e) {
      error = `导航失败: ${String((e && e.message) || e)}`;
      break;
    }
    const waitMs = Math.min(num === 0 ? 15000 : 6000, remain);
    const probe = await waitEval(tab, cardProbeJs(sec.chapterId, num), waitMs, 400);
    if (!probe) {
      if (num === 0) error = '卡片页没读到 mArg（超时）';
      else if (unfinished.length < sec.pending) error = `第 ${num} 张卡没读到内容（超时）`;
      break;
    }
    if (probe.state === 'empty') {
      emptyRun++;
      if (unfinished.length >= sec.pending || emptyRun >= 2) break;
      continue;
    }
    emptyRun = 0;
    const tasks = probe.tasks || [];
    cards.push({ num, nAtt: probe.nAtt, nEls: probe.nEls, tasks });
    for (const t of tasks) {
      if (!taskIsDone(t)) {
        unfinished.push({ ...t, card: num });
      }
    }
    if (unfinished.length >= sec.pending) break;
    if (unfinished.length < sec.pending && num === 0 && tasks.length === 0) {
      // 空的第一张卡不立即放弃（极少数情况内容在后续卡上），交给循环继续
    }
  }

  if (unfinished.length > sec.pending) {
    // 理论上不该发生：标注出来，保留扫描结果
  }
  return { cards, unfinished, error };
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------

export async function scanTasks(opts = {}) {
  const outDir = opts.outDir || path.join(process.cwd(), '_out');
  const budgetMs = Number.isFinite(opts.budgetMs) ? opts.budgetMs : 80000;
  const reset = !!opts.reset;
  const globals = opts.globals || globalThis;
  fs.mkdirSync(outDir, { recursive: true });

  const statePath = path.join(outDir, 'tasks_state.json');
  const iabPath = path.join(outDir, 'iab_state.json');

  let st = reset ? null : loadState(statePath);
  if (st && st.finished) return summaryOf(st, { done: true, alreadyFinished: true });

  if (!st) {
    if (!fs.existsSync(iabPath)) {
      throw new Error('缺少 _out/iab_state.json：先跑 collect.mjs 完成章节统计');
    }
    const iab = JSON.parse(fs.readFileSync(iabPath, 'utf8'));
    if (!iab.finished) throw new Error('iab_state.json 里的采集还没完成，先跑完 collect.mjs');
    st = freshState(buildTodo(iab), iab.collectedAt);
    saveState(statePath, st);
  }

  const agent = await ensureAgent(globals);
  const browser = await agent.browsers.get('iab');
  const deadline = Date.now() + budgetMs;
  const tab = await pickTab(browser);

  while (st.index < st.sections.length && Date.now() < deadline - 800) {
    const sec = st.sections[st.index];
    if (sec.status === 'done') { st.index++; continue; }
    const r = await scanOne(tab, sec, deadline);
    if (r.error === 'budget') break; // 留给下一次调用
    sec.cards = r.cards;
    sec.unfinished = r.unfinished;
    sec.found = r.unfinished.length;
    if (r.error) sec.error = r.error;
    if (r.unfinished.length !== sec.pending) {
      sec.mismatch = { pending: sec.pending, found: r.unfinished.length };
    }
    sec.status = 'done';
    st.index++;
    saveState(statePath, st);
  }

  if (st.index >= st.sections.length) {
    st.finished = true;
    st.doneAt = nowStr();
    const stamp = stampStr();
    const report = buildReport(st);
    fs.writeFileSync(path.join(outDir, `任务类型分析_${stamp}.md`), report, 'utf8');
    fs.writeFileSync(path.join(outDir, '任务类型分析_latest.md'), report, 'utf8');
    const jsonFile = path.join(outDir, `tasks_${stamp}.json`);
    fs.writeFileSync(jsonFile, JSON.stringify(st, null, 2), 'utf8');
    st.files = { json: jsonFile, md: path.join(outDir, '任务类型分析_latest.md') };
    saveState(statePath, st);
  } else {
    saveState(statePath, st);
  }

  return summaryOf(st);
}

function summaryOf(st, extra = {}) {
  return {
    done: !!st.finished,
    ...(extra.alreadyFinished ? { alreadyFinished: true } : {}),
    index: st.index,
    total: st.sections.length,
    progress: `${st.index}/${st.sections.length}`,
    ...(st.finished ? { files: st.files || null, doneAt: st.doneAt } : {}),
  };
}

// ---------------------------------------------------------------------------
// 汇总报告
// ---------------------------------------------------------------------------

const TYPE_LABELS = {
  video: '视频', document: '文档', doc: '文档', pdf: '文档', ppt: '文档', pptx: '文档',
  image: '文档', text: '文档', audio: '音频', live: '直播',
  hyperlink: '超链接任务', insertbbs: '讨论区发帖', bbs: '讨论区发帖',
  workid: '章节测验/作业', work: '章节测验/作业', exam: '考试', quiz: '章节测验/作业',
  homework: '章节测验/作业', vote: '投票/问卷', questionnaire: '投票/问卷',
  survey: '投票/问卷', test: '测试', report: '报告',
};

function typeGroup(type) {
  const t = String(type || '').toLowerCase();
  if (t === 'video') return 'video';
  if (['document', 'doc', 'pdf', 'ppt', 'pptx', 'image', 'text'].includes(t)) return 'doc';
  if (t === 'hyperlink') return 'link';
  if (['insertbbs', 'bbs'].includes(t)) return 'bbs';
  if (['workid', 'work', 'exam', 'quiz', 'homework', 'test'].includes(t)) return 'quiz';
  if (['audio', 'live'].includes(t)) return 'media';
  if (['vote', 'questionnaire', 'survey', 'report'].includes(t)) return 'other';
  return 'other';
}

const GROUP_LABELS = {
  video: '视频', doc: '文档', quiz: '章节测验/作业', bbs: '讨论区发帖',
  link: '超链接任务', media: '音频/直播', other: '其他',
};

function rateAllowed(t) {
  const ds = t.doublespeed;
  if (ds === null || ds === undefined) return true;
  const s = String(ds).trim().toLowerCase();
  if (['1', 'true', 'yes', 'y', 'on'].includes(s)) return true;
  if (['0', 'false', 'no', 'n', 'off', ''].includes(s)) return false;
  return true;
}

export function buildReport(st) {
  const sections = (st.sections || []).filter((s) => s.status === 'done');
  const tasks = [];
  let mismatchCount = 0;
  for (const s of sections) {
    for (const t of (s.unfinished || [])) tasks.push({ ...t, section: s });
    if (s.mismatch) mismatchCount++;
  }

  const byGroup = new Map();
  for (const t of tasks) {
    const g = typeGroup(t.type);
    if (!byGroup.has(g)) byGroup.set(g, []);
    byGroup.get(g).push(t);
  }
  const count = (g) => (byGroup.get(g) || []).length;

  const videos = byGroup.get('video') || [];
  const videoSec = videos.reduce((a, t) => a + (Number(t.duration) || 0), 0);
  const fastVideos = videos.filter(rateAllowed);
  const fastSec = fastVideos.reduce((a, t) => a + (Number(t.duration) || 0), 0);
  // 平台判定通过线约 86%~91%（旧版实测），按 92% 估实际需要看的时长
  const passFactor = 0.92;

  const docs = byGroup.get('doc') || [];
  const docsSec = docs.length * 34; // 旧版实测：自动翻到底平均 34s/个
  const quiz = count('quiz');
  const bbs = count('bbs');
  const links = count('link');
  const other = count('other');
  const media = count('media');

  const totalPending = (st.sections || []).reduce((a, s) => a + (s.pending || 0), 0);
  const foundTotal = tasks.length;

  const L = [];
  L.push('# 未完成任务点 · 内容类型与耗时估算');
  L.push('');
  L.push(`> 生成时间：${nowStr()}`);
  L.push(`> 数据来源：_out/iab_state.json（采集于 ${st.collectionAt || ''}）+ 逐小节 knowledge cards 页`);
  L.push('');
  L.push(`**扫描范围**：${sections.length} 个有待办的小节，章节页未完成任务点合计 **${totalPending}** 个；`);
  L.push(`卡片页实际扫到未完成任务点 **${foundTotal}** 个` +
    (mismatchCount ? `（⚠ ${mismatchCount} 个小节对不上，见文末）` : '（与章节页一致）') + '。');
  L.push('');

  L.push('## 一、未完成内容类型统计');
  L.push('');
  L.push('| 类型 | 数量 | 说明 |');
  L.push('|------|------|------|');
  L.push(`| 视频 | ${videos.length} | 合计时长 ${mmss(videoSec)}（${(videoSec / 3600).toFixed(2)} 小时） |`);
  L.push(`| 文档（PDF/PPT/图片/文本） | ${docs.length} | |`);
  L.push(`| 章节测验/作业 | ${quiz} | 需要本人作答 |`);
  L.push(`| 讨论区发帖 | ${bbs} | 需要本人发帖 |`);
  L.push(`| 超链接任务 | ${links} | 需要本人打开链接完成 |`);
  if (media) L.push(`| 音频/直播 | ${media} | |`);
  if (other) L.push(`| 其他/未知 | ${other} | 类型: ${[...new Set((byGroup.get('other') || []).map((t) => t.type))].join(', ')} |`);
  L.push('');

  L.push('## 二、预计耗时');
  L.push('');
  L.push('### 可由程序自动完成的部分（视频 + 文档）');
  L.push('');
  L.push(`- **视频 ${videos.length} 个，原始时长 ${(videoSec / 3600).toFixed(2)} 小时**`);
  L.push(`  - 按 1x 完整播放：约 **${(videoSec / 3600).toFixed(2)} 小时**`);
  L.push(`  - 按平台通过线 ~92% 提前收工：约 **${((videoSec * passFactor) / 3600).toFixed(2)} 小时**`);
  if (fastVideos.length) {
    const est = fastVideos.reduce((a, t) => a + (Number(t.duration) || 0) * passFactor / 2, 0) +
      (videoSec - fastSec) * passFactor;
    const explicitFast = videos.filter((t) =>
      ['1', 'true', 'yes', 'y', 'on'].includes(String(t.doublespeed ?? '').trim().toLowerCase())).length;
    const extra = fastVideos.length - explicitFast;
    L.push(`  - 其中 ${explicitFast} 个附件标了 doublespeed=1` +
      (extra > 0 ? `（另 ${extra} 个未标，按允许试）` : '') +
      `；若都能 2x：约 **${(est / 3600).toFixed(2)} 小时**`);
  } else {
    L.push('  - 附件均未标允许倍速，只能 1x');
  }
  L.push(`- **文档 ${docs.length} 个**：按旧版实测平均 34s/个（自动翻到底）≈ **${mmss(docsSec)}**（约 ${(docsSec / 60).toFixed(1)} 分钟）`);
  L.push(`- 合计（程序自动可完成）：1x 约 **${((videoSec * passFactor + docsSec) / 3600).toFixed(2)} 小时**` +
    (fastVideos.length ? `；允许倍速时约 **${(((fastVideos.reduce((a, t) => a + (Number(t.duration) || 0) * passFactor / 2, 0) + (videoSec - fastSec) * passFactor) + docsSec) / 3600).toFixed(2)} 小时**` : ''));
  L.push('');
  L.push('### 需要你本人完成的部分（测验/发帖/链接）');
  L.push('');
  const qLo = quiz * 1, qHi = quiz * 2;
  const bLo = bbs * 3, bHi = bbs * 5;
  const lLo = links * 1, lHi = links * 2;
  L.push(`- **章节测验/作业 ${quiz} 个**：按每个 1~2 分钟 ≈ **${qLo}~${qHi} 分钟**`);
  L.push(`- **讨论区发帖 ${bbs} 个**：按每个 3~5 分钟 ≈ **${bLo}~${bHi} 分钟**`);
  L.push(`- **超链接任务 ${links} 个**：按每个 1~2 分钟 ≈ **${lLo}~${lHi} 分钟**`);
  const mLo = qLo + bLo + lLo, mHi = qHi + bHi + lHi;
  L.push(`- 人工合计：约 **${mLo}~${mHi} 分钟**（${(mLo / 60).toFixed(1)}~${(mHi / 60).toFixed(1)} 小时）`);
  L.push('');
  L.push('> 说明：文档 34s/个来自旧版自动翻页的实测均值；测验/发帖/链接是粗估，按题目数量和个人速度会有出入。');
  L.push('');

  L.push('## 三、按课程分布');
  L.push('');
  L.push('| 课程 | 未完成 | 视频(时长) | 文档 | 测验/作业 | 发帖 | 超链接 | 其他 |');
  L.push('|------|-------|-----------|------|-----------|------|--------|------|');
  const clazzByName = new Map();
  for (const s of (st.sections || [])) {
    if (!clazzByName.has(s.courseName)) clazzByName.set(s.courseName, new Set());
    clazzByName.get(s.courseName).add(s.clazzId);
  }
  const courseOrder = [];
  const courseAgg = new Map();
  for (const s of (st.sections || [])) {
    const ckey = `${s.courseName}||${s.clazzId}`;
    if (!courseAgg.has(ckey)) {
      courseAgg.set(ckey, { pending: 0, v: 0, vsec: 0, doc: 0, quiz: 0, bbs: 0, link: 0, other: 0 });
      courseOrder.push(ckey);
    }
    const a = courseAgg.get(ckey);
    a.pending += s.pending || 0;
    for (const t of (s.unfinished || [])) {
      const g = typeGroup(t.type);
      if (g === 'video') { a.v++; a.vsec += Number(t.duration) || 0; }
      else if (g === 'doc') a.doc++;
      else if (g === 'quiz') a.quiz++;
      else if (g === 'bbs') a.bbs++;
      else if (g === 'link') a.link++;
      else a.other++;
    }
  }
  for (const ckey of courseOrder) {
    const [name, clz] = ckey.split('||');
    const label = clazzByName.get(name).size > 1 ? `${name}（clazzId=${clz}）` : name;
    const a = courseAgg.get(ckey);
    L.push(`| ${label} | ${a.pending} | ${a.v}（${mmss(a.vsec)}） | ${a.doc} | ${a.quiz} | ${a.bbs} | ${a.link} | ${a.other} |`);
  }
  L.push('');

  L.push('## 四、逐小节明细');
  L.push('');
  for (const s of (st.sections || [])) {
    if (!s.unfinished || !s.unfinished.length) continue;
    L.push(`### ${s.courseName} · ${s.number} ${s.name}（未完成 ${s.pending}）`);
    L.push('');
    for (const t of s.unfinished) {
      const label = TYPE_LABELS[String(t.type || '').toLowerCase()] || t.type || '未知';
      let extra = '';
      if (t.duration) extra += ` ${mmss(t.duration)}`;
      if (t.doublespeed !== null && t.doublespeed !== undefined) extra += ` 倍速=${t.doublespeed}`;
      if (t.href) extra += ` ${t.href}`;
      L.push(`- [${label}] ${t.name || '(无名)'}${extra}`);
    }
    if (s.mismatch) L.push(`- ⚠ 与章节页对不上：pending=${s.mismatch.pending}，扫到未完成=${s.mismatch.found}`);
    if (s.error) L.push(`- ⚠ ${s.error}`);
    L.push('');
  }

  if (mismatchCount) {
    L.push('## ⚠ 对不上的小节');
    L.push('');
    for (const s of st.sections) {
      if (s.mismatch) L.push(`- ${s.courseName} ${s.number} ${s.name}: pending=${s.mismatch.pending}, found=${s.mismatch.found}`);
    }
    L.push('');
  }

  L.push('---');
  L.push('');
  L.push(`_由 \`scan_tasks.mjs\`（内置浏览器）于 ${nowStr()} 生成_`);
  L.push('');
  return L.join('\n');
}
