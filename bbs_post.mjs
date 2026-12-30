// 讨论区发帖（insertbbs）批量执行：打开小节 cards 页 → 取话题 URL → 在话题页填写回复并提交
// 用法（在 ZCode node_repl 里）：
//   const { postBatch } = await import(pathToFileURL('./bbs_post.mjs').href);
//   const res = await postBatch(tab, items);   // items: [{kid, clazzId, courseId, personId, title, reply}]

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function postBatch(tab, items) {
  const results = [];

  for (const it of items) {
    const r = { kid: it.kid, title: it.title };
    try {
      const cardsUrl =
        'https://mooc1.chaoxing.com/mooc-ans/knowledge/cards' +
        `?clazzid=${it.clazzId}&courseid=${it.courseId}&knowledgeid=${it.kid}` +
        `&num=0&ut=s&cpi=${it.personId}&v=2025&mooc2=1`;
      await tab.goto(cardsUrl);
      try { await tab.playwright.waitForLoadState({ state: 'domcontentloaded' }); } catch (_e) {}

      // 等 insertbbs 模块 → 取话题 URL
      let topicUrl = null;
      for (let i = 0; i < 40 && !topicUrl; i++) {
        await sleep(500);
        try {
          topicUrl = await tab.playwright.evaluate(`(() => {
            const m = document.querySelector('iframe[module="insertbbs"]');
            if (!m || !m.contentDocument) return null;
            const f = m.contentDocument.querySelector('iframe#frame_content');
            if (!f || !f.contentDocument) return null;
            const el = f.contentDocument.getElementById('topicMainDiv');
            return el ? el.getAttribute('data') : null;
          })()`);
        } catch (_e) {}
      }
      if (!topicUrl) { r.error = 'no topic url'; results.push(r); continue; }
      r.topicUrl = topicUrl;

      const clean = topicUrl.replace(/&amp;/g, '&');
      await tab.goto(clean);
      try { await tab.playwright.waitForLoadState({ state: 'domcontentloaded' }); } catch (_e) {}

      let ready = false;
      for (let i = 0; i < 30 && !ready; i++) {
        await sleep(500);
        try {
          ready = await tab.playwright.evaluate(`!!document.querySelector('textarea[placeholder="回复话题"]')`);
        } catch (_e) {}
      }
      if (!ready) { r.error = 'no textarea'; results.push(r); continue; }

      const reply = it.reply || '';
      r.filled = await tab.playwright.evaluate(`(() => {
        const ta = document.querySelector('textarea[placeholder="回复话题"]');
        if (!ta) return 0;
        ta.focus();
        ta.value = ${JSON.stringify(reply)};
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        ta.dispatchEvent(new Event('change', { bubbles: true }));
        return ta.value.length;
      })()`);
      r.clicked = await tab.playwright.evaluate(`(() => {
        const b = document.querySelector('.addReply');
        if (!b) return false;
        b.click();
        return true;
      })()`);
      await sleep(3500);
      r.appears = await tab.playwright.evaluate(
        `(document.body.innerText || '').indexOf(${JSON.stringify(reply.slice(0, 24))}) >= 0`,
      );
    } catch (e) {
      r.error = String((e && e.message) || e).slice(0, 200);
    }
    results.push(r);
    await sleep(800);
  }

  return results;
}
