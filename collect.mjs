// 超星课程未完成统计 —— ZCode 内置浏览器（iab）版
//
// 流程：
//   1. 在内置浏览器里打开超星（i.chaoxing.com）；未登录时返回 needLogin，由用户手动扫码登录；
//   2. 从个人空间 → 课程列表读全部课程（任务点进度 done/total）；
//   3. 逐门课打开章节页，读 input.knowledgeJobCount（每个小节的未完成任务点数）；
//   4. 汇总写 _out/courses_<stamp>.json + _out/待办清单_<stamp>.md + 待办清单_latest.md。
//
// 在 ZCode 的 node_repl 里这样调用（每次最多跑 budgetMs，受单次 120s 上限约束，没跑完再调一次接着跑）：
//
//   const { pathToFileURL } = await import('node:url');
//   const { runCollect } = await import(pathToFileURL('./collect.mjs').href);
//   await runCollect({ outDir: './_out', reset: true })
//
// 只读采集：只读页面上的任务点计数，不播放、不点击、不提交。

import fs from 'node:fs';
import path from 'node:path';

const HOME_URL = 'https://i.chaoxing.com/base';

export function chapterUrl(c) {
  return (
    'https://mooc2-ans.chaoxing.com/mooc2-ans/mycourse/studentcourse' +
    `?courseid=${c.courseId}&clazzid=${c.clazzId}&cpi=${c.personId}`
  );
}

export function cardUrl(c, knowledgeId) {
  return (
    'https://mooc1.chaoxing.com/mooc-ans/knowledge/cards' +
    `?clazzid=${c.clazzId}&courseid=${c.courseId}&knowledgeid=${knowledgeId}` +
    `&num=0&ut=s&cpi=${c.personId}&v=2025&mooc2=1`
  );
}

// ---------------------------------------------------------------------------
// 页面内取数脚本（沿用旧版在真实页面上验过的选择器）
// ---------------------------------------------------------------------------

const COURSE_LIST_JS = String.raw`
(() => {
  let d = document;
  if (!d.querySelector('#courseList .course')) {
    const f = document.getElementById('frame_content');
    if (f) { try { if (f.contentDocument) d = f.contentDocument; } catch (e) {} }
  }
  const cards = d.querySelectorAll('#courseList .course');
  const out = [];
  cards.forEach(card => {
    const q = s => card.querySelector(s);
    const val = s => { const e = q(s); return e ? e.value : null; };
    const nameEl = q('.course-name');
    const linkEl = q('.course-info a.color1') || q('a.color1');
    const prog = q('.l-txt');
    const tip  = q('.bar-tip');
    out.push({
      courseId: val('input.courseId'),
      clazzId:  val('input.clazzId'),
      personId: val('input.curPersonId'),
      name: nameEl ? (nameEl.getAttribute('title') || nameEl.innerText).trim() : null,
      progressText: prog ? prog.innerText.replace(/\s+/g, ' ').trim() : null,
      percentText: tip ? tip.innerText.trim() : null,
      href: linkEl ? linkEl.getAttribute('href') : null,
    });
  });
  return out;
})()
`;

