"""从 _out/tasks_state.json 生成待播放视频计划 _out/autopilot_plan.json。

用法:
    python make_autopilot_plan.py [--exclude jobid1,jobid2] [--limit N]
"""
from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent
OUT = ROOT / "_out"
CARD_BASE = "https://mooc1.chaoxing.com/mooc-ans/knowledge/cards"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--exclude", default="", help="逗号分隔的 jobid，排除已完成的")
    ap.add_argument("--limit", type=int, default=0, help="最多取前 N 个")
    ap.add_argument("--out", default=str(OUT / "autopilot_plan.json"))
    args = ap.parse_args()

    st = json.loads((OUT / "tasks_state.json").read_text(encoding="utf-8"))
    exclude = {x.strip() for x in args.exclude.split(",") if x.strip()}

    items = []
    seen = set()
    for s in st.get("sections", []):
        for t in s.get("unfinished", []):
            if t.get("type") != "video":
                continue
            jobid = str(t.get("jobid") or "")
            if not jobid or jobid in exclude:
                continue
            key = f"{s['clazzId']}:{s['chapterId']}:{jobid}"
            if key in seen:
                continue
            seen.add(key)
            num = int(t.get("card") or 0)
            url = (
                f"{CARD_BASE}?clazzid={s['clazzId']}&courseid={s['courseId']}"
                f"&knowledgeid={s['chapterId']}&num={num}&ut=s&cpi={s['personId']}"
                f"&v=2025&mooc2=1"
            )
            items.append({
                "key": key,
                "url": url,
                "jobid": jobid,
                "name": t.get("name") or "",
                "duration": t.get("duration"),
                "doublespeed": t.get("doublespeed"),
                "card": num,
                "course": s.get("courseName") or "",
                "section": f"{s.get('number', '')} {s.get('name', '')}".strip(),
                "label": f"{s.get('number', '')} {s.get('name', '')} · {t.get('name') or jobid}",
            })

    if args.limit:
        items = items[: args.limit]

    plan = {
        "generatedAt": time.strftime("%Y-%m-%d %H:%M:%S"),
        "total": len(items),
        "totalSeconds": sum(int(i.get("duration") or 0) for i in items),
        "items": items,
    }
    Path(args.out).write_text(json.dumps(plan, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"plan: {len(items)} videos, {plan['totalSeconds'] / 3600:.2f} h -> {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
