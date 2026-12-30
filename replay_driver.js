// replay_driver.js — 在 ZCode 内置浏览器的 blob 页里按 1x 重播视频，补齐「累计观看时长」
// 依赖前面定义的全局 PLAN：{ generatedAt, items: [{key,clazzId,courseId,cpi,url,jobid,name,duration,label}] }
// 状态存在 localStorage['cx_replay_v1']，页面刷新/重开后能续跑。
(function () {
  'use strict';

  const LS_KEY = 'cx_replay_v1';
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
  if (typeof st.index !== 'number') st.index = 0;

  function save() {
    st.updatedAt = new Date().toISOString();
    try { localStorage.setItem(LS_KEY, JSON.stringify(st)); } catch (e) {}
  }
  function paint() {
    if (logEl) logEl.textContent = st.log.join('\n');
  }
  function log(msg) {
    const line = new Date().toLocaleTimeString() + ' ' + msg;
    st.log = (st.log || []).concat([line]).slice(-120);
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
      let sp;
      try { sp = new URL(win.location.href).searchParams; } catch (e) { return false; }
      if (sp.get('knowledgeid') !== kid || sp.get('num') !== num) return false;
      if (typeof win.mArg === 'undefined' || !win.mArg) return false;
      return doc.querySelectorAll('iframe').length > 0;
    }, 45000, 500);
    if (!ok) return false;
    curUrl = it.url;
    await sleep(800);
    return true;
  }

  // ---------------- 播放一个视频（1x） ----------------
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

    let v = null;
    const got = await waitFor(function () {
      try { v = frame.contentDocument ? frame.contentDocument.querySelector('video') : null; } catch (e) { v = null; }
      return !!v;
    }, 15000, 400);
    if (!got || !v) return { status: 'no_video' };

    // 先播放拉取元数据，再暂停回到 0 秒，确保不会从平台保存的续播位置开始
    let dur = Number(it.duration) || 0;
    try { v.playbackRate = 1; } catch (e) {}
    try { const p = v.play(); if (p && p.catch) p.catch(function () {}); } catch (e) {}
    await waitFor(function () {
      try { return v.readyState >= 1 && isFinite(v.duration) && v.duration > 0; } catch (e) { return false; }
    }, 10000, 300);
    try { v.pause(); } catch (e) {}
    try { v.currentTime = 0; } catch (e) {}
    await sleep(400);
    try { if (v.currentTime > 1) v.currentTime = 0; } catch (e) {}
    await sleep(200);
    try { if (v.currentTime > 1) v.currentTime = 0; } catch (e) {}
    try { v.playbackRate = 1; } catch (e) {}
    try { const p = v.play(); if (p && p.catch) p.catch(function () {}); } catch (e) {}

    let lastCt = -1, lastMove = Date.now(), rateFix = 0, playCalls = 0;
    const t0 = Date.now();
    let status = 'unknown';
    let ct = 0;
    let minRate = 9, maxRate = 0;

    while (true) {
      await sleep(1000);
      try {
        ct = v.currentTime || 0;
        const paused = !!v.paused;
        const ended = !!v.ended;
        const r = v.playbackRate || 1;
        minRate = Math.min(minRate, r); maxRate = Math.max(maxRate, r);
        if (v.duration && isFinite(v.duration) && v.duration > 0) dur = v.duration;

        if (ended) {
          await sleep(1800); // 等最后一次心跳
          status = 'ended';
          break;
        }
        if (paused) {
          playCalls++;
          if (playCalls < 500) { try { const p = v.play(); if (p && p.catch) p.catch(function () {}); } catch (e) {} }
        }
        if (Math.abs(r - 1) > 0.01 && rateFix < 400) {
          rateFix++;
          try { v.playbackRate = 1; } catch (e) {}
        }
        if (ct > lastCt + 0.2) { lastCt = ct; lastMove = Date.now(); }
        else if (Date.now() - lastMove > 90000) { status = 'stuck'; break; }

        const limit = ((dur || 7200) * 1000 / Math.max(0.5, Math.min(r, 1.2))) + 240000;
        if (Date.now() - t0 > limit) { status = 'timeout'; break; }
      } catch (e) {
        status = 'err:' + String(e).slice(0, 60);
        break;
      }
    }

    const wallSec = Math.round((Date.now() - t0) / 1000);
    try { if (!v.ended) v.pause(); } catch (e) {}
    let fr = null;
    try { fr = Math.round((v.playbackRate || 0) * 100) / 100; } catch (e) {}
    return { status: status, ct: Math.round(ct), dur: Math.round(dur), wallSec: wallSec, rate: fr, minRate: Math.round(minRate * 100) / 100, maxRate: Math.round(maxRate * 100) / 100 };
  }

  // ---------------- 主循环 ----------------
  async function main() {
    log('REPLAY start: items=' + items.length + ' index=' + st.index + ' done=' + st.done);
    while (st.index < items.length) {
      const it = items[st.index];
      if (st.results[it.key]) { st.index++; save(); continue; }
      log('START ' + (st.index + 1) + '/' + items.length + ' ' + it.label);
      let r;
      try { r = await playItem(it); } catch (e) { r = { status: 'exc:' + String(e) }; }
      r.at = new Date().toISOString();
      r.clazzId = it.clazzId;
      st.results[it.key] = r;
      log('END ' + it.label + ' => ' + r.status + ' ct=' + (r.ct || 0) + '/' + (r.dur || 0) + ' wall=' + (r.wallSec || 0) + 's rate=' + r.rate);
      st.index++;
      save();
      await sleep(1200);
    }
    st.done = true;
    save();
    log('ALL DONE');
  }

  main().catch(function (e) { log('FATAL ' + String(e)); });
})();
