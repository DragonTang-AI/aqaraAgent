# Aqara Studio 场景下发 · 载荷规则与自愈手册

> 适用：桌面端把项目里的「标准场景」下发到 Aqara Studio（`/open/api/v1/scenes`）时，载荷怎么组、被 400 拒绝怎么自动修。
> 本文所有结构均由**真实 Studio 实例实测**得出（对比 Studio 内已有可用场景 + 二分探测），不是文档推测。

---

## 0. 一句话总览

- **只允许两种动作形态**：灯类用 `device.trait.write`；窗帘用 `device.command.call`。
- **`device.batch` 是错误形态** → Studio 场景校验器直接 `400 Invalid scene configuration`。
- 桌面端已封装：`toStudioScenePayload()` 负责转换，`createPayloadResilient()` 负责「被拒就自动诊断并重试」。

---

## 1. 代码位置（用 grep 定位，行号会漂移）

| 能力 | 位置 |
|---|---|
| 动作 → Studio 载荷的转换 | `main.js` → `toStudioScenePayload()` |
| 窗帘命令映射表 | `main.js` → `COVER_COMMANDS` |
| 下发自愈核心 | `main.js` → `createPayloadResilient()` |
| 自愈便利包装（接原始动作） | `main.js` → `createSceneResilient()` |
| 单目标临时场景探测 | `main.js` → `probeAction()` |
| 动作类型签名 | `main.js` → `actionSig()` |
| 下发前综合校验（IPC） | `main.js` → `aqara:scene-validate` |
| 下发（IPC） | `main.js` → `aqara:scene-deploy` |
| 执行（IPC） | `main.js` → `aqara:scene-execute` |
| 设备映射 / 非场景设备判定 | `lib/device-map.js` → `resolveActions()` / `findNonSceneDevices()` |
| Studio 适配器 | `adapters/studio.js` → `createScene()` / `executeScene()` / `deleteScenes()` / `listScenes()` |
| 右栏场景面板 | `workspace/index.html` → `type === 'scenes'` 分支 |
| 面板通道暴露 | `workspace/preload.js` → `sceneCard/sceneValidate/sceneResolve/scenePreview/sceneDeploy/sceneExecute` |

---

## 2. 合法载荷形态（唯一两种）

### 2.1 外壳结构

```jsonc
{
  "name": "回家模式",
  "config": {
    "metadata": { "scope": [], "variables": [], "name": "回家模式" },
    "actions": [ /* 见下 */ ]
  }
}
```

> `metadata.scope` 必须存在（可为空数组）。缺字段是被拒的常见原因之一。

### 2.2 灯类 / 普通属性写入

```jsonc
{
  "type": "device.trait.write",
  "id": "action.batch_write-0001",
  "functionCode": "Output",
  "traitCode": "OnOff",
  "value": true,
  "targets": [ { "deviceId": "lumi.54ef4410016bf599", "endpointIds": [2] } ]
}
```

要点：
- `value` 在**动作层**（不是每个 target 各带一份）。
- 相同 `(functionCode, traitCode, value)` 的多个设备要**归并到一个 action 的 targets 数组**里——不是每设备一个 action。
- `endpointIds` 是**数组**，元素为数字 endpoint。

### 2.3 窗帘 / 设备命令调用

```jsonc
{
  "type": "device.command.call",
  "id": "action.device_call-0005",
  "functionCode": "WindowCovering",
  "commandCode": "GoToMaxPositionPercentage",
  "targets": [ { "deviceId": "lumi.54ef4410018c8735", "endpointIds": [2] } ],
  "args": []
}
```

要点：
- **不要**用 `device.trait.write` 写 `TargetPositionPercentage`，场景校验器必拒。
- 全开 / 全关映射：

| 目标位置 | commandCode |
|---|---|
| 100（全开） | `GoToMaxPositionPercentage` |
| 0（全关） | `GoToMinPositionPercentage` |

- `args` 存在但可为空数组。

---

## 3. 错误形态与症状

| 写法 | 症状 |
|---|---|
| `{ "type": "device.batch", "items": [...] }` | `400 Invalid scene configuration` |
| 窗帘写 `traitCode: "TargetPositionPercentage", value: 100` | 同上（灯能过、窗帘过不了，容易被误判成"整体有问题"） |
| 传感器 / 遥控器 / 网关设备做 `OnOff` 动作 | 同上（这类设备不参与灯控场景） |
| `metadata.scope` 缺失 | 同上 |
| 每个设备一个 action（不归并） | 可能被拒或体积超限，未验证；**按归并写更稳** |

**关键排查经验**：400 报错信息本身**不告诉你哪条动作错**。必须二分/逐类探测才能定位——见 §6。

---

## 4. 下发前的三道本地关卡（不该拿脏数据去撞 Studio）

按顺序执行，任一不过就直接返回可读原因，不发请求：

1. **动作非空**：`sc.actions.length > 0`，否则 `Studio 会拒绝空场景`。
2. **设备映射**（`resolveActions`）：场景里的 `deviceId` 必须能在 Studio 找到**带型号**的真实设备。
   - 不过 → `need_mapping` + `unresolved[]` 列表。
   - 映射成功时会自动把虚拟 ID 换成 Studio 真实 ID（`m.to !== m.from`）。
3. **设备类型**（`findNonSceneDevices`）：传感器 / 遥控器 / 网关类不能进灯控场景。
   - 不过 → `unsupported_devices` + `unsupported[]` 列表。

这三关在 `aqara:scene-validate` 里也各算一项，UI 用 ✓/✗ 展示。

---

## 5. 自愈机制（Studio 说不行，就自己改）

### 5.1 触发条件

只有 **HTTP 4xx**（校验类错误）才进入自愈。网络错误、鉴权失败**直接上抛**——不能被"自愈"掩盖。

