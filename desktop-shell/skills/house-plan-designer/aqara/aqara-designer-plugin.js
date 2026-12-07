/* Aqara 设计器插件 —— 轻量注入层，不改原设计器压缩代码。
 * 用法：在装修设计器 HTML 的 </body> 前插入：
 *   <script id="aqara-data" type="application/json">{...}</script>
 *   <script src="aqara-designer-plugin.js"></script>
 * 依赖原设计器在 ?debug 下暴露的 window.__designer（setTool/select/app 等）。
 */
(function () {
  'use strict';
  var D = window.__designer || null;
  var data = {};
  try {
    var el = document.getElementById('aqara-data');
    if (el) data = JSON.parse(el.textContent || '{}');
  } catch (_) {}
  var devices = data.devices || [];
  var studioState = data.studioState || {}; // deviceId -> {on, brightness, colorTemp, position}

  // 等 __designer 就绪（它在 module 脚本末尾、?debug 时挂载）
  var tries = 0;
  var timer = setInterval(function () {
    tries++;
    D = window.__designer || D;
    if (D || tries > 60) { clearInterval(timer); boot(); }
  }, 300);

  function boot() {
    injectCSS();
    var panel = document.createElement('div');
    panel.id = 'aqara-panel';
    panel.innerHTML =
      '<div class="ap-hd">Aqara 设备 <span class="ap-sub" id="ap-count">' + devices.length + ' 台</span>' +
      '<button id="ap-close" title="收起">×</button></div>' +
      '<div class="ap-actions">' +
      '<button id="ap-scan" title="在 3D 显示/隐藏设备图标">📍 3D 图标</button>' +
      '<button id="ap-center" title="回工作台">🎛 中控</button>' +
      '</div>' +
      '<div class="ap-list" id="ap-list"></div>' +
      '<div class="ap-tip">点设备在 3D 中定位高亮 · 状态来自 Studio 实时回读</div>';
    document.body.appendChild(panel);
    renderList();
    bind();
    if (D && D.app) setupIcons();
  }

  function injectCSS() {
    if (document.getElementById('aqara-plugin-css')) return;
    var st = document.createElement('style');
    st.id = 'aqara-plugin-css';
    st.textContent =
      '#aqara-panel{position:fixed;top:64px;right:12px;width:230px;max-height:70vh;z-index:99999;' +
      'background:rgba(255,255,255,.97);border:1px solid #d8d8d8;border-radius:10px;' +
      'box-shadow:0 6px 24px rgba(0,0,0,.14);font:12px/1.5 -apple-system,sans-serif;color:#222;display:flex;flex-direction:column;overflow:hidden}' +
      '#aqara-panel .ap-hd{padding:9px 11px;border-bottom:1px solid #eee;font-weight:700;display:flex;align-items:center;gap:6px}' +
      '#aqara-panel .ap-sub{color:#888;font-weight:400;font-size:11px;flex:1}' +
      '#aqara-panel .ap-hd button{border:0;background:none;cursor:pointer;font-size:16px;color:#999}' +
      '#aqara-panel .ap-actions{display:flex;gap:6px;padding:8px 10px;border-bottom:1px solid #eee}' +
      '#aqara-panel .ap-actions button{flex:1;border:1px solid #ddd;background:#fafafa;border-radius:6px;padding:5px 4px;cursor:pointer;font-size:11px}' +
      '#aqara-panel .ap-actions button.on{background:#141414;color:#fff;border-color:#141414}' +
      '#aqara-panel .ap-list{overflow:auto;flex:1;padding:4px 6px}' +
      '#aqara-panel .ap-item{display:flex;align-items:center;gap:7px;padding:6px 6px;border-radius:6px;cursor:pointer}' +
      '#aqara-panel .ap-item:hover{background:#f2f2f2}' +
      '#aqara-panel .ap-item.sel{background:#eef3ff}' +
      '#aqara-panel .ap-dot{width:8px;height:8px;border-radius:50%;background:#ccc;flex:none}' +
      '#aqara-panel .ap-dot.on{background:#2e7d32}' +
      '#aqara-panel .ap-name{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
      '#aqara-panel .ap-room{color:#999;font-size:10px}' +
      '#aqara-panel .ap-state{font-size:10px;color:#666}' +
      '#aqara-panel .ap-tip{padding:7px 10px;border-top:1px solid #eee;color:#999;font-size:10px}' +
      '#aqara-panel.hidden{display:none}' +
      '.aq-marker{position:absolute;transform:translate(-50%,-50%);width:13px;height:13px;border-radius:50%;' +
      'background:#ff7a1a;color:#fff;font-size:9px;line-height:13px;text-align:center;' +
      'box-shadow:0 0 0 2px rgba(255,255,255,.8);pointer-events:auto;cursor:pointer;z-index:60}' +
      '.aq-marker.off{background:#9aa0a6}.aq-layer{position:fixed;inset:0;pointer-events:none;z-index:59}';
    document.head.appendChild(st);
  }

  function isOn(id) {
    var s = studioState[id];
    return !!(s && (s.on === true || s.status === 'ON' || s.value === true));
  }

  function renderList(filter) {
    var list = document.getElementById('ap-list');
    if (!list) return;
    var q = (filter || '').trim().toLowerCase();
    var html = '';
    devices.forEach(function (d, i) {
      var nm = d.name || d.deviceId;
      if (q && nm.toLowerCase().indexOf(q) < 0 && String(d.room || '').indexOf(q) < 0) return;
      html += '<div class="ap-item' + (d._sel ? ' sel' : '') + '" data-i="' + i + '">' +
        '<span class="ap-dot' + (isOn(d.deviceId) ? ' on' : '') + '"></span>' +
        '<span class="ap-name">' + nm + '</span>' +
        '<span class="ap-room">' + (d.room || '') + '</span>' +
        '<span class="ap-state">' + (isOn(d.deviceId) ? '开' : '关') + '</span></div>';
    });
    list.innerHTML = html || '<div class="ap-tip">无设备</div>';
    Array.prototype.forEach.call(list.querySelectorAll('.ap-item'), function (row) {
      row.addEventListener('click', function () { selectDevice(Number(row.getAttribute('data-i'))); });
    });
  }

  function selectDevice(i) {
    var d = devices[i];
    if (!d) return;
    devices.forEach(function (x) { x._sel = false; });
    d._sel = true;
    renderList();
    // 3D 定位：优先用设备坐标（来自图谱/清单），否则用图标位置
    var p = d.pos || d.position;
    if (p && D) {
      try {
        if (typeof D.select === 'function') D.select(p);
        if (typeof D.setView === 'function') D.setView('3d');
      } catch (_) {}
    }
    highlightMarker(d.deviceId);
  }

  function bind() {
    var close = document.getElementById('ap-close');
    if (close) close.addEventListener('click', function () {
      document.getElementById('aqara-panel').classList.toggle('hidden');
    });
    var scan = document.getElementById('ap-scan');
    if (scan) scan.addEventListener('click', function () {
      scan.classList.toggle('on');
      toggleMarkers();
    });
    var center = document.getElementById('ap-center');
    if (center) center.addEventListener('click', function () {
      try { window.parent.postMessage({ type: 'aqara-open-panel', tab: 'devices' }, '*'); } catch (_) {}
    });
  }

  var markerLayer = null, markersOn = false;
  function setupIcons() {
    markerLayer = document.createElement('div');
    markerLayer.className = 'aq-layer';
    document.body.appendChild(markerLayer);
  }
  function toggleMarkers() {
    markersOn = !markersOn;
    if (!markerLayer) return;
    markerLayer.style.display = markersOn ? 'block' : 'none';
    if (markersOn) positionMarkers();
  }
  function positionMarkers() {
    if (!markerLayer) return;
    markerLayer.innerHTML = '';
    // 用 __designer.app 的 3D 相机把 mm 坐标投影到屏幕（若 API 可用）
    var app = D && D.app;
    devices.forEach(function (d) {
      var p = d.pos || d.position;
      if (!p) return;
      var x = p.x, y = p.y;
      var sx = null, sy = null;
      try {
        if (app && app.view && app.view.camera && window.__THREE__) {
          var v = new window.__THREE__.Vector3(x / 1000, 0, y / 1000).project(app.view.camera);
          sx = (v.x * 0.5 + 0.5) * window.innerWidth;
          sy = (-v.y * 0.5 + 0.5) * window.innerHeight;
        }
      } catch (_) {}
      if (sx == null || sx < 0 || sy < 0) return;
      var m = document.createElement('div');
      m.className = 'aq-marker' + (isOn(d.deviceId) ? '' : ' off');
      m.style.left = sx + 'px'; m.style.top = sy + 'px';
      m.textContent = '●';
      m.title = (d.name || d.deviceId) + ' ' + (isOn(d.deviceId) ? '开' : '关');
      m.addEventListener('click', function () { selectDevice(devices.indexOf(d)); });
      markerLayer.appendChild(m);
    });
  }
  function highlightMarker(id) {
    if (!markerLayer) return;
    Array.prototype.forEach.call(markerLayer.querySelectorAll('.aq-marker'), function (m) {
      m.style.outline = m.title.indexOf(id) >= 0 ? '2px solid #ff7a1a' : '';
    });
  }
})();
