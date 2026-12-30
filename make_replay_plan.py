"""根据在线学习预览的累计观看/总时长缺口，生成需要补看的视频计划 _out/replay_plan.json（1x 播放）。"""
import json, re
from pathlib import Path

ROOT = Path(__file__).resolve().parent
OUT = ROOT / "_out"
CARD = "https://mooc1.chaoxing.com/mooc-ans/knowledge/cards"

# 课程：clazzId -> (courseId, cpi, name, 累计观看, 总时长)
courses = {
    "713362901": ("786978665", "819791009", "课程E", 56.8, 118),
    "186845960": ("300575395", "781720129", "课程A", 651.9, 1388),
    "666906414": ("300575395", "781720129", "课程A", 668.1, 1388),
    "987846156": ("346816620", "781720129", "课程G", 27.4, 52),
    "396258763": ("706234487", "781720129", "课程C", 72.6, 156),
    "591017525": ("883227242", "819791009", "课程H", 588.6, 616),
    "977918952": ("836533200", "819791009", "课程B", 638.3, 688),
}

MARGIN_MIN = 3.0  # 多补 2 分钟余量
items = []
summary = []
for clazz, (courseId, cpi, cname, watched, total) in courses.items():
    vf = OUT / f"videos_{clazz}.json"
    if not vf.exists():
        vf = OUT / "videos_186845960.json"
    clips = json.loads(vf.read_text(encoding="utf-8"))["clips"]
    # dedup by jobid (same video might appear in multiple cards)
    seen = set(); uniq = []
    for c in clips:
        jid = c.get("jobid")
        if not jid or jid in seen: continue
        seen.add(jid); uniq.append(c)
    deficit_min = total - watched
    target_sec = (deficit_min + MARGIN_MIN) * 60
    # 用子集和 DP 选最接近目标（略大于等于）的视频组合，减少总耗时
    durs = [int(c.get("duration") or 0) for c in uniq]
    target_i = int(target_sec)
    total_all = sum(durs)
    if total_all < target_i:
        picked = uniq[:]; sec = total_all
    else:
        LIMIT = target_i + max(durs) + 1
        bits = 1
        prefixes = []
        for d in durs:
            bits = (bits | (bits << d)) & ((1 << (LIMIT + 1)) - 1)
            prefixes.append(bits)
        S = target_i
        while S <= LIMIT and not ((bits >> S) & 1):
            S += 1
        # reconstruct
        idxs = []
        cur = S
        for i in range(len(durs) - 1, -1, -1):
            if cur == 0: break
            prev = prefixes[i - 1] if i > 0 else 1
            d = durs[i]
            if cur >= d and ((prev >> (cur - d)) & 1):
                idxs.append(i); cur -= d
            else:
                # item i not used (must be reachable in prev)
                pass
        picked = [uniq[i] for i in sorted(idxs)]
        sec = sum(durs[i] for i in idxs)
    for c in picked:
        num = int(c.get("card") or 0)
        url = (f"{CARD}?clazzid={clazz}&courseid={courseId}&knowledgeid={c['kid']}"
               f"&num={num}&ut=s&cpi={cpi}&v=2025&mooc2=1")
        items.append({
            "key": f"{clazz}:{c['kid']}:{c['jobid']}",
            "clazzId": clazz, "courseId": courseId, "cpi": cpi,
            "course": cname, "section": f"{c.get('sec','')} {c.get('secName','')}".strip(),
            "name": c.get("name") or "", "jobid": c["jobid"], "duration": int(c.get("duration") or 0),
            "url": url,
            "label": f"{cname[:14]} · {c.get('sec','')} · {c.get('name') or c['jobid']}",
        })
    summary.append((cname, clazz, watched, total, round(deficit_min, 1), len(picked), round(sec / 60, 1), round(sec / 60 - deficit_min, 1)))

plan = {"generatedAt": __import__("time").strftime("%Y-%m-%d %H:%M:%S"), "total": len(items),
        "totalSeconds": sum(i["duration"] for i in items), "items": items}
(OUT / "replay_plan.json").write_text(json.dumps(plan, ensure_ascii=False, indent=1), encoding="utf-8")
print(f"plan: {len(items)} videos, {plan['totalSeconds']/3600:.2f} h -> _out/replay_plan.json")
for s in summary:
    print(f"  {s[1]} {s[0][:22]:24s} watched={s[2]:6.1f}/{s[3]:4d} need={s[4]:6.1f}min -> {s[5]:3d} clips, {s[6]:6.1f}min (+{s[7]:.1f})")