### 5.2 流程

```
createPayloadResilient(payload)
 ├─ ① 直接下发 → 成功即返回
 └─ ② 4xx：
      ├─ 按 actionSig 归并动作类型（60 个动作通常只有 2–3 类）
      ├─ 每类取【1 个 target】建临时场景探测 → 立刻删除
      ├─ 得到「被拒类型」集合
      ├─ 全部通过却仍被拒 → 原样再试一次（可能是规模/组合问题）
      ├─ 有被拒类型 → 剔除它们，其余重组
      │    ├─ 一条不剩 → 抛错：所有动作都被拒绝
      │    └─ 有剩余 → 重新下发 → 成功则返回 repairs 明细
      └─ 返回 { sceneId, repairs: [...], dropped: [...] }
```

### 5.3 设计约束（都是踩过的坑）

| 约束 | 原因 |
|---|---|
| **探测只用 1 个 target** | 60 台设备逐个试 = 60 次请求；按类型探测只需 2–3 次 |
| **探测场景名带 `__aqara_probe_` 前缀并立即删除** | 避免污染 Studio 场景列表；删除失败要记日志 |
| **从 `payload.config.actions` 取动作** | 早期误写 `payload.actions`，一进自愈就 `TypeError` 崩溃（正常路径测不出来） |
| **全部被拒必须抛错** | 绝不能静默返回"成功"，否则用户以为下发成功 |
| **批量下发时单场景失败不中断** | 一个坏场景不该拖垮整批 |

### 5.4 结果如何呈现给用户

成功（有修正）时面板显示：

```
✓ 已下发到 Studio · sceneId auto_xxx
⚙ Studio 校验未通过，已自动修正后下发：
  · 已跳过 4 个 Studio 不接受的动作（TargetPositionPercentage）
```

**必须如实告知跳过了什么**——宁可少几个动作先跑通，也不能瞒着用户。

---

## 6. 排查手册：遇到 400 怎么定位

1. **先确认形态**：`grep -c "device.batch" main.js` 应为 `0`。
2. **抓真实报错**：`adapters/studio.js` 里 4xx 会抛 `HTTP <status>: <body.message>`。
3. **看主进程日志**（最省事）：自愈路径已经打了结构化日志，启动桌面端时观察终端：

```
[scene] 首次下发被拒（HTTP 400: Invalid scene configuration）→ 开始自动诊断
[scene] 动作类型被拒：device.trait.write|Output|TargetPositionPercentage|100（4 个目标）→ HTTP 400: ...
[scene] 探测场景清理失败：...          ← 出现这行说明 Studio 里有残留，需手动删
```

   - 有「动作类型被拒」→ 该类动作形态不对，按 §2 改转换逻辑。
   - 没有「动作类型被拒」却仍失败 → 怀疑整体规模/`metadata` 缺字段。
4. **对拍现成场景**（最可靠）：从 Studio 找**本来就能用**的场景，逐字段比对 `config.actions[].type / functionCode / traitCode / commandCode / targets / value`。
   本次就是靠这一步发现「窗帘必须用 `device.command.call`」——因为灯能过、只有 4 台窗帘过不了，很容易被误判成"整批都有问题"。
5. **清理**：探测产生的场景名以 `__aqara_probe_` 开头，正常会自动删；若日志出现「探测场景清理失败」，到 Studio 场景列表按该前缀手工删除。

> 想单点验证某个动作形态，最快的办法：在 Studio 里用 UI **手动建一个同类场景**（例如只控一盏灯 / 只控一扇窗帘），再从接口读出它的 `config` 作为模板对拍。

---

## 7. 相关 API 速查（Studio OpenAPI，桌面端 adapters/studio.js 已封装）

| 用途 | 方法与路径 |
|---|---|
| 建场景 | `POST /open/api/v1/scenes` → 返回 `sceneId`（或 `{id}`） |
| 执行场景 | `POST /open/api/v1/scenes/execute`，body `{ sceneId }` |
| 场景列表 | `GET /open/api/v1/scenes?pageNum=&pageSize=&orderBy=createTime desc` |
| 删场景 | `POST /open/api/v1/scenes/delete`，body `{ sceneIds: [...] }` |
| 自动化列表 | `GET /open/api/v1/automations?...` |
| 设备列表 | 由 `listDevices()` 提供，映射时用 `buildDeviceIndex()` |

> 鉴权：`adapters/studio.js` 的 `authHeaders()`（token 或账号密码登录换 token）。

---

## 8. 验证清单（改完下发逻辑必跑）

- [ ] `node --check main.js`
- [ ] `grep -n "payload\.actions" main.js` → 无（应为 `payload.config.actions`）
- [ ] mock 三场景：全正常 / 部分被拒 / 全被拒
      - 全正常：探测 0 次、repairs 0
      - 部分被拒：探测 = 被拒类型数、临时场景已删、repairs 有明细
      - 全被拒：抛错，不返回成功
- [ ] 真实下发一次，确认 `state.json` 回写 `status/studioSceneId/deployedAt`
- [ ] 点「执行」，确认 Studio 侧设备真的动作（可订阅 WS 看不到的话，用设备状态回读或现场观察）

> 注意：`main.js` 属于主进程，改完**必须重启桌面端**才生效；只改 `workspace/index.html` 可以 `Cmd+R` 热更。

---

## 9. 变更记录

| 日期 | 变更 |
|---|---|
| 2026-12-09 | 建立本文：确认真实合法形态（trait.write / command.call）、定位 `device.batch` 400 根因、实现 `createPayloadResilient` 自愈（类型探测 + 剔除重试 + 透明报告）、修复 `payload.config.actions` 崩溃 |
