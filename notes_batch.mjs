// notes_batch.mjs — 在一个 blob 页里并发打开一批不同微读书笔记 iframe，自动滚动，用于累计阅读时长
import fs from 'node:fs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function runBatch(tab, items, { title = 'read-notes-batch', waitMs = 80000, appcdUrl = 'https://appcd.chaoxing.com/read/index?courseid=836533200&clazzid=977918952&cpi=819791009&ut=s&userId=829361457' } = {}) {
  await tab.goto(appcdUrl);
  await sleep(1200);
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body style="margin:0;background:#fff">
${items.map((u) => `<iframe data-key="${u.key}" src="${u.url}" style="width:200px;height:140px;border:1px solid #09f"></iframe>`).join('')}
<script>
try { document.domain = 'chaoxing.com'; } catch(e) {}
setInterval(function(){ document.querySelectorAll('iframe[data-key]').forEach(function(f){ try { const w=f.contentWindow, d=w.document; const h=d.documentElement.scrollHeight - w.innerHeight; if (h<=0) return; if (w.scrollY >= h-30) w.scrollTo(0,0); else w.scrollBy(0, 160); } catch(e){} }); }, 1800);
<\/script></body></html>`;
  await tab.playwright.evaluate(`(() => { location.href = URL.createObjectURL(new Blob([${JSON.stringify(html)}], {type:'text/html'})); return 'go'; })()`);
  await sleep(6000);
  await sleep(Math.max(0, waitMs - 6000));
  const res = await tab.playwright.evaluate(`(() => { const arr=[]; document.querySelectorAll('iframe[data-key]').forEach(f=>{ let rp=0; try { rp=f.contentWindow.performance.getEntriesByType('resource').map(x=>x.name).filter(u=>u.includes('readPoint')).length; } catch(e){} arr.push({k:f.getAttribute('data-key'), rp}); }); const nums=arr.map(x=>x.rp); return {title:document.title, vis:document.visibilityState, n:arr.length, minRp:Math.min(...nums), maxRp:Math.max(...nums), totalRp:nums.reduce((a,b)=>a+b,0), rps:arr}; })()`);
  return res;
}

export function buildFinalItems() {
  const alloc = JSON.parse(fs.readFileSync('./_out/notes_final_alloc.json', 'utf8'));
  const froms = {
    ds: '836533200_977918952_829361457_05b0b25ca852f6a05cbfd43779ea3891',
    zy: '883227242_591017525_829361457_27ae615fe2e90e89c8403b4496300612',
    xs: '283193511_824989892_829361457_df62f24d5ba1b7fe4557a9c125046218',
    c1: '300575395_186845960_829361457_437d8ec3a56efb3c5b6ecffeed236124',
    c2: '300575395_666906414_829361457_6f07e794a687aae42566c430571c059b',
  };
  const items = [];
  for (const tag of ['ds', 'zy', 'xs', 'c1', 'c2']) {
    for (const n of alloc[tag]) {
      items.push({ tag, key: tag + '-' + n.resourceId.slice(0, 8), url: `https://noteyd.chaoxing.com/pc/${n.resourceId}?_from_=${froms[tag]}` });
    }
  }
  return items;
}

export function buildAllItems() {
  const alloc = JSON.parse(fs.readFileSync('./_out/notes_big_alloc.json', 'utf8'));
  const froms = {
    ds: '836533200_977918952_829361457_05b0b25ca852f6a05cbfd43779ea3891',
    zy: '883227242_591017525_829361457_27ae615fe2e90e89c8403b4496300612',
    xs: '283193511_824989892_829361457_df62f24d5ba1b7fe4557a9c125046218',
    c1: '300575395_186845960_829361457_437d8ec3a56efb3c5b6ecffeed236124',
    c2: '300575395_666906414_829361457_6f07e794a687aae42566c430571c059b',
  };
  const items = [];
  for (const tag of ['ds', 'zy', 'xs', 'c1', 'c2']) {
    for (const n of alloc[tag]) {
      items.push({ tag, key: tag + '-' + n.resourceId.slice(0, 8), url: `https://noteyd.chaoxing.com/pc/${n.resourceId}?_from_=${froms[tag]}` });
    }
  }
  return items;
}
