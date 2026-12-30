// autopilot_driver.js — 在 ZCode 内置浏览器的 blob 页里自动播放待完成视频
// 依赖前面定义的全局 PLAN：{ generatedAt, items: [{key,url,jobid,name,duration,doublespeed,label}] }
// 状态存在 localStorage['cx_autopilot_v1']，页面刷新/重开后能续跑。
(function () {
  'use strict';

  const LS_KEY = 'cx_autopilot_v1';
  const logEl = document.getElementById('log');
  const cf = document.getElementById('cardframe');

  if (typeof PLAN === 'undefined' || !PLAN.items || !PLAN.items.length) {
    if (logEl) logEl.textContent = 'NO PLAN';
    return;
  }
  const items = PLAN.items;

  let st = null;
  try { st = JSON.parse(localStorage.getItem(LS_KEY) || 'null'); } catch (e) { st = null; }
  if (!st || !st.results || st.planAt !== (PLAN.generatedAt || '')) {
    st = { startedAt: new Date().toISOString(), planAt: PLAN.generatedAt || '', index: 0, results: {}, log: [], done: false };
  }

  function save() {
    st.updatedAt = new Date().toISOString();
    try { localStorage.setItem(LS_KEY, JSON.stringify(st)); } catch (e) {}
  }
  function paint() {
    if (logEl) logEl.textContent = st.log.join('\n');
  }
  function log(msg) {
    const line = new Date().toLocaleTimeString() + ' ' + msg;
    st.log = (st.log || []).concat([line]).slice(-100);
    paint();
    save();
  }

  const sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

  async function waitFor(fn, timeoutMs, pollMs) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      try { if (fn()) return true; } catch (e) {}
      await sleep(pollMs || 500);
    }
    return false;
  }

  // ---------------- card iframe ----------------
  let curUrl = null;

  async function ensureCard(it) {
    if (curUrl === it.url) return true;
    const q = new URL(it.url).searchParams;
    const kid = q.get('knowledgeid'), num = q.get('num');
    curUrl = null;
    cf.src = it.url;
    const ok = await waitFor(function () {
      const win = cf.contentWindow, doc = cf.contentDocument;
      if (!win || !doc) return false;
      if (win.location.href === 'about:blank') return false;
      const sp = new URL(win.location.href).searchParams;
      if (sp.get('knowledgeid') !== kid || sp.get('num') !== num) return false;
      if (typeof win.mArg === 'undefined' || !win.mArg) return false;
      return doc.querySelectorAll('iframe').length > 0;
    }, 45000, 500);
    if (!ok) return false;
    curUrl = it.url;
    await sleep(800);
    return true;
  }

  // ---------------- XHR hook: 读心跳响应里的 isPassed ----------------
  function hookWin(w) {
    if (!w || w.__apHooked) return;
    w.__apHooked = true;
    w.__apPassed = false;
    try {
      const proto = w.XMLHttpRequest.prototype;
      const open = proto.open, send = proto.send;
      proto.open = function (m, u) { this.__apUrl = String(u || ''); return open.apply(this, arguments); };
      proto.send = function () {
        try {
          this.addEventListener('loadend', function () {
            try {
              if (this.__apUrl && this.__apUrl.indexOf('/multimedia/log') >= 0) {
                const j = JSON.parse(this.responseText);
                if (j && j.isPassed === true) w.__apPassed = true;
                w.__apLastResp = j;
                w.__apLastRespAt = Date.now();
              }
            } catch (e) {}
          });
        } catch (e) {}
        return send.apply(this, arguments);
      };
    } catch (e) {}
  }

  // ---------------- 播放一个视频 ----------------
  async function playItem(it) {
    const cardOk = await ensureCard(it);
    if (!cardOk) return { status: 'card_timeout' };

    let frame = null;
    try {
      frame = Array.prototype.find.call(cf.contentDocument.querySelectorAll('iframe'), function (f) {
        return (f.getAttribute('jobid') || '') === it.jobid;
      });
    } catch (e) {}
    if (!frame) return { status: 'frame_not_found' };

    const w = frame.contentWindow;
    if (!w) return { status: 'no_window' };
    hookWin(w);

    let v = null;
    const got = await waitFor(function () {
      try { v = frame.contentDocument ? frame.contentDocument.querySelector('video') : null; } catch (e) { v = null; }
      return !!v;
    }, 15000, 400);
    if (!got || !v) return { status: 'no_video' };

    const ds = it.doublespeed;
    const allowed = (ds === null || ds === undefined) ||
      ['1', 'true', 'yes', 'y', 'on'].indexOf(String(ds).trim().toLowerCase()) >= 0;
    const rate = allowed ? 2 : 1;

    try { v.playbackRate = rate; } catch (e) {}
    try { const p = v.play(); if (p && p.catch) p.catch(function () {}); } catch (e) {}

    let lastCt = -1, lastMove = Date.now(), rateFix = 0, playCalls = 0;
    const t0 = Date.now();
    let dur = Number(it.duration) || 0;
    let status = 'unknown';
    let ct = 0;
    let pausedAt = null;

    while (true) {
      await sleep(1000);
      try {
        ct = v.currentTime || 0;
        const paused = !!v.paused;
        const ended = !!v.ended;
        if (v.duration && isFinite(v.duration) && v.duration > 0) dur = v.duration;

        if (w.__apPassed) { status = 'passed'; break; }
        if (ended) {
          await sleep(1500); // 等最后一次心跳响应
          status = w.__apPassed ? 'passed' : 'ended';
          break;
        }
        if (paused) {
          playCalls++;
          if (!pausedAt) pausedAt = Date.now();
          if (playCalls < 200) { try { const p = v.play(); if (p && p.catch) p.catch(function () {}); } catch (e) {} }
        } else pausedAt = null;

        if (allowed && Math.abs((v.playbackRate || 1) - rate) > 0.01 && rateFix < 60) {
          rateFix++;
          try { v.playbackRate = rate; } catch (e) {}
        }
        if (ct > lastCt + 0.2) { lastCt = ct; lastMove = Date.now(); }
        else if (Date.now() - lastMove > 90000) { status = 'stuck'; break; }

        const limit = ((dur || 3600) * 1000 / Math.max(1, (v.playbackRate || 1))) + 240000;
        if (Date.now() - t0 > limit) { status = 'timeout'; break; }
      } catch (e) {
        status = 'err:' + String(e).slice(0, 60);
        break;
      }
    }

    try { if (!v.ended) v.pause(); } catch (e) {}
    let fr = null;
    try { fr = Math.round((v.playbackRate || 0) * 100) / 100; } catch (e) {}
    return { status: status, ct: Math.round(ct), dur: Math.round(dur), rate: fr };
  }

  // ---------------- 主循环 ----------------
  async function main() {
    log('AUTOPILOT start: items=' + items.length + ' index=' + st.index + ' done=' + st.done);
    while (st.index < items.length) {
      const it = items[st.index];
      if (st.results[it.key]) { st.index++; save(); continue; }
      log('START ' + (st.index + 1) + '/' + items.length + ' ' + it.label);
      let r;
      try { r = await playItem(it); } catch (e) { r = { status: 'exc:' + String(e) }; }
      r.at = new Date().toISOString();
      st.results[it.key] = r;
      log('END ' + it.label + ' => ' + r.status + ' ' + (r.ct || 0) + '/' + (r.dur || 0) + ' rate=' + r.rate);
      st.index++;
      save();
    }
    st.done = true;
    save();
    log('ALL DONE');
  }

  main().catch(function (e) { log('FATAL ' + String(e)); });
})();
