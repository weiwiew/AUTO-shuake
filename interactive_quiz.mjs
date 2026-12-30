// interactive_quiz.mjs — 自动完成视频互动测验（播放到题目时间点 → 选择答案 → 提交 → 继续学习）
// 用法（node_repl）：
//   const { solveInteractive } = await import(pathToFileURL('./interactive_quiz.mjs').href);
//   const r = await solveInteractive(tab, { maxMs: 80000, maxVideos: 10 });

import fs from 'node:fs';

const OUT = './_out';
const ANSWERS_PATH = OUT + '/interactive_answers.json';
const LOG_PATH = OUT + '/interactive_quiz_log.json';
const COURSE = { '591017525': { courseId: '883227242', cpi: '819791009' }, '977918952': { courseId: '836533200', cpi: '819791009' } };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const norm = (s) => String(s || '').replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, '');

function loadLog() {
  try { return JSON.parse(fs.readFileSync(LOG_PATH, 'utf8')); } catch (_e) { return {}; }
}
function saveLog(log) {
  fs.writeFileSync(LOG_PATH, JSON.stringify(log, null, 1));
}

export function buildVideos() {
  const answers = JSON.parse(fs.readFileSync(ANSWERS_PATH, 'utf8'));
  const map = new Map();
  for (const a of answers) {
    const key = String(a.vi);
    if (!map.has(key)) {
      map.set(key, {
        vi: a.vi, clazzId: a.clazzId, kid: a.kid, mid: a.mid, name: a.name, questions: [],
      });
    }
    map.get(key).questions.push({ qi: a.qi, resourceId: a.resourceId, type: a.type, startTime: a.startTime, letters: a.letters, q: a.q });
  }
  const vids = Array.from(map.values());
  vids.forEach((v) => v.questions.sort((x, y) => Number(x.startTime) - Number(y.startTime)));
  return vids;
}

async function ev(tab, js) {
  return tab.playwright.evaluate(js);
}

async function waitVideoReady(tab, timeoutMs) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    let ok = false;
    try {
      ok = await ev(tab, `(() => {
        const f = document.querySelector('iframe[jobid]');
        if (!f || !f.contentDocument) return false;
        const v = f.contentDocument.querySelector('video');
        return !!v;
      })()`);
    } catch (_e) {}
    if (ok) return true;
    await sleep(400);
  }
  return false;
}

async function triggerQuestion(tab, startTime, q) {
  const qprefix = norm(q).slice(0, 14);
  for (let attempt = 0; attempt < 2; attempt++) {
    await ev(tab, `(() => {
      window.scrollTo(0, 0);
      const f = document.querySelector('iframe[jobid]');
      const d = f.contentDocument;
      const v = d.querySelector('video');
      try { v.pause(); } catch (e) {}
      v.currentTime = Math.max(0, ${Number(startTime)} - 2.0);
      const p = v.play(); if (p && p.catch) p.catch(function(){});
      return true;
    })()`);
    for (let i = 0; i < 50; i++) {
      await sleep(300);
      let st = null;
      try {
        st = await ev(tab, `(() => {
          const f = document.querySelector('iframe[jobid]');
          const d = f.contentDocument;
          const box = d.querySelector('.ans-videoquiz');
          if (!box) return null;
          const r = box.getBoundingClientRect();
          if (r.width < 100 || r.height < 20) return null;
          const txt = (box.innerText || '').replace(/\\s+/g, ' ');
          const opts = Array.from(box.querySelectorAll('.ans-videoquiz-opt')).map(li => li.innerText.trim());
          return { shown: true, txt: txt.slice(0, 600), opts: opts };
        })()`);
      } catch (_e) {}
      if (st && st.shown) {
        const ntxt = norm(st.txt);
        if (!qprefix || ntxt.includes(qprefix)) return st;
      }
    }
  }
  return null;
}

