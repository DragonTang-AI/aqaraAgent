'use strict';
/**
 * 设备 ID 映射：把场景动作里的「图谱/虚拟 deviceId」解析为 Studio 中带 model 的真实设备。
 * 解析顺序：同名同空间 → 同名 → 保持原 id（仅当该 id 在 Studio 有型号）。
 */
function buildDeviceIndex(list) {
  const byId = new Map();
  const byName = new Map();
  for (const d of list || []) {
    const id = d && d.deviceId;
    if (!id) continue;
    const model = String(d.model || '').trim();
    const rec = { id, name: String(d.deviceName || '').trim(), model, room: (d.space && d.space.name) || '', hasModel: !!model };
    byId.set(id, rec);
    if (rec.name) { const a = byName.get(rec.name) || []; a.push(rec); byName.set(rec.name, a); }
  }
  return { byId, byName, total: (list || []).length, usable: [...byId.values()].filter((r) => r.hasModel).length };
}

function resolveActions(idx, actions, nameMap) {
  const items = [];
  const unresolved = [];
  for (const a of actions || []) {
    const from = a && a.deviceId;
    if (!from) continue;
    const direct = idx.byId.get(from);
    const name = String((nameMap && nameMap.get(from)) || (direct && direct.name) || '').trim();
    let to = null;
    let by = 'none';
    if (direct && direct.hasModel) { to = from; by = 'studio-id'; }
    if (!to && name) {
      const cands = (idx.byName.get(name) || []).filter((c) => c.hasModel);
      const sameRoom = cands.find((c) => direct && direct.room && c.room === direct.room);
      if (sameRoom) { to = sameRoom.id; by = 'name+room'; }
      else if (cands.length) { to = cands[0].id; by = 'name'; }
    }
    if (to) items.push({ from, to, by, name });
    else unresolved.push({ deviceId: from, name: name || '(未命名)', reason: direct ? '该设备在 Studio 中无型号（图谱导入产生的残留条目）' : 'Studio 中不存在该设备' });
  }
  return { items, unresolved };
}

// 不可用于灯控场景的型号特征：遥控器/开关、传感器、网关、分组、第三方桥接。
// Studio 的场景校验器会拒绝含这些设备的 OnOff 动作（HTTP 400 Invalid scene configuration）。
const NON_SCENE_MODEL_PATTERNS = [
  /^lumi\.remote\./i,      // 无线开关 / Cube 等遥控器
  /^lumi\.sen_/i,          // 光照等传感器
  /^lumi\.sensor_/i,       // 温湿度 / 人体存在传感器
  /^aqara\.group\./i,      // 虚拟分组
  /^aqara\.matter\./i,     // matter 桥接占位
  /^lumi\.models\.0_0$/i,  // 空型号占位
  /gateway|网关|bacnet|knx|modbus|tcp|kodi|cube|halo/i,
];
function isNonSceneDevice(model) {
  const m = String(model || '').trim();
  if (!m) return true; // 无型号 = 图谱残留
  return NON_SCENE_MODEL_PATTERNS.some((re) => re.test(m));
}
// 从项目 state.json 的设备表里，挑出动作中「不可用于场景」的设备。
// devices: state.json.devices；actions: 场景动作数组。
function findNonSceneDevices(devices, actions) {
  const modelById = new Map();
  for (const d of devices || []) {
    if (d && d.deviceId) modelById.set(d.deviceId, d);
  }
  const seen = new Set();
  const bad = [];
  for (const a of actions || []) {
    const id = a && a.deviceId;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const d = modelById.get(id);
    const model = d && d.model;
    if (isNonSceneDevice(model)) {
      bad.push({ deviceId: id, name: (d && d.name) || id, model: model || '(无型号)' });
    }
  }
  return bad;
}

module.exports = { buildDeviceIndex, resolveActions, isNonSceneDevice, findNonSceneDevices };
