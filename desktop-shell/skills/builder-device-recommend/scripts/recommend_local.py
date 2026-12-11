#!/usr/bin/env python3
"""桌面端离线设备推荐（不依赖 Web 中台 RESOURCE_LIB_TOKEN）。

数据源全部在本机：
  - 白名单：<项目>/allowlist.json 的 device_models
  - 型号信息：skills/builder-device-recommend/assets/device-index.json（344 型号，含中文名/网关需求）
  - 已有设备：<项目>/state.json 的 devices[]、rooms[]

用法：
  python3 recommend_local.py --project <项目目录> --tier standard [--rooms 客厅 主卧]
                             [--categories light motion] [--write]

  --write 把结果合并进 state.json 的 devices[]（按 房间+名称 去重，不动已有设备）。
  不加 --write 只打印 JSON。
"""
import argparse
import json
import pathlib
import sys

ROLE_KEYWORDS = {
    "light": (".light.",),
    "curtain": (".curtain.",),
    "motion": ("sensor_motion",),
    "th": ("sensor_ht",),
    "switch": (".switch.",),
    "aircon": ("aircondition",),
    "gateway": ("gateway",),
}
ROLE_CN = {
    "light": "主灯", "curtain": "窗帘", "motion": "人体传感器",
    "th": "温湿度", "switch": "墙壁开关", "aircon": "空调伴侣", "gateway": "网关",
}
# 档位 → 各角色默认数量（按房）；特殊房型在 plan_for_room 里微调
TIER_PLAN = {
    "lite": {"light": 1},
    "standard": {"gateway": 1, "light": 1, "motion": 1, "th": 1, "switch": 1},
    "advanced": {"gateway": 1, "light": 1, "motion": 1, "th": 1, "switch": 1, "curtain": 1, "aircon": 1},
}
WET_ROOMS = ("厨", "卫", "浴", "阳台")
LIVING_HINTS = ("客厅", "起居", "客餐厅", "玄关", "入户", "走廊")
SLEEP_HINTS = ("卧", "主卧", "次卧", "儿童房")


def load_index(skill_root: pathlib.Path):
    idx = json.loads((skill_root / "assets" / "device-index.json").read_text(encoding="utf-8"))
    return {m["model"]: m for m in idx.get("models", [])}


def pick_model(role, allow_by_role):
    """取该角色第一个白名单型号（白名单已按角色归好类）。"""
    cand = allow_by_role.get(role) or []
    return cand[0] if cand else None


def classify(models, index):
    """白名单型号按角色归类，仅保留库里有的型号。"""
    out = {}
    for m in models:
        if m not in index:
            continue
        for role, kws in ROLE_KEYWORDS.items():
            if any(k in m for k in kws):
                out.setdefault(role, []).append(m)
                break
    return out


def plan_for_room(room_name, tier, has_traditional_light):
    plan = dict(TIER_PLAN.get(tier, TIER_PLAN["standard"]))
    wet = any(k in room_name for k in WET_ROOMS)
    living = any(k in room_name for k in LIVING_HINTS)
    sleep = any(k in room_name for k in SLEEP_HINTS)

    if wet:                       # 厨卫阳台：只要灯（+ 水浸类本白名单没有）
        plan = {"light": 1}
    elif living and tier == "advanced":
        plan["light"] = 2
        plan["motion"] = 1
    elif sleep:
        plan.pop("switch", None)  # 卧室默认不补智能开关
        plan.pop("aircon", None) if tier != "advanced" else None
    if tier == "lite":
        plan.pop("gateway", None)
    if not has_traditional_light:
        plan.pop("switch", None)
    return plan


def recommend(project: pathlib.Path, skill_root: pathlib.Path, tier: str, rooms_filter, cats_filter):
    allow = json.loads((project / "allowlist.json").read_text(encoding="utf-8")).get("device_models", [])
    index = load_index(skill_root)
    allow_by_role = classify(allow, index)
    state = json.loads((project / "state.json").read_text(encoding="utf-8"))

    rooms = [r.get("name") for r in state.get("rooms", []) if r.get("name")]
    if rooms_filter:
        rooms = [r for r in rooms if any(f in r for f in rooms_filter)]
    existing = state.get("devices", [])

    # 已有网关（全屋任一处）
    has_gateway = any(("gateway" in (d.get("model") or "")) for d in existing)

    rows = []
    for room in rooms:
        mine = [d for d in existing if d.get("room") == room]
        has_traditional = any("传统" in (d.get("name") or "") for d in mine)
        plan = plan_for_room(room, tier, has_traditional)
        for role, qty in plan.items():
            if cats_filter and role not in cats_filter and role != "gateway":
                continue
            if role == "gateway" and has_gateway:
                continue
            have = sum(1 for d in mine if any(k in (d.get("model") or "") for k in ROLE_KEYWORDS[role]))
            need = max(0, qty - have)
            if need == 0:
                continue
            model = pick_model(role, allow_by_role)
            if not model:
                continue
            meta = index[model]
            name_zh = (meta.get("displayName") or {}).get("zh-CN") or model
            for i in range(need):
                rows.append({
                    "name": (name_zh if need == 1 else f"{name_zh} {i + 1}"),
                    "room": room,
                    "model": model,
                    "productName": name_zh,
                    "qty": 1,
                    "status": "待装",
                    "reason": f"{room}缺{ROLE_CN[role]}",
                })
    return rows, state


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--project", required=True)
    ap.add_argument("--tier", choices=["lite", "standard", "advanced"], default="standard")
    ap.add_argument("--rooms", nargs="*", default=None)
    ap.add_argument("--categories", nargs="*", default=None, help="light curtain motion th switch aircon")
    ap.add_argument("--write", action="store_true")
    a = ap.parse_args()

    project = pathlib.Path(a.project).expanduser().resolve()
    skill_root = pathlib.Path(__file__).resolve().parent.parent
    rows, state = recommend(project, skill_root, a.tier, a.rooms, a.categories)

    if not rows:
        print(json.dumps({"ok": True, "added": 0, "hint": "没有需要补的设备（或白名单/房间为空）"}, ensure_ascii=False))
        return

    if a.write:
        have = {(d.get("room"), d.get("name")) for d in state.get("devices", [])}
        added = [r for r in rows if (r["room"], r["name"]) not in have]
        state.setdefault("devices", []).extend(added)
        (project / "state.json").write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")
        print(json.dumps({"ok": True, "added": len(added), "sample": added[:3]}, ensure_ascii=False, indent=2))
    else:
        print(json.dumps({"ok": True, "count": len(rows), "rows": rows}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    sys.exit(main())