async function answerCurrent(tab, letters) {
  // 读取当前弹窗选项
  let opts = await ev(tab, `(() => {
    const f = document.querySelector('iframe[jobid]');
    const d = f.contentDocument;
    const q = d.querySelector('.ans-videoquiz');
    if (!q) return null;
    return Array.from(q.querySelectorAll('.ans-videoquiz-opt')).map(li => li.innerText.trim());
  })()`);
  if (!opts) return { ok: false, reason: 'no opts' };

  for (const L of letters) {
    const esc = L.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp('^' + esc + '[、.．\\s]');
    const idx = opts.findIndex((t) => re.test(String(t).trim()));
    if (idx < 0) return { ok: false, reason: 'letter not found ' + L + ' opts=' + JSON.stringify(opts) };
    const c = await ev(tab, `(() => {
      const f = document.querySelector('iframe[jobid]');
      const fr = f.getBoundingClientRect();
      const d = f.contentDocument;
      const lis = Array.from(d.querySelectorAll('.ans-videoquiz .ans-videoquiz-opt'));
      const li = lis[${idx}];
      if (!li) return null;
      const r = li.getBoundingClientRect();
      return { x: Math.round(fr.left + r.left + r.width / 2), y: Math.round(fr.top + r.top + r.height / 2) };
    })()`);
    if (!c) return { ok: false, reason: 'no coord ' + L };
    await tab.cua.click({ x: c.x, y: c.y });
    await sleep(550);
  }

  // 校验已选
  const sel = await ev(tab, `(() => {
    const f = document.querySelector('iframe[jobid]');
    const d = f.contentDocument;
    return Array.from(d.querySelectorAll('.ans-videoquiz .ans-videoquiz-opt')).map(li => {
      const inp = li.querySelector('input');
      return { t: li.innerText.trim(), checked: !!(inp && inp.checked) };
    });
  })()`);
  const escLetters = letters.map((L) => new RegExp('^' + L.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[、.．\\s]'));
  const chosen = (sel || []).filter((x) => x.checked).map((x) => String(x.t).trim()[0]);
  const want = letters.slice().sort().join('');
  const got = chosen.sort().join('');
  if (want !== got) return { ok: false, reason: 'selection mismatch want=' + want + ' got=' + got + ' sel=' + JSON.stringify(sel) };

  // 提交
  const sub = await ev(tab, `(() => {
    const f = document.querySelector('iframe[jobid]');
    const fr = f.getBoundingClientRect();
    const d = f.contentDocument;
    const b = d.querySelector('#videoquiz-submit');
    if (!b) return null;
    const r = b.getBoundingClientRect();
    if (r.width < 5 || r.height < 5) return null;
    return { x: Math.round(fr.left + r.left + r.width / 2), y: Math.round(fr.top + r.top + r.height / 2) };
  })()`);
  if (!sub) return { ok: false, reason: 'no submit button' };
  await tab.cua.click({ x: sub.x, y: sub.y });

  let fb = null;
  for (let i = 0; i < 24; i++) {
    await sleep(300);
    fb = await ev(tab, `(() => {
      const f = document.querySelector('iframe[jobid]');
      const d = f.contentDocument;
      const q = d.querySelector('.ans-videoquiz');
      if (!q) return null;
      const vis = (el) => !!(el && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().width > 0);
      const has = d.querySelector('#spanHas'), not = d.querySelector('#spanNot'), cont = d.querySelector('#videoquiz-continue');
      return {
        positive: vis(has), negative: vis(not), continueVisible: vis(cont),
        positiveText: (has ? has.innerText : '').slice(0, 80),
        negativeText: (not ? not.innerText : '').slice(0, 80),
        text: (q.innerText || '').replace(/\\s+/g, ' ').slice(0, 600)
      };
    })()`);
    if (fb && (fb.positive || fb.negative || fb.continueVisible)) break;
  }

  // 点击继续学习（关闭弹窗）
  const cc = await ev(tab, `(() => {
    const f = document.querySelector('iframe[jobid]');
    const fr = f.getBoundingClientRect();
    const d = f.contentDocument;
    const b = d.querySelector('#videoquiz-continue');
    if (!b) return null;
    const r = b.getBoundingClientRect();
    if (r.width < 5 || r.height < 5) return null;
    return { x: Math.round(fr.left + r.left + r.width / 2), y: Math.round(fr.top + r.top + r.height / 2) };
  })()`);
  if (cc) { await tab.cua.click({ x: cc.x, y: cc.y }); await sleep(800); }
  try {
    await ev(tab, `(() => {
      const f = document.querySelector('iframe[jobid]');
      const v = f.contentDocument.querySelector('video');
      try { v.pause(); } catch (e) {}
      return true;
    })()`);
  } catch (_e) {}

  return { ok: !!(fb && fb.positive), positive: fb && fb.positive, negative: fb && fb.negative, feedback: fb, letter: letters.join('') };
}

export async function solveInteractive(tab, { maxMs = 80000, maxVideos = 8, onlyVis = null } = {}) {
  const log = loadLog();
  const vids = buildVideos();
  const t0 = Date.now();
  let processed = 0;
  const results = [];

  for (const v of vids) {
    if (onlyVis && !onlyVis.includes(v.vi)) continue;
    const pending = v.questions.filter((q) => !(log[v.vi + ':' + q.qi] && log[v.vi + ':' + q.qi].ok));
    if (!pending.length) continue;
    if (processed >= maxVideos || Date.now() - t0 > maxMs) break;

    const cm = COURSE[v.clazzId];
    const url = `https://mooc1.chaoxing.com/mooc-ans/knowledge/cards?clazzid=${v.clazzId}&courseid=${cm.courseId}&knowledgeid=${v.kid}&num=0&ut=s&cpi=${cm.cpi}&v=2025&mooc2=1`;
    const vr = { vi: v.vi, name: v.name, kid: v.kid, done: [], errors: [] };
    try {
      await tab.goto(url);
      try { await tab.playwright.waitForLoadState({ state: 'domcontentloaded' }); } catch (_e) {}
      try { await tab.setViewportSize({ width: 1280, height: 1000 }); } catch (_e) {}
      try { await tab.screenshot(); } catch (_e) {}
      const ready = await waitVideoReady(tab, 18000);
      if (!ready) { vr.errors.push('video not ready'); results.push(vr); processed++; continue; }

      for (const q of pending) {
        if (Date.now() - t0 > maxMs + 15000) { vr.errors.push('time budget at q ' + q.qi); break; }
        const pop = await triggerQuestion(tab, q.startTime, q.q);
        if (!pop) { vr.errors.push('popup not shown q' + q.qi + ' start=' + q.startTime); continue; }
        const res = await answerCurrent(tab, q.letters);
        log[v.vi + ':' + q.qi] = Object.assign({ at: new Date().toISOString(), vi: v.vi, qi: q.qi, name: v.name, letters: q.letters, src: q.type }, res);
        saveLog(log);
        vr.done.push({ qi: q.qi, letters: q.letters, ok: res.ok, reason: res.reason || null, negative: res.negative || false });
        results.push({ vi: v.vi, qi: q.qi, ok: res.ok, reason: res.reason || null, negative: res.negative || false, name: v.name });
        await sleep(400);
      }
    } catch (e) {
      vr.errors.push(String((e && e.message) || e).slice(0, 200));
    }
    processed++;
    if (vr.errors.length) results.push({ vi: v.vi, name: v.name, errors: vr.errors });
    await sleep(1600 + Math.floor(Math.random() * 900));
  }

  return { processed, elapsed: Math.round((Date.now() - t0) / 1000), results };
}
