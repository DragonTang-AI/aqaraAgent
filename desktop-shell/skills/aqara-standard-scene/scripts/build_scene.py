#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
桌面端「标准场景」确定性构建器 —— aqara-standard-scene 专用。

设计目标：把 Agent 从「读一大段 Web SKILL、反复推理、写临时脚本」的发散路径里
彻底解放出来。Agent 只需要一步：用 bash 调本脚本，传 scene 名和可选 room，
脚本自己读 state.json + manifest，生成产品级场景并**一次写入** state.json。

输入（命令行或 stdin JSON）：
  python3 build_scene.py --scene 观影 --room 客厅
  python3 build_scene.py --scene 全开 --room 客厅 --project <项目绝对路径>
  echo '{"scene":"观影","room":"客厅","project":"..."}' | python3 build_scene.py

输出：一行 JSON  { ok, name, room, actions, status, note }
副作用：向 <project>/state.json 的 scenes[] 追加一条，并置 ui.focus="scenes"。
"""
import argparse
import json
import os
import sys
from datetime import datetime, timezone

# 目录：脚本在 ~/.dsh/skills/aqara-standard-scene/scripts/，桌面仓库在其上若干层
HERE = os.path.dirname(os.path.abspath(__file__))
SKILL_DIR = os.path.dirname(HERE)

# 标准场景目录：scene_id -> (显示名, 语义, 需要的空间)
CATALOG = {
    "全开": ("灯光全开", "all_on", "any"),
    "全关": ("灯光全关", "all_off", "any"),
    "回家": ("回家模式", "arrive", "any"),
    "离家": ("离家模式", "leave", "any"),
    "会客": ("会客模式", "gather", "any"),
    "观影": ("观影模式", "movie", "any"),
    "晚安": ("晚安模式", "night", "any"),
    "早安": ("早安模式", "morning", "any"),
    "阅读": ("阅读模式", "read", "any"),
    "冷光": ("冷光模式", "cool", "any"),
    "暖光": ("暖光模式", "warm", "any"),
    "起夜": ("起夜模式", "nightlight", "any"),
}


def load_json(path):
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def resolve_project(arg_project):
    if arg_project:
        return os.path.abspath(arg_project)
    # 环境变量优先（主进程 persona 注入）
    for key in ("AQARA_PROJECT_DIR", "AQARA_PROJECT"):
        val = os.environ.get(key)
        if val and os.path.isdir(val):
            return val
    # 从脚本位置回溯到 desktop-shell，再找最常用的项目
    # ~/.dsh/skills/... -> 猜测 ~/Documents/Loomy Workspace/Aqara空间智能桌面端-PoC/desktop-shell
    guess = os.path.join(
        os.path.expanduser("~"), "Documents", "Loomy Workspace",
        "Aqara空间智能桌面端-PoC", "desktop-shell",
    )
    if os.path.isdir(guess):
        try:
            cfg = load_json(os.path.join(guess, "projects", "_active.json"))
            if cfg.get("project") and os.path.isdir(os.path.join(guess, "projects", cfg["project"])):
                return os.path.join(guess, "projects", cfg["project"])
        except Exception:
            pass
        return os.path.join(guess, "projects", "示例户型")
    return None


def controllable_devices(project):
    """产出可部署设备 [{deviceId, name, room, kind}]。

    只取 state.json 里「有 model 且 deviceId 为真实 lumi.*」的设备——
    这些是从 Studio 合并进来的真机，部署时一定能映射。
    图谱残留（无 model）、虚拟分组（virtual.* / group.* / virtual.scene.*）、
    第三方设备（wirenboard-/hope/kodi-/matt. 等）都不进场景，
    否则部署会被 need_mapping 拦截（Studio 里找不到带型号的真机）。
    """
    out = []
    try:
        st = load_json(os.path.join(project, "state.json"))
        seen = set()
        for d in (st.get("devices") or []):
            if not isinstance(d, dict):
                continue
            did = d.get("deviceId")
            if not did or did in seen:
                continue
            # 可部署硬门槛：真实 lumi 设备 + 有型号
            if not str(did).startswith("lumi"):
                continue
            if not d.get("model"):
                continue
            nm = d.get("name") or did
            model = str(d.get("model") or "")
            # 排除网关/传感器/音箱等非照明设备（它们不该出现在灯控场景里）
            if any(k in nm for k in ("网关", "M300", "AX100", "AX200", "GX200", "传感器", "音箱", "人体存在", "温湿度")):
                continue
            # 排除 Studio 场景不接受的设备型号：遥控器/开关、传感器、分组、matter 桥接、第三方。
            # 这些设备有型号、能映射，但用 OnOff 动作下发会被 Studio 以 HTTP 400 拒绝。
            low = model.lower()
            if (low.startswith("lumi.remote.") or low.startswith("lumi.sen_")
                    or low.startswith("lumi.sensor_") or low.startswith("aqara.group.")
                    or low.startswith("aqara.matter.") or low == "lumi.models.0_0"
                    or any(k in low for k in ("gateway", "bacnet", "knx", "modbus", "tcp", "kodi", "cube", "halo"))):
                continue
            seen.add(did)
            kind = "curtain" if "窗帘" in nm else "light"
            out.append({
                "deviceId": did,
                "name": nm,
                "room": d.get("room") or "",
                "kind": kind,
            })
    except Exception:
        pass
    return out


def in_room(dev, room):
    if not room or room in ("全屋", "whole home"):
        return True
    name = dev.get("name") or ""
    devroom = dev.get("room") or ""
    return room in name or room in devroom or devroom in room


def make_actions(semantic, devices):
    """按语义产出动作。只输出 OnOff(2) / Brightness / ColorTemperature / 窗帘。"""
    acts = []
    lights = [d for d in devices if d.get("kind") == "light"]
    curtains = [d for d in devices if d.get("kind") == "curtain"]

    def on(d, val=True):
        acts.append({"deviceId": d["deviceId"], "endpointId": 2,
                     "functionCode": "Output", "traitCode": "OnOff", "value": bool(val)})

    def dim(d, pct):
        acts.append({"deviceId": d["deviceId"], "endpointId": 2,
                     "functionCode": "Output", "traitCode": "Brightness", "value": int(pct)})

    def ct(d, kelvin):
        acts.append({"deviceId": d["deviceId"], "endpointId": 2,
                     "functionCode": "Output", "traitCode": "ColorTemperature", "value": int(kelvin)})

    if semantic in ("all_on", "arrive", "gather", "morning"):
        for d in lights:
            on(d, True)
        if semantic == "arrive":
            for d in curtains:
                acts.append({"deviceId": d["deviceId"], "endpointId": 2,
                             "functionCode": "Output", "traitCode": "TargetPositionPercentage", "value": 100})
    elif semantic in ("all_off", "leave", "night"):
        for d in lights:
            on(d, False)
        if semantic == "leave":
            for d in curtains:
                acts.append({"deviceId": d["deviceId"], "endpointId": 2,
                             "functionCode": "Output", "traitCode": "TargetPositionPercentage", "value": 0})
    elif semantic == "movie":
        # 焦点灯（吊灯/灯带）留微弱暖光，其余灯关；窗帘关
        for i, d in enumerate(lights):
            nm = d.get("name") or ""
            if ("灯带" in nm or "吊灯" in nm) and i == 0:
                on(d, True); dim(d, 15); ct(d, 2700)
            else:
                on(d, False)
        for d in curtains:
            acts.append({"deviceId": d["deviceId"], "endpointId": 2,
                         "functionCode": "Output", "traitCode": "TargetPositionPercentage", "value": 0})
    elif semantic in ("cool", "warm"):
        k = 6500 if semantic == "cool" else 2700
        for d in lights:
            on(d, True); ct(d, k); dim(d, 80)
    elif semantic in ("read", "nightlight"):
        for i, d in enumerate(lights):
            if i == 0:
                on(d, True); dim(d, 100 if semantic == "read" else 5); ct(d, 4000 if semantic == "read" else 2200)
            else:
                on(d, False)
    else:
        for d in lights:
            on(d, True)

    # Studio 的 device.batch 校验器要求：同一 deviceId 只能出现一次（多个 trait 会 HTTP 400）。
    # 去重：每台设备只保留一条动作。优先级 OnOff > 窗帘位置 > 其它（亮度/色温），
    # 这样观影/冷光等语义至少能把灯开关/窗帘正确下发，不会因多 trait 被 Studio 拒。
    best = {}
    priority = {"OnOff": 0, "TargetPositionPercentage": 1, "Brightness": 2, "ColorTemperature": 3}
    for a in acts:
        did = a["deviceId"]
        cur = best.get(did)
        if cur is None or priority.get(a["traitCode"], 9) < priority.get(cur["traitCode"], 9):
            best[did] = a
    return [best[k] for k in best]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--scene", help="场景名或别名（观影/全开/回家...）")
    ap.add_argument("--room", default="", help="空间名（客厅/餐厅/康养区...），留空=全屋")
    ap.add_argument("--project", default="", help="项目绝对路径")
    args = ap.parse_args()

    payload = {}
    if not args.scene and not sys.stdin.isatty():
        try:
            payload = json.loads(sys.stdin.read())
        except Exception:
            pass
    scene_key = args.scene or payload.get("scene") or payload.get("name")
    room = args.room or payload.get("room") or ""
    project = resolve_project(args.project or payload.get("project"))

    if not scene_key:
        print(json.dumps({"ok": False, "error": "缺少 --scene"}, ensure_ascii=False))
        return 2
    if not project or not os.path.isdir(project):
        print(json.dumps({"ok": False, "error": "找不到项目目录"}, ensure_ascii=False))
        return 2

    # 匹配场景目录（别名/显示名/包含）
    entry = CATALOG.get(scene_key)
    if not entry:
        for k, v in CATALOG.items():
            if scene_key in k or scene_key in v[0] or k in scene_key:
                entry = v
                break
    if not entry:
        # 用户自定义名字：当作全开处理
        entry = (scene_key, "all_on", "any")

    display, semantic, _ = entry
    name = display if not room or room in ("全屋", "whole home") else f"{room}·{display}"

    devices = controllable_devices(project)
    scoped = [d for d in devices if in_room(d, room)] if room else devices
    acts = make_actions(semantic, scoped)
    if not acts:
        print(json.dumps({"ok": False, "error": "没有可控设备，场景未生成", "room": room}, ensure_ascii=False))
        return 3

    # 一次写入 state.json
    state_path = os.path.join(project, "state.json")
    st = load_json(state_path)
    scenes = st.get("scenes") or []
    # 同名同空间覆盖，避免重复堆积
    scenes = [s for s in scenes if not (isinstance(s, dict) and s.get("name") == name)]
    scenes.append({
        "name": name,
        "status": "draft",
        "room": room or "全屋",
        "actions": acts,
        "createdAt": datetime.now(timezone.utc).isoformat(),
        "source": "aqara-standard-scene",
    })
    st["scenes"] = scenes
    ui = st.get("ui") or {}
    ui["focus"] = "scenes"
    st["ui"] = ui
    with open(state_path, "w", encoding="utf-8") as f:
        json.dump(st, f, ensure_ascii=False, indent=2)

    print(json.dumps({
        "ok": True, "name": name, "room": room or "全屋",
        "status": "draft", "actions": len(acts),
        "devices": len(set(a["deviceId"] for a in acts)),
        "note": "已写入 state.json scenes[]，右栏场景页可预览/部署",
    }, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
