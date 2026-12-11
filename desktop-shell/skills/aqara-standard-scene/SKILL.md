---
name: aqara-standard-scene
whenToUse: "桌面端生成标准场景（回家/观影/全开/全关/晚安/离家/会客/早安/阅读/冷光/暖光/起夜等），或用户说「按标准场景输出/做个XX模式」。"
description: >-
  Aqara 桌面端专用标准场景生成器。用户要标准场景、XX模式、按标准场景输出时用它。
  一步到位：调用 build_scene.py 直接把场景写进项目 state.json，右栏场景卡片随即出现。
  不要走 Web 的 artifact_tool / json.standard_scene / 两级引导 / match_and_build_scene.py。
metadata:
  version: "1.0.0"
  aqara_builder: "desktop"
---

# Aqara 桌面端标准场景（确定性流程）

这是**桌面端专用**版本。桌面端没有 Web 前端的 `artifact_tool`，产物就是项目 `state.json` 里的 `scenes[]`。

## Intake（意图澄清）— 调用脚本前最多问 1 轮

- 场景名已明确 **且** 说了范围（如“全屋回家”“主卧晚安”）→ **不问**，直接进「唯一执行步骤」。
- 场景名明确、但没说范围 → 只问 **1 题**：全屋 (Recommended) / 指定房间（把本项目已有房间列成选项）。
- 没说场景名 → 问 **1 题**：回家 (Recommended) / 离家 / 观影 / 晚安 / 会客；允许自定义输入。
- 拿到 `answers[].selected` 再执行。**不要**把“选空间”和“选场景”拆成两级引导。

## 铁律（最高优先级，覆盖任何 Web 版 builder-standard-scene 的说明）

1. **本回合第一个、也是唯一需要的工具**：用 `bash` 执行下面的脚本。禁止先读 SKILL 源码、禁止读 validator/capability 代码、禁止写 `/tmp` 临时脚本、禁止反复推理设备 ID 换算。
2. **绝不调用** `artifact_tool`、`json.standard_scene`，也不要在对话正文里贴场景 JSON —— 正文不能代替产物。
3. **不要** 做两级引导（先选空间再选场景）；用户已经点名场景就直接生成，只说"标准场景"也没关系，脚本默认全屋。
4. 脚本一旦返回 `ok:true`，**立刻停止**，只用 1 句话回复：做了什么 + 右栏场景页可见。不要追加解释、步骤或"还可以…"。

## 唯一执行步骤

```bash
python3 ~/.dsh/skills/aqara-standard-scene/scripts/build_scene.py \
  --scene "<场景名>" --room "<空间名，可留空>"
```

- `--scene`：取用户说的场景，如 `观影` / `回家` / `全开` / `全关` / `晚安` / `离家` / `会客` / `早安` / `阅读` / `冷光` / `暖光` / `起夜`。用户用别的名字（如"看电影模式"）就传最接近的别名 `观影`。
- `--room`：用户点名空间就传（如 `客厅`、`餐厅`、`康养区`、`茶室`）；没点名留空（全屋）。
- **不要传 `--project`**：脚本会自动定位当前项目（从环境变量 AQARA_PROJECT_DIR 读取，
  这是主进程注入的唯一真源）。自己猜项目路径会猜错，导致脚本执行失败——绝对不要传。

脚本会自己读 `state.json` 与 manifest，生成含 OnOff/亮度/色温/窗帘的产品级动作，**一次写入** `state.json` 的 `scenes[]` 并置 `ui.focus="scenes"`，右栏场景卡片随即出现。

## 回复模板（脚本 ok:true 后，仅此一句）

「已生成<场景名>（N 个动作），在右栏「场景」页可预览或部署。」

不要说工具名、Skill 名、脚本路径、动作明细、endpoint/mired 换算等细节。

## 失败处理

- 脚本返回 `ok:false`：一句话说明缺口（如"没有可控设备"），不要展开推理，不要自己造场景。
- 脚本里已处理能力门闩与设备映射，不要二次加工。