const CHAPTER_TREE_JS = String.raw`
(() => {
  const clean = s => (s || '').replace(/\s+/g, ' ').trim();

  // ---------- 新版布局：mooc2-ans/mycourse/studentcourse (v2) ----------
  const unitsNew = document.querySelectorAll('.chapter_unit');
  if (unitsNew.length) {
    const out = [];
    unitsNew.forEach(u => {
      const head = u.querySelector('.chapter_item');
      let title = '';
      if (head) {
        const t = head.querySelector('.catalog_name .clicktitle span[title]')
               || head.querySelector('.catalog_name .clicktitle');
        title = t ? clean(t.getAttribute('title') || t.innerText) : '';
      }
      const sections = [];
      u.querySelectorAll('.catalog_level .chapter_item').forEach(it => {
        const numEl = it.querySelector('.catalog_sbar');
        const jc    = it.querySelector('input.knowledgeJobCount');
        const tip   = it.querySelector('.bntHoverTips');
        const num   = numEl ? clean(numEl.innerText) : '';
        let name = clean(it.getAttribute('title'));
        if (!name) {
          const link = it.querySelector('.catalog_name .clicktitle');
          name = link ? clean(link.innerText) : '';
        }
        if (num && name.startsWith(num)) name = clean(name.slice(num.length));
        const idm = (it.id || '').match(/^cur(\d+)$/);
        sections.push({
          number: num,
          name: name,
          ariaLabel: null,
          pending: jc ? (parseInt(jc.value, 10) || 0) : 0,
          // hasCount=false 表示页面上没有 knowledgeJobCount 这个元素：
          // 这时 pending=0 只代表"没读到"，不代表已完成。
          hasCount: !!jc,
          chapterId: idm ? idm[1] : null,
          lockNote: tip ? clean(tip.innerText) : null,
          href: null,
        });
      });
      out.push({title: title, sections: sections, layout: 'new'});
    });
    return out;
  }

  // ---------- 旧版布局：.timeline ----------
  const root = document.querySelector('.timeline');
  if (!root) return null;
  const units = [];
  root.querySelectorAll(':scope > .units').forEach(u => {
    const h2 = u.querySelector('h2.levelfirst');
    const h2a = h2 ? h2.querySelector('a') : null;
    let title = '';
    if (h2a) {
      const cn = h2a.querySelector('.chapterNumber');
      const cnText = cn ? clean(cn.innerText) : '';
      title = clean(h2a.innerText);
      if (cnText && title.startsWith(cnText)) title = title.slice(cnText.length).trim();
    }
    const sections = [];
    u.querySelectorAll('a[href*="studentstudy"]').forEach(a => {
      const cn = a.querySelector('.chapterNumber');
      const an = a.querySelector('.articlename');
      const jc = a.querySelector('input.knowledgeJobCount');
      const blank = a.querySelector('em.blank');
      let name = an ? (an.getAttribute('title') || an.innerText) : '';
      const aria = a.getAttribute('aria-label') || '';
      if (!name) {
        const numText = cn ? cn.innerText.trim() : '';
        name = numText ? aria.replace(numText, '').trim() : aria;
      }
      let chapterId = null;
      const m = (a.getAttribute('href') || '').match(/chapterId=(\d+)/);
      if (m) chapterId = m[1];
      sections.push({
        number: cn ? clean(cn.innerText) : '',
        name: clean(name),
        ariaLabel: clean(aria),
        pending: jc ? (parseInt(jc.value, 10) || 0) : 0,
        hasCount: !!jc,
        chapterId: chapterId,
        lockNote: blank ? (blank.getAttribute('title') || '') : null,
        href: a.getAttribute('href') || null,
      });
    });
    units.push({title: title, sections: sections, layout: 'old'});
  });
  return units;
})()
`;

const COURSE_SUMMARY_JS = String.raw`
(() => {
  const h = document.querySelector('.chapter_head .xs_head_name');
  if (h) {
    const m = h.innerText.match(/(\d+)\s*\/\s*(\d+)/);
    if (m) return { done: parseInt(m[1], 10), total: parseInt(m[2], 10),
                    text: h.innerText.replace(/\s+/g, ' ').trim() };
  }
  const t = document.body ? document.body.innerText : '';
  const m2 = t.match(/已完成任务点[:：]?\s*(\d+)\s*\/\s*(\d+)/);
  if (m2) return { done: parseInt(m2[1], 10), total: parseInt(m2[2], 10), text: m2[0] };
  return null;
})()
`;

const COURSE_NAV_JS = String.raw`
(() => {
  const el = document.querySelector('[name="课程"][dataurl]');
  if (el) return el.getAttribute('dataurl');
  const alt = Array.from(document.querySelectorAll('a, div, li'))
    .find(e => (e.innerText || '').trim() === '课程' && e.getAttribute('dataurl'));
  return alt ? alt.getAttribute('dataurl') : null;
})()
`;

