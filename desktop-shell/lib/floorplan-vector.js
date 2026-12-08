'use strict';
// 将 floorplan-vectorize SKILL 的 `floorplan-vector/1` JSON 转成桌面端内部 spatial_model 结构。
// 说明：
//   - SKILL 的坐标是「像素、原点左上、y 向下」；内部模型用「mm、y 向上」。
//   - 宽度/厚度在 SKILL 里也是像素，统一按 scale.mm_per_px 换算成 mm。
//   - 没有 scale 时退化为估算比例（defaultRatio，默认 9 mm/px），与既有「估算比例」链路一致。
function buildModelFromVector(vec, opts = {}) {
  if (!vec || vec.schema !== 'floorplan-vector/1') throw new Error('不是 floorplan-vector/1');
  const mmPerPx = Number(vec.scale && vec.scale.mm_per_px) > 0
    ? Number(vec.scale.mm_per_px)
    : (Number(opts.defaultRatio) > 0 ? Number(opts.defaultRatio) : 9);
  const img = vec.image || {};
  const W = Number(img.width) || 0;
  const H = Number(img.height) || 0;
  const mk = (v) => Math.round((Number(v) || 0) * mmPerPx * 1000) / 1000;
  // 像素(y向下) → mm(y向上)
  const pt = (xy) => ({ x: mk(xy[0]), y: mk(H - (Number(xy[1]) || 0)) });

  const levels = (vec.levels || []).map((lv, li) => {
    const nodeById = {};
    (lv.nodes || []).forEach((n) => { nodeById[n.id] = n.xy; });

    const walls = [], doors = [], windows = [];
    (lv.walls || []).forEach((w) => {
      const ids = w.nodes || [];
      const a = nodeById[ids[0]], b = nodeById[ids[1]];
      if (!a || !b) return;
      const kind = w.kind || 'wall';
      let thicknessPx = 100;
      if (kind === 'wall') thicknessPx = Number(w.thickness) > 0 ? Number(w.thickness) : 100;
      else if (kind === 'glass') thicknessPx = Number(w.thickness) > 0 ? Number(w.thickness) : 0;
      else thicknessPx = 0; // separator / column_face
      walls.push({ startPoint: pt(a), endPoint: pt(b), thickness: mk(thicknessPx), height: 2800, kind });
    });

    (lv.openings || []).forEach((o) => {
      const c = o.center || [0, 0];
      const wMm = mk(o.width || 900);
      if (o.kind === 'door') doors.push({ point: pt(c), width: wMm, height: 2100 });
      else if (o.kind === 'window' || o.kind === 'bay_window') windows.push({ point: pt(c), width: wMm, height: 1500, sillHeight: 900 });
      // 'opening' 不映射（无独立 3D 构件），保留在 schema 侧即可
    });

    const rooms = [];
    (lv.rooms || []).forEach((r) => {
      const poly = (r.boundary || []).map((id) => nodeById[id]).filter(Boolean).map(pt);
      if (poly.length < 3) return;
      rooms.push({ name: r.name || '房间', boundary: poly, namePoint: r.label ? pt(r.label) : null });
    });

    return {
      id: lv.id || ('L' + (li + 1)),
      name: lv.id || ('L' + (li + 1)),
      elevation: li * 3000,
      height: 2800,
      walls, doors, windows, rooms,
      zones: [], columns: [], devices: [],
    };
  }).filter((lv) => (lv.walls.length + lv.rooms.length) > 0);

  if (!levels.length) throw new Error('vector 里没有可用的墙/房间');

  const meta = {
    version: '2.0.0',
    units: { length: 'mm' },
    scale: { mm_per_pixel: mmPerPx, source: (vec.scale && vec.scale.source) || 'floorplan-vectorize skill' },
    imageSize: [W, H],
    axis: { y: 'up' },
    originalFormat: 'floorplan-vector/1',
  };
  return { model: { meta, levels, devices: [] }, meta, mmPerPx };
}

module.exports = { buildModelFromVector };