const CHAPTER_READY_JS = String.raw`
(() => {
  if (document.querySelector('.chapter_unit')) return 'new';
  if (document.querySelector('.timeline')) return 'old';
  return null;
})()
`;

const NO_CHAPTER_JS = String.raw`
(() => {
  const t = document.body ? (document.body.innerText || '') : '';
  return /暂无章节内容/.test(t);
})()
`;

const LOGIN_PROBE_JS = String.raw`
(() => {
  const host = location.hostname || '';
  const href = location.href || '';
  const title = document.title || '';
  const txt = document.body ? (document.body.innerText || '').slice(0, 4000) : '';
  const hasPwd = !!document.querySelector('input[type="password"]');
  const loginForm = !!document.querySelector('#phone, input[name="phone"], input[name="uname"], .loginForm, #loginForm, .login-box, .login-wrap');
  const loginTitle = /登录/.test(title);
  const onPassport = /passport/i.test(host) || /passport/i.test(href) || /\/login/i.test(href);
  const loggedInHint = /(个人空间|退出登录|退出|我的课程|课程列表)/.test(txt) && !hasPwd;
  const needLogin = hasPwd || (onPassport && !loggedInHint) || (loginTitle && (loginForm || onPassport));
  return { url: href, title, host, hasPwd, onPassport, loginForm, loginTitle, loggedInHint, needLogin };
})()
`;

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function pad(n, w = 2) {
  return String(n).padStart(w, '0');
}
function nowStr(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
function stampStr(d = new Date()) {
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-` +
    `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

async function ensureAgent(globals) {
  if (globals.agent && globals.agent.browsers) return globals.agent;
  const root = process.env.ZCODE_PLUGIN_ROOT ?? process.env.CLAUDE_PLUGIN_ROOT;
  if (!root) throw new Error('ZCODE_PLUGIN_ROOT 不可用，无法加载浏览器运行时');
  const { pathToFileURL } = await import('node:url');
  const clientUrl = pathToFileURL(path.join(root, 'scripts', 'browser-client.mjs')).href;
  const { setupBrowserRuntime } = await import(clientUrl);
  // 注意：必须用调用方（node_repl 求值上下文）的 globalThis —— 浏览器桥挂在它的 Symbol 属性上，
  // 模块作用域里的 globalThis 未必是同一个对象。
  await setupBrowserRuntime({ globals });
  if (!globals.agent) throw new Error('浏览器运行时初始化失败');
  return globals.agent;
}

async function evalIn(tab, expr) {
  return await tab.playwright.evaluate(expr);
}

/** 轮询一段页面内 JS，返回第一个真值；超时返回 null。 */
async function waitEval(tab, expr, timeoutMs, pollMs = 700) {
  const end = Date.now() + Math.max(0, timeoutMs);
  while (Date.now() < end) {
    try {
      const v = await evalIn(tab, expr);
      if (v) return v;
    } catch (_e) {
      // 页面正在导航时 evaluate 可能抛错，继续等
    }
    await sleep(pollMs);
  }
  return null;
}

async function gotoPage(tab, url) {
  await tab.goto(url);
  try {
    await tab.playwright.waitForLoadState({ state: 'domcontentloaded' });
  } catch (_e) {
    // waitForLoadState 有 3s 上限；超时就靠后面的轮询等真实内容
  }
}

async function safeUrl(tab) {
  try { return (await tab.url()) || ''; } catch (_e) { return ''; }
}

async function probeLogin(tab) {
  try {
    return await evalIn(tab, LOGIN_PROBE_JS);
  } catch (e) {
    return { needLogin: true, url: '', title: '', error: String((e && e.message) || e) };
  }
}

async function pickTab(browser) {
  const tabs = await browser.tabs.list();
  const ranked = tabs
    .filter((t) => /chaoxing\.com/i.test(t.url || ''))
    .sort((a, b) => (/passport/i.test(a.url || '') ? 1 : 0) - (/passport/i.test(b.url || '') ? 1 : 0));
  if (ranked.length) return await browser.tabs.get(ranked[0].id);

  const tab = await browser.tabs.new();
  try { await gotoPage(tab, HOME_URL); } catch (_e) { /* 交由后面的登录探测处理 */ }
  return tab;
}

// ---------------------------------------------------------------------------
// 状态文件（多次 node_repl 调用之间靠它续跑）
// ---------------------------------------------------------------------------

function freshState() {
  return {
    startedAt: nowStr(),
    phase: 'login', // login → chapters → done
    listUrl: null,
    courses: [],
    index: 0,
    finished: false,
    collectedAt: null,
    lastUpdate: nowStr(),
  };
}

function loadState(statePath) {
  if (!fs.existsSync(statePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(statePath, 'utf8'));
  } catch (_e) {
    return null;
  }
}

function saveState(statePath, st) {
  st.lastUpdate = nowStr();
  fs.writeFileSync(statePath, JSON.stringify(st, null, 2), 'utf8');
}

function summarizeState(st, extra = {}) {
  const cs = st.courses || [];
  const totalPoints = cs.reduce((a, c) => a + (Number(c.total) || 0), 0);
  const donePoints = cs.reduce((a, c) => a + (Number(c.done) || 0), 0);
  const pending = cs.reduce((a, c) => a + (Number(c.pendingTotal) || 0), 0);
  let pendingSections = 0;
  let missingCountSections = 0;
  for (const c of cs) {
    for (const u of (c.chapters || [])) {
      for (const s of (u.sections || [])) {
        if ((s.pending || 0) > 0) pendingSections++;
        if (s.hasCount === false) missingCountSections++;
      }
    }
  }
  return {
    courses: cs.length,
    donePoints,
    totalPoints,
    pending,
    pendingSections,
    missingCountSections,
    collectedAt: st.collectedAt || null,
    ...extra,
  };
}

function freshStateSummary(st) {
  const summary = summarizeState(st);
  return {
    done: true,
    alreadyFinished: true,
    phase: 'done',
    ...summary,
    files: st.files || null,
  };
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------

export async function runCollect(opts = {}) {
  const outDir = opts.outDir || path.join(process.cwd(), '_out');
  const budgetMs = Number.isFinite(opts.budgetMs) ? opts.budgetMs : 85000;
  const reset = !!opts.reset;
  const globals = opts.globals || globalThis;
  fs.mkdirSync(outDir, { recursive: true });

  const statePath = path.join(outDir, 'iab_state.json');

  let st = reset ? null : loadState(statePath);
  if (st && st.finished) return freshStateSummary(st);
  if (!st) {
    st = freshState();
    saveState(statePath, st);
  }

  const agent = await ensureAgent(globals);
  const browser = await agent.browsers.get('iab');
  const deadline = Date.now() + budgetMs;

  const tab = await pickTab(browser);

  // ---- 1) 登录检查 ----
  let login = await probeLogin(tab);
  if (login.needLogin) {
    st.phase = 'login';
    saveState(statePath, st);
    return {
      done: false,
      needLogin: true,
      phase: 'login',
      url: login.url,
      title: login.title,
      message: '请在内置浏览器中登录超星（学习通扫码或账号登录）；登录完成后再调用 runCollect 继续。',
    };
  }

  // 登录后如果不在超星页面（例如停在别的站），先回个人空间
  if (!/chaoxing\.com/i.test(login.url)) {
    await gotoPage(tab, HOME_URL);
    await sleep(800);
    login = await probeLogin(tab);
    if (login.needLogin) {
      st.phase = 'login';
      saveState(statePath, st);
      return { done: false, needLogin: true, phase: 'login', url: login.url, title: login.title };
    }
  }

  // ---- 2) 课程列表 ----
  if (!st.courses.length) {
    if (!/i\.chaoxing\.com\/base/i.test(login.url)) {
      await gotoPage(tab, HOME_URL);
      await sleep(800);
      login = await probeLogin(tab);
      if (login.needLogin) {
        st.phase = 'login';
        saveState(statePath, st);
        return { done: false, needLogin: true, phase: 'login', url: login.url, title: login.title };
      }
    }

    const remain0 = Math.max(2000, deadline - Date.now());
    const nav = await waitEval(tab, COURSE_NAV_JS, Math.min(15000, remain0));
    if (nav) {
      const listUrl = nav.startsWith('//') ? 'https:' + nav : nav;
      await gotoPage(tab, listUrl);
    }

    const remain1 = Math.max(2000, deadline - Date.now());
    const gotCards = await waitEval(
      tab,
      "document.querySelectorAll('#courseList .course').length",
      Math.min(25000, remain1),
    );
    if (!gotCards) {
      const loginNow = await probeLogin(tab);
      if (loginNow.needLogin) {
        st.phase = 'login';
        saveState(statePath, st);
        return { done: false, needLogin: true, phase: 'login', url: loginNow.url, title: loginNow.title };
      }
      saveState(statePath, st);
      return {
        done: false,
        phase: 'courses',
        error: '没找到课程卡片（#courseList .course）。页面可能改版或加载太慢。',
        url: await safeUrl(tab),
      };
    }

    const list = (await evalIn(tab, COURSE_LIST_JS)) || [];
    for (const c of list) {
      const pm = String(c.progressText || '').match(/(\d+)\s*\/\s*(\d+)/);
      c.done = pm ? parseInt(pm[1], 10) : null;
      c.total = pm ? parseInt(pm[2], 10) : null;
      const pc = String(c.percentText || '').match(/(\d+)\s*%/);
      c.percent = pc ? parseInt(pc[1], 10) : null;
    }

    st.listUrl = await safeUrl(tab);
    st.courses = list;
    st.index = 0;
    st.phase = 'chapters';
    saveState(statePath, st);
  }

  // ---- 3) 逐门课的章节页 ----
  const totalCourses = st.courses.length;
  while (st.index < totalCourses && Date.now() < deadline) {
    const course = st.courses[st.index];
    if (course._done) { st.index++; continue; }

    const url = chapterUrl(course);
    try {
      await gotoPage(tab, url);
      const remain = Math.max(3000, deadline - Date.now());
      const kind = await waitEval(tab, CHAPTER_READY_JS, Math.min(20000, remain));
      if (!kind) {
        const loginNow = await probeLogin(tab);
        if (loginNow.needLogin) {
          st.phase = 'login';
          saveState(statePath, st);
          return {
            done: false,
            needLogin: true,
            phase: 'login',
            url: loginNow.url,
            title: loginNow.title,
            progress: `${st.index}/${totalCourses}`,
          };
        }
        const isEmpty = await evalIn(tab, NO_CHAPTER_JS).catch(() => false);
        if (isEmpty) {
          // 空壳课程（页面写着「暂无章节内容」，页头 0/0）：不是失败，如实记为 0 个任务点
          course.chapters = [];
          course.pendingTotal = 0;
          course.sectionCount = 0;
          course.empty = true;
        } else {
          course.error = '未等到章节树（页面加载超时或布局不识别）';
        }
      } else {
        const units = (await evalIn(tab, CHAPTER_TREE_JS)) || [];
        const summary = await evalIn(tab, COURSE_SUMMARY_JS);
        course.chapters = units;
        let pending = 0;
        let missing = 0;
        let sections = 0;
        for (const u of units) {
          for (const s of (u.sections || [])) {
            pending += Number(s.pending) || 0;
            sections++;
            if (s.hasCount === false) missing++;
          }
        }
        course.pendingTotal = pending;
        course.sectionCount = sections;
        course.missingCount = missing;
        course.layout = units.length ? units[0].layout : null;
        if (summary) {
          course.pageDone = summary.done;
          course.pageTotal = summary.total;
          course.pageSummaryText = summary.text;
        }
      }
    } catch (e) {
      course.error = String((e && e.message) || e);
    }

    course._done = true;
    st.index++;
    saveState(statePath, st);
  }

  // ---- 4) 全部完成：生成报告 ----
  if (st.index >= totalCourses) {
    st.finished = true;
    st.phase = 'done';
    st.collectedAt = nowStr();

    const stamp = stampStr();
    const data = buildPublicData(st);
    const jsonFile = path.join(outDir, `courses_${stamp}.json`);
    fs.writeFileSync(jsonFile, JSON.stringify(data, null, 2), 'utf8');
    const md = renderMarkdown(data);
    const mdFile = path.join(outDir, `待办清单_${stamp}.md`);
    fs.writeFileSync(mdFile, md, 'utf8');
    fs.writeFileSync(path.join(outDir, '待办清单_latest.md'), md, 'utf8');

    st.files = { json: jsonFile, md: mdFile };
    saveState(statePath, st);

    return {
      done: true,
      phase: 'done',
      ...summarizeState(st),
      files: st.files,
    };
  }

  // ---- 还没跑完：返回进度 ----
  const cur = st.courses[st.index];
  return {
    done: false,
    phase: 'chapters',
    index: st.index,
    total: totalCourses,
    progress: `${st.index}/${totalCourses}`,
    currentCourse: cur ? cur.name : null,
    ...summarizeState(st),
  };
}

function buildPublicData(st) {
  return {
    collectedAt: st.collectedAt,
    via: 'ZCode 内置浏览器 (iab)',
    source: st.listUrl || '',
    courses: (st.courses || []).map((c) => {
      const { _done, ...pub } = c;
      return pub;
    }),
  };
}

// ---------------------------------------------------------------------------
// Markdown 报告
// ---------------------------------------------------------------------------

function bar(done, total, width = 20) {
  if (!total) return '';
  const filled = Math.round((width * (done || 0)) / total);
  return '█'.repeat(filled) + '░'.repeat(Math.max(0, width - filled));
}

export function renderMarkdown(data) {
  const courses = data.courses || [];
  const L = [];
  L.push('# 超星课程未完成清单');
  L.push('');
  L.push(`> 采集时间：${data.collectedAt || ''}`);
  L.push('> 采集方式：ZCode 内置浏览器（用户登录态）');
  L.push(`> 数据来源：\`${data.source || ''}\``);
  L.push('');
  L.push('> 只读统计：只读页面上的任务点数，不改动任何课程状态。');
  L.push('');

  // ---- 总览 ----
  const totalPending = courses.reduce((a, c) => a + (Number(c.pendingTotal) || 0), 0);
  const totalPoints = courses.reduce((a, c) => a + (Number(c.total) || 0), 0);
  const totalDone = courses.reduce((a, c) => a + (Number(c.done) || 0), 0);

  L.push('## 总览');
  L.push('');
  L.push('| # | 课程 | 任务点进度 | 进度条 | 完成率 | 未完成任务点 |');
  L.push('|---|------|-----------|--------|--------|-------------|');
  courses.forEach((c, i) => {
    const done = c.done;
    const total = c.total;
    const progress = total ? `${done}/${total}` : '—';
    const pct = c.percent != null ? `${c.percent}%` : '—';
    L.push(
      `| ${i + 1} | ${c.name || '?'} | ${progress} | \`${bar(done, total)}\` | ${pct} | **${c.pendingTotal || 0}** |`,
    );
  });
  L.push('');
  let pendingSections = 0;
  for (const c of courses) {
    for (const u of (c.chapters || [])) {
      for (const s of (u.sections || [])) {
        if (s.hasCount !== false && (Number(s.pending) || 0) > 0) pendingSections++;
      }
    }
  }
  L.push(
    `**合计**：${courses.length} 门课，任务点 ${totalDone}/${totalPoints}，未完成 **${totalPending}** 个（涉及 ${pendingSections} 个小节）。`,
  );
  const seen = new Map();
  for (const c of courses) seen.set(c.name, (seen.get(c.name) || 0) + 1);
  if ([...seen.values()].some((n) => n > 1)) {
    L.push('');
    L.push('> 注：同一门课在课程列表里出现了多次（班级/学期不同，clazzId 不同），按列表原样列出。');
  }
  L.push('');

  const ranked = courses.slice().sort((a, b) => (b.pendingTotal || 0) - (a.pendingTotal || 0));
  if (ranked.length && (ranked[0].pendingTotal || 0) > 0) {
    L.push('### 优先处理顺序');
    L.push('');
    let n = 0;
    for (const c of ranked) {
      const p = c.pendingTotal || 0;
      if (p <= 0) continue;
      n++;
      L.push(`${n}. **${c.name}** —— 还剩 ${p} 个任务点`);
    }
    L.push('');
  }

  // ---- 明细 ----
  L.push('## 明细');
  L.push('');
  courses.forEach((c, idx) => {
    L.push(`### ${idx + 1}. ${c.name || '?'}`);
    L.push('');
    if (c.total) {
      L.push(`任务点进度 **${c.done}/${c.total}**（${c.percent != null ? c.percent + '%' : '?'}），未完成 **${c.pendingTotal || 0}**`);
    } else {
      L.push(`未完成任务点 **${c.pendingTotal || 0}**`);
    }
    if (c.courseId) {
      L.push('');
      L.push(`\`courseId=${c.courseId}\` \`clazzId=${c.clazzId}\` \`personId=${c.personId}\``);
    }
    if (c.pageDone != null) {
      L.push('');
      L.push(`章节页页头自报：${c.pageSummaryText || `${c.pageDone}/${c.pageTotal}`}`);
    }
    if (c.error) {
      L.push('');
      L.push(`> ⚠️ 采集失败：${c.error}`);
    }
    L.push('');

    const chapters = c.chapters || [];
    if (!chapters.length) {
      if (c.empty) {
        L.push('_本课程暂无章节内容（页面显示 0/0）。_');
      } else {
        L.push('_未取到章节数据_');
      }
      L.push('');
      return;
    }

    const rows = [];
    let noCount = 0;
    for (const unit of chapters) {
      for (const s of (unit.sections || [])) {
        if (s.hasCount === false) {
          // 页面上没有未完成数元素：通常代表该节已完成或未配任务点，不当作待办
          noCount++;
          continue;
        }
        const pending = Number(s.pending) || 0;
        if (pending <= 0) continue;
        const label = [s.number, s.name].filter(Boolean).join(' ') || s.ariaLabel || '?';
        let op = '';
        if (s.chapterId && c.clazzId && c.courseId) {
          op = `[打开](${cardUrl(c, s.chapterId)})`;
        }
        rows.push([unit.title || '', label, pending, s.lockNote || '', op]);
      }
    }

    if (!rows.length) {
      L.push('✅ 本课程所有小节均无未完成任务点。');
      if (noCount) {
        L.push('');
        L.push(`> 注：另有 ${noCount} 个小节页面未显示未完成数（已完成或未配置任务点）。`);
      }
      L.push('');
      return;
    }

    L.push('| 章节 | 小节 | 未完成任务点 | 备注 | 操作 |');
    L.push('|------|------|-------------|------|------|');
    for (const [u, label, pending, note, op] of rows) {
      L.push(`| ${u} | ${label} | ${pending} | ${note} | ${op} |`);
    }
    L.push('');
    const chapterCount = new Set(rows.map((r) => r[0])).size;
    L.push(`共 ${chapterCount} 个章节、${rows.length} 个小节有待完成任务点。`);
    if (noCount) {
      L.push('');
      L.push(`> 注：另有 ${noCount} 个小节页面未显示未完成数（已完成或未配置任务点）。`);
    }
    L.push('');
  });

  L.push('---');
  L.push('');
  L.push(`_由 \`collect.mjs\`（内置浏览器）于 ${nowStr()} 生成_`);
  L.push('');
  return L.join('\n');
}
