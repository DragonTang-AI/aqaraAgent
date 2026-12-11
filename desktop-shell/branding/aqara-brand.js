/* Aqara 品牌注入 —— 在 dsh Web UI 加载后，把 DeepSeek 品牌元素替换为 Aqara。
 * 由 Electron 主进程读取本文件、填入 __LOGO_DATA_URL__（字标）与 __MARK_DATA_URL__（图标）后注入。
 *
 * ⚠️ 关键约束：dsh 是 React 应用。**绝不能删除/替换 React 管理的 DOM 节点**
 *    （早期用 svg.replaceWith(img) 会破坏 React 虚拟 DOM，导致点击侧栏按钮后整块渲染空白）。
 *    因此本脚本只做两件"无害"的事：注入一段 <style> + 在 <html> 上加一个主题类。
 */
(() => {
  // 幂等保护：主进程 injectBranding 会「立即执行一次 + did-finish-load 再执行一次」，
  // 若不做保护，本文件里的多个 setInterval（场景卡片 apply/记忆/注入入口）会各自注册两份，
  // 两份闭包各自持有 cardState，抢着写同一个 DOM 节点 —— 表现为场景卡片反馈每隔 2.5s 忽隐忽现。
  // 第二个文档（React 重载）会有全新的 window，因此不会误伤正常的重新注入。
  if (window.__aqaraBrandInjected__) return;
  window.__aqaraBrandInjected__ = true;

  const BRAND_NAME = 'Aqara 空间智能';
  const HERO_TEXT = '让空间自己思考';
  const PREVIEW_BADGE = '内测版';
  const LOGO = '__LOGO_DATA_URL__'; // 白色字标（Aqara wordmark）
  const MARK = '__MARK_DATA_URL__'; // App 图标（黑底白字）

  const setTitle = () => {
    if (document.title && /DeepSeek\s*Harness/i.test(document.title)) {
      document.title = document.title.replace(/DeepSeek\s*Harness/gi, BRAND_NAME);
    }
  };

  // 是否浅色主题（按页面背景亮度判断，兼容 dsh 主题变量）
  const isLight = () => {
    try {
      const bg = getComputedStyle(document.body).backgroundColor;
      const m = bg.match(/(\d+),\s*(\d+),\s*(\d+)/);
      if (!m) return false;
      const lum = (0.299 * +m[1] + 0.587 * +m[2] + 0.114 * +m[3]) / 255;
      return lum > 0.5;
    } catch (_) { return false; }
  };

  // 用样式表把 logo 换成 Aqara：收起态用图标、展开态用字标；随主题自动换色
  const BRAND_STYLE_VER = '3';
  const ensureStyle = () => {
    // 带版本：样式表升级后（新增规则）能对已注入过的旧页面生效，不会被 early-return 卡住
    const prev = document.getElementById('aqara-brand-style');
    if (prev) {
      if (prev.getAttribute('data-ver') === BRAND_STYLE_VER) return;
      try { prev.remove(); } catch (_) {}
    }
    const st = document.createElement('style');
    st.id = 'aqara-brand-style';
    st.setAttribute('data-ver', BRAND_STYLE_VER);
    st.textContent = [
      // 隐藏 DeepSeek 鲸鱼（收起态图标 / hero 图标）
      '[class*="railFish"]{display:none !important;}',
      '[class*="fishHitbox"]{display:none !important;}',
      // 收起态：把侧栏切换按钮的图标换成 Aqara 图标（作背景，不改 DOM）
      'button[class*="MbFrua_toggle"]{background-image:url("' + MARK + '");background-repeat:no-repeat;background-position:center;background-size:20px 20px;}',
      'html.aqara-light button[class*="MbFrua_toggle"]{filter:invert(1);}',
      // 展开态：把品牌字标换成 Aqara 字标（隐藏原 svg + 作背景）
      'button[class*="MbFrua_brand"] svg{display:none !important;}',
      'button[class*="MbFrua_brand"]{background-image:url("' + LOGO + '");background-repeat:no-repeat;background-position:left center;background-size:auto 22px;min-width:96px;min-height:26px;}',
      'html.aqara-light button[class*="MbFrua_brand"]{filter:brightness(0);}',
      // 自动记忆的内部提示 + 它的 JSON 回复：不在界面上展示给用户
      '[data-aqara-mem="1"]{display:none !important;}',
    ].join('\n');
    document.head.appendChild(st);
  };

  const applyThemeClass = () => {
    document.documentElement.classList.toggle('aqara-light', isLight());
  };

  // 左侧入口：视觉上是侧栏里的一行（对齐 dsh 侧栏、随折叠/展开自适应），
  // 但它是独立浮层（不动 React 管理的 DOM），放在「设置」上方空位，不遮挡任何图标。
  const MEM_ICON = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M4 2.5h8v11H4z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M6 5.5h4M6 8h4M6 10.5h2.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>';
  const NAV_ICON = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M2 4h12M2 8h12M2 12h8" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';
  const LIB_ICON = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h2.6l1.2 1.5h5.2A1.5 1.5 0 0 1 14 6v6.5A1.5 1.5 0 0 1 12.5 14h-9A1.5 1.5 0 0 1 2 12.5v-8Z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>';

  const ensureNavStyle = () => {
    if (document.getElementById('aqara-nav-style')) return;
    const st = document.createElement('style');
    st.id = 'aqara-nav-style';
    st.textContent = [
      '#aqara-nav{position:fixed;z-index:2147482000;display:flex;flex-direction:column;gap:2px;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;}',
      '#aqara-nav button{display:flex;align-items:center;gap:10px;width:100%;box-sizing:border-box;padding:10px 12px;border:none;background:transparent;border-radius:9px;cursor:pointer;font:inherit;font-size:14px;font-weight:700;text-align:left;color:#cfcfcf;}',
      '#aqara-nav button:hover{background:rgba(127,127,127,.2);}',
      '#aqara-nav .an-ic{width:20px;height:20px;flex:none;display:flex;align-items:center;justify-content:center;}',
      '#aqara-nav .an-lb{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;letter-spacing:.01em;}',
      '#aqara-nav.collapsed button{justify-content:center;padding:9px 0;}',
      '#aqara-nav.collapsed .an-lb{display:none;}',
      // 字色只由 data-light 决定（按真实底色亮度算），不再依赖 isLight() 的内部标记，
      // 避免「深色应用被误判成浅色 → 灰底上写深字」这类冲突。
      '#aqara-nav[data-light="1"] button{color:#2b2b2e;}',
      '#aqara-nav[data-light="0"] button{color:#cfcfcf;}',
    ].join('\n');
    document.head.appendChild(st);
  };

  // 找侧栏容器：dsh 升级后类名已变成 CSS Modules 哈希（如 _collapsedContent_4qrvp_214），
  // 不能再靠 [class*="sidebarCol"] 这种子串匹配（会查不到 → 定位/底色全失效 → 文字叠字）。
  // 改为「文本锚点 → 结构兜底」，与 dsh 内部类名解耦。
  // 按实际底色亮度选字色：不依赖 dsh 的 isLight()（升级后其标记可能失效，
  // 一旦误判成深色就在浅底上写 #cfcfcf 灰字，对比度不够、看着像禁用）。
  const isLightColor = (color) => {
    try {
      const m = String(color || '').match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
      if (!m) return null;
      const [r, g, b] = [+m[1], +m[2], +m[3]].map((v) => {
        const x = v / 255;
        return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
      });
      return (0.2126 * r + 0.7152 * g + 0.0722 * b) > 0.5;
    } catch (_) { return null; }
  };

  let navColCache = null;
  const findSidebarEl = () => {
    // 缓存：dsh 会被 React 重渲染替换节点，所以每次都校验「还在文档里且宽度有效」
    if (navColCache) {
      try {
        if (document.contains(navColCache) && navColCache.getBoundingClientRect().width > 0) return navColCache;
      } catch (_) {}
      navColCache = null;
    }
    const legacy = document.querySelector('[class*="sidebarCol"]');
    if (legacy) { navColCache = legacy; return legacy; }
    // 文本锚点：左下角那颗「设置」→ 上溯到宽度合适的侧栏容器
    const setBtns = [...document.querySelectorAll('button,[role="button"],a,li,div')]
      .filter((b) => {
        const t = (b.textContent || '').trim();
        return t === '设置' && b.getBoundingClientRect().left < 420 && b.getBoundingClientRect().width < 360;
      })
      .sort((a, b) => b.getBoundingClientRect().top - a.getBoundingClientRect().top);
    for (const btn of setBtns) {
      const br = btn.getBoundingClientRect();
      let p = btn.parentElement, best = null, bestW = -1;
      while (p && p !== document.body) {
        const r = p.getBoundingClientRect();
        // 贴左边、够高、宽度落在侧栏范围（40–420 覆盖「展开 248」与「折叠 56」）
        if (r.left <= 6 && r.height >= 200 && r.width >= 40 && r.width <= 420 && r.width > bestW) {
          best = p; bestW = r.width;
        }
        p = p.parentElement;
      }
      if (best) { navColCache = best; return best; }
      if (br.width > 0) break;
    }
    // 结构兜底：贴左、宽度像侧栏、高度接近视口的列
    const cols = [...document.querySelectorAll('body div')].filter((d) => {
      const r = d.getBoundingClientRect();
      // 宽度下限放到 40：侧栏折叠时只有 ~56px，旧判据(>=180)会把侧栏整个漏掉
      return r.left <= 2 && r.width >= 40 && r.width <= 400 && r.height >= window.innerHeight * 0.72;
    });
    const hit = cols.sort((a, b) => b.getBoundingClientRect().height - a.getBoundingClientRect().height)[0] || null;
    navColCache = hit;
    return hit;
  };

  // 「设置」那一栏的顶部（导航贴它上方）；找不到就按侧栏底部反推
  const findFooterTop = (col) => {
    const setBtns = [...col.querySelectorAll('button,[role="button"],a,li,div')]
      .filter((b) => (b.textContent || '').trim() === '设置' && b.getBoundingClientRect().height > 0)
      .sort((a, b) => b.getBoundingClientRect().top - a.getBoundingClientRect().top);
    const b = setBtns[0];
    if (b) {
      const br = b.getBoundingClientRect();
      // 只接受「紧贴设置按钮、且在它上方/同一行」的外层容器（footer 那种小块）。
      // 不能一路走到侧栏本体（height 900），否则折叠态会把导航顶到页面最上方。
      let p = b.parentElement, bestTop = null;
      for (let k = 0; k < 3 && p && p !== col; k++) {
        const r = p.getBoundingClientRect();
        if (r.height > 0 && r.height < 320 && Math.abs(r.top - br.top) <= 40) bestTop = r.top;
        p = p.parentElement;
      }
      return bestTop != null ? bestTop : br.top;
    }
    const cr = col.getBoundingClientRect();
    return cr.bottom - 110;
  };

  const ensureNav = () => {
    ensureNavStyle();
    let box = document.getElementById('aqara-nav');
    if (!box) {
      box = document.createElement('div');
      box.id = 'aqara-nav';
      box.innerHTML =
        '<button type="button" data-tab="partners" title="搭子 · 技能 · 连接器"><span class="an-ic">' + NAV_ICON + '</span><span class="an-lb">搭子 · 技能 · 连接器</span></button>' +
        '<button type="button" data-tab="library" title="资料库"><span class="an-ic">' + LIB_ICON + '</span><span class="an-lb">资料库</span></button>';
      box.addEventListener('click', (e) => {
        const b = e.target.closest('button');
        if (b && window.aqaraNav) window.aqaraNav.open(b.getAttribute('data-tab'));
      });
      document.body.appendChild(box);
    }

    // ① 先无条件保证「实心底 + 圆角 + 内边距 + 阴影」：
    //    即使后面定位失败，也绝不能透出下层列表文字（这是叠字的红线）。
    const dark = !document.documentElement.classList.contains('aqara-light');
    box.style.position = 'fixed';
    box.style.zIndex = '2147482000';
    box.style.paddingBlock = '6px';
    box.style.borderRadius = '10px';
    box.style.boxShadow = '0 2px 10px rgba(0,0,0,.18)';

    const col = findSidebarEl();
    if (!col) {
      // ② 找不到侧栏：贴左下角兜底，仍是实心块
      const fbBg = dark ? '#151517' : '#ffffff';
      box.style.background = fbBg;
      box.dataset.light = (isLightColor(fbBg) ?? !dark) ? '1' : '0';
      box.style.left = '8px';
      box.style.width = Math.min(240, Math.max(160, Math.round(window.innerWidth * 0.16))) + 'px';
      box.style.top = Math.max(80, window.innerHeight - 150) + 'px';
      return;
    }

    const cr = col.getBoundingClientRect();
    const collapsed = cr.width < 90;
    const w = collapsed ? 40 : Math.max(120, Math.round(cr.width) - 16);
    const left = Math.round(cr.left + 8);

    // 底色取侧栏自身背景；透明则回退到主题色
    let bg = '';
    try {
      const cs = getComputedStyle(col);
      if (cs.backgroundColor && cs.backgroundColor !== 'rgba(0, 0, 0, 0)') bg = cs.backgroundColor;
    } catch (_) {}
    const finalBg = bg || (dark ? '#151517' : '#ffffff');
    box.style.background = finalBg;
    // 字色跟着底色亮度走（浅底深字 / 深底浅字），避免灰字糊在浅底上
    const lightBg = isLightColor(finalBg);
    box.dataset.light = (lightBg === null ? !dark : lightBg) ? '1' : '0';

    box.classList.toggle('collapsed', collapsed);
    box.style.width = w + 'px';
    box.style.left = left + 'px';

    // ③ 量高度 → 顶边 = 设置栏顶部 - 导航高 - 间距（行数/窗口高度变化都能自适应）
    const navH = Math.ceil(box.getBoundingClientRect().height) || 92;
    const gap = 8;
    const footerTop = findFooterTop(col);
    const minTop = Math.round(cr.top) + 64;
    box.style.top = Math.max(minTop, Math.round(footerTop - gap - navH)) + 'px';

    // ④ 给列表滚动容器补底部留白：最后一项刚好停在导航上方
    padSidebarForNav(col, box, navH, gap);
  };

  // 本导航是 fixed 浮层（不占布局），工作区列表照旧占满侧栏并向下滚动。
  // 列表一长就会滚到浮层下方。做法：找到侧栏内真正可滚动的容器，补 padding-bottom = 导航高 + 间距。
  // 不改 React 管理的结构，只维护一层内联留白（并在每次重算时校验实际样式，防止被重渲染抹掉）。
  const padSidebarForNav = (col, box, navH, gap) => {
    try {
      const pad = (navH || 92) + (gap || 8);
      let scroller = null;
      let best = -1;
      const walk = (el, depth) => {
        if (depth > 8) return;
        for (const c of el.children) {
          const cs = getComputedStyle(c);
          if (/(auto|scroll)/.test(cs.overflowY) && c.clientHeight > 60) {
            if (c.clientHeight > best) { best = c.clientHeight; scroller = c; }
            continue;
          }
          if (c.childElementCount) walk(c, depth + 1);
        }
      };
      walk(col, 0);
      if (!scroller) {
        // 没有独立滚动容器：侧栏自身若可滚动就用它
        const cs = getComputedStyle(col);
        if (/(auto|scroll)/.test(cs.overflowY)) scroller = col;
      }
      if (!scroller) return;
      const applied = scroller.dataset.aqaraNavPad === String(pad)
        && /^\d+px$/.test(scroller.style.paddingBottom || '');
      if (!applied) {
        scroller.style.paddingBottom = pad + 'px';
        scroller.dataset.aqaraNavPad = String(pad);
      }
    } catch (_) {}
  };

  // 文案：欢迎语 + 预览徽标（仅改文本内容，不增删节点）
  const swapTexts = () => {
    const walk = (el) => {
      for (const n of el.childNodes) {
        if (n.nodeType === 3) {
          const t = n.textContent;
          if (t.includes('探索未至之境')) n.textContent = t.replace('探索未至之境', HERO_TEXT);
          else if (t.trim() === '预览版') n.textContent = t.replace('预览版', PREVIEW_BADGE);
        } else if (n.nodeType === 1 && n.tagName !== 'SCRIPT' && n.tagName !== 'STYLE') {
          walk(n);
        }
      }
    };
    walk(document.body);
  };

  // 新手快捷提示词：浮在输入框上方（空输入时显示）
  const CHIPS = [
    '这个项目里有什么？',
    '按房间推荐设备',
    '设计一套标准场景',
    '生成 3D 数字孪生',
    '下发 Studio 实景验证',
    '生成 2D 户型图',
    '做一版点位设计',
    '导出设备清单 BOM',
  ];
  const ensureChips = () => {
    if (!document.getElementById('aqara-chips-style')) {
      const st = document.createElement('style');
      st.id = 'aqara-chips-style';
      st.textContent = [
        '#aqara-chips{position:fixed;z-index:2147481000;display:flex;flex-wrap:nowrap;align-items:center;gap:8px;',
        'font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;overflow-x:auto;overflow-y:hidden;',
        'padding:2px 2px 4px;scrollbar-width:none;-ms-overflow-style:none;scroll-behavior:smooth;',
        '-webkit-mask-image:linear-gradient(90deg,transparent 0,#000 14px,#000 calc(100% - 14px),transparent 100%);',
        'mask-image:linear-gradient(90deg,transparent 0,#000 14px,#000 calc(100% - 14px),transparent 100%);}',
        '#aqara-chips::-webkit-scrollbar{display:none;height:0;}',
        '#aqara-chips button{flex:0 0 auto;font-size:13px;line-height:1;padding:10px 16px;border-radius:999px;border:1px solid #e6e6e6;background:#fff;color:#444746;cursor:pointer;white-space:nowrap;transition:background .16s ease,border-color .16s ease,transform .16s ease;}',
        '#aqara-chips button:hover{background:#f5f6f7;border-color:#d9d9d9;transform:translateY(-1px);}',
        '#aqara-chips button:active{transform:translateY(0);}',
        'html:not(.aqara-light) #aqara-chips button{background:#1e1e20;border-color:#3a3a3d;color:#e6e6e6;}',
        'html:not(.aqara-light) #aqara-chips button:hover{background:#28282b;}',
        '#aqara-chips.dragging{cursor:grabbing;}',
        '#aqara-chips.dragging button{pointer-events:none;}',
      ].join('\n');
      document.head.appendChild(st);
    }
    const ta = document.querySelector('textarea');
    if (!ta) return;
    const card = ta.closest('[class*="card"]') || ta.closest('[class*="composerStack"]');
    if (!card) return;
    let row = document.getElementById('aqara-chips');
    if (!row) {
      row = document.createElement('div');
      row.id = 'aqara-chips';
      CHIPS.forEach((t) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = t;
        b.addEventListener('click', (e) => { e.preventDefault(); if (window.aqaraChat) window.aqaraChat.send(t); });
        row.appendChild(b);
      });
      // 触控板 / 滚轮：竖向滚动 → 横向
      row.addEventListener('wheel', (e) => {
        if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { row.scrollLeft += e.deltaY; e.preventDefault(); }
      }, { passive: false });
      // 拖拽横向滚动
      let drag = null;
      row.addEventListener('pointerdown', (e) => {
        if (e.target.closest('button')) return;
        drag = { x: e.clientX, left: row.scrollLeft };
        row.classList.add('dragging');
      });
      window.addEventListener('pointermove', (e) => {
        if (!drag) return;
        row.scrollLeft = drag.left - (e.clientX - drag.x);
      });
      window.addEventListener('pointerup', () => { drag = null; row.classList.remove('dragging'); });
      document.body.appendChild(row);
    }
    const empty = !String(ta.value || '').trim();
    const flow = document.querySelector('[data-chat-flow]');
    const hasMsgs = !!(flow && flow.children.length > 0);
    const r = card.getBoundingClientRect();
    const dialogOpen = !!(document.querySelector('[class*="_panel"]') || document.querySelector('[role=dialog]'));
    const show = empty && !hasMsgs && r.width > 220 && !dialogOpen;
    if (!show) { row.style.display = 'none'; return; }
    row.style.display = 'flex';
    row.style.left = Math.round(r.left) + 'px';
    row.style.width = Math.round(r.width) + 'px';
    row.style.top = Math.round(r.bottom + 12) + 'px';
    row.style.maxHeight = '46px';
  };

  // 场景卡片：只在「本次生成了标准场景」时，作为那条回复的尾缀出现
  let cardState = { previewing: false, sig: '', struct: '', anchor: null, inited: false, total: 0, fb: null, busy: '', artifact: null, warn: null };
  const ensureSceneCardStyle = () => {
    if (document.getElementById('aqara-scene-card-style')) return;
    const st = document.createElement('style');
    st.id = 'aqara-scene-card-style';
    st.textContent = [
      '#aqara-scene-card{position:relative;width:100%;box-sizing:border-box;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;',
      'background:#fff;border:1px solid #ececec;border-radius:12px;padding:12px 14px;}',
      'html:not(.aqara-light) #aqara-scene-card{background:#1a1a1c;border-color:#2e2e30;}',
      '#aqara-scene-card .t{font-size:13px;font-weight:700;display:flex;align-items:center;gap:8px;color:#141414;letter-spacing:.01em;}',
      'html:not(.aqara-light) #aqara-scene-card .t{color:#f0f0f0;}',
      '#aqara-scene-card .b{font-size:10px;font-weight:600;border:0;border-radius:99px;padding:2px 8px;background:#f2f2f2;color:#6b6b6b;}',
      'html:not(.aqara-light) #aqara-scene-card .b{background:#2a2a2d;color:#a5a5a5;}',
      '#aqara-scene-card .m{font-size:11.5px;color:#8a8a8a;margin:4px 0 11px;}',
      '#aqara-scene-card .row{display:flex;gap:8px;}',
      '#aqara-scene-card .row button{flex:1;font-size:12px;padding:7px 0;border-radius:8px;border:1px solid #e4e4e4;background:#fff;color:#141414;cursor:pointer;transition:background .15s,border-color .15s;}',
      '#aqara-scene-card .row button:hover{background:#f7f7f7;border-color:#dcdcdc;}',
      '#aqara-scene-card .row button.p{background:#141414;color:#fff;border-color:#141414;}',
      '#aqara-scene-card .row button.p:hover{background:#2a2a2a;}',
      'html:not(.aqara-light) #aqara-scene-card .row button{background:#242426;border-color:#38383b;color:#ededed;}',
      'html:not(.aqara-light) #aqara-scene-card .row button.p{background:#f0f0f0;color:#141414;border-color:#f0f0f0;}',
      '#aqara-scene-card .art{display:flex;align-items:center;gap:7px;margin:8px 0 10px;padding:7px 9px;border:1px solid #e8e8ea;border-radius:8px;cursor:pointer;font-size:11.5px;color:#5f5f66;}',
      'html:not(.aqara-light) #aqara-scene-card .art{border-color:#2e2e31;color:#b9b9c0;}',
      '#aqara-scene-card .art:hover{background:#f7f7f8;}',
      'html:not(.aqara-light) #aqara-scene-card .art:hover{background:#242426;}',
      '#aqara-scene-card .art .nm{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '#aqara-scene-card .art .ar{color:#9a9aa0;flex:none;}',
      '#aqara-scene-card .prewarn{margin:8px 0;padding:7px 9px;border-radius:8px;background:#fff7e6;color:#8a5a00;font-size:11px;line-height:1.5;}',
      'html:not(.aqara-light) #aqara-scene-card .prewarn{background:#332c18;color:#e8c880;}',
      '#aqara-scene-card .fb{display:none;margin-top:10px;padding:9px 10px;border-radius:8px;background:#f6f6f7;font-size:11.5px;line-height:1.6;color:#3a3a40;}',
      'html:not(.aqara-light) #aqara-scene-card .fb{background:#242426;color:#c6c6cc;}',
      '#aqara-scene-card .fb.show{display:block;}',
      '#aqara-scene-card .fb.ok{background:#eef7ef;color:#21663a;}',
      'html:not(.aqara-light) #aqara-scene-card .fb.ok{background:#1c3124;color:#8fd0a3;}',
      '#aqara-scene-card .fb.bad{background:#fdf0ef;color:#a8332b;}',
      'html:not(.aqara-light) #aqara-scene-card .fb.bad{background:#33201e;color:#ef9c95;}',
      '#aqara-scene-card .fb.warn{background:#fff7e6;color:#8a5a00;}',
      'html:not(.aqara-light) #aqara-scene-card .fb.warn{background:#332c18;color:#e8c880;}',
      '#aqara-scene-card .fb .li{margin-top:3px;color:inherit;opacity:.85;}',
      '#aqara-scene-card .fb .spin{display:inline-block;width:10px;height:10px;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;margin-right:6px;vertical-align:-1px;animation:acspin .7s linear infinite;}',
      '@keyframes acspin{to{transform:rotate(360deg);}}',
      '#aqara-scene-card .row button[disabled]{opacity:1;background:#f1f1f1;border-color:#f1f1f1;color:#b0b0b0;cursor:not-allowed;}',
      'html:not(.aqara-light) #aqara-scene-card .row button[disabled]{background:#26262a;border-color:#26262a;color:#6a6a70;}',
    ].join('\n');
    document.head.appendChild(st);
  };
  const sceneCardHtml = (sc) => {
    const badge = sc.status === 'executed' ? '已执行' : (sc.status === 'deployed' ? '已部署' : '草稿');
    const mapped = (sc.deviceMap || []).filter((m) => m.to !== m.from).length;
    const meta = (sc.count || 0) + ' 个动作' +
      (mapped ? (' · ' + mapped + ' 个虚拟ID已映射') : ' · 虚拟ID待映射') +
      (sc.studioSceneId ? (' · Studio ' + sc.studioSceneId) : '');
    const art = (cardState.artifact && (cardState.artifact.name || cardState.artifact.path))
      ? '<div class="art" data-a="artifact"><span class="nm">📦 ' + (cardState.artifact.name || '') + '</span><span class="ar">打开资料库 ↗</span></div>'
      : '';
    const warn = (cardState.warn && cardState.warn.count)
      ? '<div class="prewarn">⚠ ' + cardState.warn.count + ' 个设备（' + (cardState.warn.devices || []).slice(0, 3).join('、') + (cardState.warn.count > 3 ? '…' : '') + '）不适合灯控场景，Studio 会拒绝部署</div>'
      : '';
    const fb = cardState.fb
      ? '<div class="fb show ' + (cardState.fb.kind || '') + '">' + cardState.fb.html + '</div>'
      : '';
    return '<div class="t">标准场景 · ' + (sc.name || '') + ' <span class="b">' + badge + '</span></div>' +
      '<div class="m">' + meta + '</div>' + art + warn +
      '<div class="row">' +
      '<button data-a="preview" data-i="' + sc.index + '">' + (cardState.previewing ? '退出预览' : '▶ 预览') + '</button>' +
      '<button data-a="deploy" data-i="' + sc.index + '"' + (sc.status !== 'draft' || cardState.busy ? ' disabled' : '') + '>' + (cardState.busy === 'deploy' ? '部署中…' : '部署') + '</button>' +
      '<button class="p" data-a="execute" data-i="' + sc.index + '"' + (!sc.studioSceneId || cardState.busy ? ' disabled' : '') + '>' + (cardState.busy === 'execute' ? '执行中…' : '执行') + '</button>' +
      '</div>' + fb;
  };
  const setCardFb = (node, kind, html) => {
    cardState.fb = { kind, html };
    node.dataset.sig = '';
    ensureSceneCard();
  };
  // 找到流里「最后一条实质消息」作为卡片锚点：跳过卡片自身，以及尾部的
  // 统计/状态行（『用时 X秒』『首 token』『tok/s』『运行中』『Deep diving』等），
  // 这些行会被 React 反复重建，不适合当锚点。
  const lastStableFlowItem = (flow, node) => {
    const kids = [...flow.children].filter((c) => c !== node);
    const isStatus = (el) => {
      const t = (el.innerText || el.textContent || '').trim();
      if (!t) return true;
      if (/用时|首\s*token|tok\/?s|tokens|运行中|deep\s*diving|thinking/i.test(t)) return true;
      // 纯时间戳行（如「17:59 · 用时 11秒」）已被上面命中；纯时间也算状态
      if (/^\d{1,2}:\d{2}([:·\s].*)?$/.test(t)) return true;
      return false;
    };
    for (let i = kids.length - 1; i >= 0; i--) if (!isStatus(kids[i])) return kids[i];
    return flow.lastElementChild === node ? node.previousElementSibling : flow.lastElementChild;
  };
  const ensureSceneCard = async () => {
    if (!window.aqaraCard) return;
    let r = null; try { r = await window.aqaraCard.get(); } catch (_) { return; }
    const sc = r && r.ok ? r.scene : null;
    cardState.artifact = (r && r.artifact) || null;
    cardState.warn = (r && r.warn) || null;
    const flow = document.querySelector('[data-chat-flow]');
    const el = document.getElementById('aqara-scene-card');
    if (!sc || !flow || !flow.children.length) {
      if (el && el.parentElement) el.remove();
      cardState.anchor = null; cardState.sig = ''; cardState.struct = ''; cardState.total = 0;
      return;
    }
    const sig = [r.total, sc.index, sc.name, sc.status, sc.studioSceneId, cardState.previewing ? 1 : 0, sc.count, cardState.busy, cardState.warn ? cardState.warn.count : 0, cardState.fb ? cardState.fb.kind + (cardState.fb.html || '') : ''].join('|');
    const total = r.total || 1;
    const struct = total + ':' + (sc.name || '');
    // 首次载入只记录基线：历史里已有的场景不弹卡片
    if (!cardState.inited) {
      cardState.inited = true; cardState.sig = sig; cardState.struct = struct; cardState.total = total;
      if (el && el.parentElement) el.remove();
      return;
    }
    // 方案里的场景被删除/回退 → 卡片一并收起，不再挂在新消息后面
    if (total < (cardState.total || 0)) {
      if (el && el.parentElement) el.remove();
      cardState.anchor = null; cardState.sig = sig; cardState.struct = struct; cardState.total = total;
      return;
    }
    const hasCard = !!el;
    const grew = total > (cardState.total || 0);
    const switched = total === (cardState.total || 0) && struct !== cardState.struct;
    if (sig === cardState.sig && !hasCard) return;   // 没有新变化就不出现
    // 历史里已有的场景不该凭空弹卡片：只有本次「新增」或「换了一个场景」才允许创建
    if (!hasCard && !(grew || switched)) { cardState.sig = sig; return; }
    ensureSceneCardStyle();
    let node = el;
    if (!node) {
      node = document.createElement('div');
      node.id = 'aqara-scene-card';
      node.addEventListener('click', async (e) => {
        const el = e.target.closest('[data-a]');
        if (!el || (el.tagName === 'BUTTON' && el.disabled)) return;
        const act = el.getAttribute('data-a');
        const idx = parseInt(el.getAttribute('data-i'), 10);
        if (act === 'artifact') {
          if (window.aqaraCard && window.aqaraCard.revealLibrary) window.aqaraCard.revealLibrary();
          return;
        }
        if (act === 'preview') {
          if (cardState.previewing) { await window.aqaraCard.previewOff(); cardState.previewing = false; }
          else { const rr = await window.aqaraCard.preview(idx); if (rr && rr.ok) cardState.previewing = true; }
          node.dataset.sig = ''; ensureSceneCard();
        } else if (act === 'deploy') {
          cardState.busy = 'deploy';
          setCardFb(node, '', '<span class="spin"></span>正在把虚拟 ID 映射为 Studio 真实设备并创建场景…');
          const rr = await window.aqaraCard.deploy(idx, true);
          cardState.busy = '';
          if (rr && rr.ok) {
            cardState.fb = null;
            setCardFb(node, 'ok', '✓ 已部署到 Studio（' + (rr.sceneId || '') + '）' +
              (rr.mapped ? ('<div class="li">已将 ' + rr.mapped + ' 个虚拟 ID 映射为真实设备</div>') : '') +
              '<div class="li">可点「执行」在实景空间运行</div>');
          } else if (rr && rr.reason === 'need_mapping') {
            const list = (rr.unresolved || []).map((u) => '<div class="li">· ' + u.name + ' —— ' + u.reason + '</div>').join('');
            setCardFb(node, 'bad', '✗ 有 ' + ((rr.unresolved || []).length) + ' 个设备未匹配到 Studio 真实设备：<div class="li">' + list + '</div><div class="li">补齐设备映射后再部署</div>');
          } else if (rr && rr.reason === 'unsupported_devices') {
            const list = (rr.unsupported || []).map((u) => '<div class="li">· ' + u.name + '（' + u.model + '）</div>').join('');
            setCardFb(node, 'warn', '⚠ ' + (rr.message || '有设备不能用于场景') + '：<div class="li">' + list + '</div><div class="li">它们是遥控器/传感器/网关类，Studio 场景不接受。让 Agent 重新生成即可自动剔除。</div>');
          } else {
            setCardFb(node, 'bad', '✗ 部署失败：' + ((rr && rr.reason) || '未知'));
          }
        } else if (act === 'execute') {
          cardState.busy = 'execute';
          setCardFb(node, '', '<span class="spin"></span>正在实景空间执行场景…');
          const rr = await window.aqaraCard.execute(idx, true);
          cardState.busy = '';
          if (rr && rr.ok) setCardFb(node, 'ok', '✓ 已执行，设备状态已同步到右侧「设备 / 3D」');
          else setCardFb(node, 'bad', '✗ 执行失败：' + ((rr && rr.reason) || '未知'));
        }
      });
    }
    if (node.dataset.sig !== sig) { node.innerHTML = sceneCardHtml(sc); node.dataset.sig = sig; }
    if (grew || switched) {
      // 本次生成了新的标准场景 → 锚定在「最后一条实质回复」之后，
      // 不能锚在尾部的『用时/首 token/tok·s』状态行上——那行会被 React 反复替换，
      // 一旦被替换 anchor.isConnected=false，卡片就会被误删。
      cardState.struct = struct;
      cardState.anchor = lastStableFlowItem(flow, node);
    }
    cardState.sig = sig;
    cardState.struct = struct;
    cardState.total = total;
    let a = cardState.anchor;
    if (!a || !a.isConnected) {
      // 锚点失效：尝试重新找一个稳定锚点再挂，找不到才移除卡片
      a = lastStableFlowItem(flow, node);
      cardState.anchor = a;
    }
    if (a && a.isConnected) {
      if (a.nextElementSibling !== node) a.parentElement.insertBefore(node, a.nextElementSibling);
    } else if (node.parentElement) {
      node.remove();   // 确实找不到锚点了 → 卡片一并消失
      cardState.anchor = null;
    }
  };
  setInterval(ensureSceneCard, 2500);

  // ---------- 输入框「＋」：添加文件 / 资料库 / 本地素材，附件以胶囊显示在文字上方 ----------
  let att = [];
  const attachState = { menu: null, lib: null, wired: false };

  const fmtSize2 = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : n >= 1024 ? Math.round(n / 1024) + ' KB' : (n || 0) + ' B');

  const ensureAttachStyle = () => {
    if (document.getElementById('aqara-attach-style')) return;
    const st = document.createElement('style');
    st.id = 'aqara-attach-style';
    st.textContent = [
      // 菜单
      '#aqara-attach-menu{position:fixed;z-index:2147482000;width:452px;background:#fff;border:1px solid #ececec;border-radius:14px;',
      'box-shadow:0 16px 44px rgba(0,0,0,.14);padding:8px;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;}',
      'html:not(.aqara-light) #aqara-attach-menu{background:#1c1c1e;border-color:#303032;box-shadow:0 16px 44px rgba(0,0,0,.6);}',
      '#aqara-attach-menu .hd{font-size:11.5px;color:#8d8d92;padding:6px 10px 8px;letter-spacing:.02em;}',
      '#aqara-attach-menu .it{display:flex;gap:11px;align-items:flex-start;padding:10px 12px;border-radius:10px;cursor:pointer;}',
      '#aqara-attach-menu .it:hover{background:#f5f5f7;}',
      'html:not(.aqara-light) #aqara-attach-menu .it:hover{background:#26262a;}',
      '#aqara-attach-menu .it svg{flex:0 0 auto;margin-top:1px;color:#2b2b2f;}',
      'html:not(.aqara-light) #aqara-attach-menu .it svg{color:#d8d8dc;}',
      '#aqara-attach-menu .tt{font-size:13px;font-weight:600;color:#141414;line-height:1.35;}',
      'html:not(.aqara-light) #aqara-attach-menu .tt{color:#f0f0f2;}',
      '#aqara-attach-menu .ds{font-size:11.5px;color:#9a9aa0;line-height:1.45;margin-top:1px;}',
      '#aqara-attach-menu .lib{max-height:296px;overflow:auto;margin:2px 2px 6px;}',
      '#aqara-attach-menu .lib .row{display:flex;gap:9px;align-items:center;padding:8px 10px;border-radius:9px;cursor:pointer;}',
      '#aqara-attach-menu .lib .row:hover{background:#f5f5f7;}',
      'html:not(.aqara-light) #aqara-attach-menu .lib .row:hover{background:#26262a;}',
      '#aqara-attach-menu .lib .nm{font-size:12.5px;color:#1f1f22;flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
      'html:not(.aqara-light) #aqara-attach-menu .lib .nm{color:#eaeaee;}',
      '#aqara-attach-menu .lib .sz{font-size:11px;color:#a3a3a8;flex:0 0 auto;}',
      '#aqara-attach-menu .lib .ck{width:14px;flex:0 0 auto;color:#111;}',
      'html:not(.aqara-light) #aqara-attach-menu .lib .ck{color:#f0f0f2;}',
      '#aqara-attach-menu .ft{display:flex;gap:8px;padding:8px 10px 4px;border-top:1px solid #f0f0f2;}',
      'html:not(.aqara-light) #aqara-attach-menu .ft{border-color:#2a2a2c;}',
      '#aqara-attach-menu .ft button{flex:1;font-size:12.5px;padding:8px 0;border-radius:9px;border:1px solid #e4e4e6;background:#fff;color:#141414;cursor:pointer;}',
      '#aqara-attach-menu .ft button.p{background:#141414;border-color:#141414;color:#fff;}',
      'html:not(.aqara-light) #aqara-attach-menu .ft button{background:#242426;border-color:#38383b;color:#ededf0;}',
      'html:not(.aqara-light) #aqara-attach-menu .ft button.p{background:#f0f0f2;border-color:#f0f0f2;color:#141414;}',
      // 附件胶囊
      '#aqara-attach-chips{display:flex;flex-wrap:wrap;gap:7px;padding:2px 0 8px;}',
      '#aqara-attach-chips .chip{display:flex;align-items:center;gap:7px;max-width:230px;padding:5px 7px 5px 6px;border-radius:10px;',
      'background:#f4f4f5;border:1px solid #e8e8ea;font-size:12px;color:#2a2a2e;}',
      'html:not(.aqara-light) #aqara-attach-chips .chip{background:#26262a;border-color:#37373b;color:#e6e6ea;}',
      '#aqara-attach-chips .chip img,#aqara-attach-chips .chip .ph{width:18px;height:18px;border-radius:4px;flex:0 0 auto;object-fit:cover;background:#e3e3e6;display:flex;align-items:center;justify-content:center;font-size:10px;}',
      '#aqara-attach-chips .chip .nm{min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
      '#aqara-attach-chips .chip .x{width:16px;height:16px;border:0;background:transparent;color:#9a9aa0;cursor:pointer;font-size:13px;line-height:1;border-radius:50%;flex:0 0 auto;}',
      '#aqara-attach-chips .chip .x:hover{background:#e3e3e6;color:#333;}',
    ].join('\n');
    document.head.appendChild(st);
  };

  const ICON = {
    file: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3v5h5"/><path d="M19 21H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h9l5 5v12a1 1 0 0 1-1 1Z"/></svg>',
    lib: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18"/><path d="M8 13h8"/></svg>',
    media: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="m21 16-5-5-9 9"/></svg>',
  };

  const closeAttachMenu = () => {
    const m = document.getElementById('aqara-attach-menu');
    if (m) m.remove();
    document.removeEventListener('mousedown', onDocDown, true);
    document.removeEventListener('keydown', onEsc, true);
  };
  const onDocDown = (e) => { const m = document.getElementById('aqara-attach-menu'); if (m && !m.contains(e.target)) closeAttachMenu(); };
  const onEsc = (e) => { if (e.key === 'Escape') closeAttachMenu(); };

  const addAttachments = (files) => {
    (files || []).forEach((f) => {
      const p = String(f.path || '');
      if (!p) return;
      if (att.some((x) => x.path === p)) return;
      att.push({ path: p, name: f.name || p.split('/').pop(), size: f.size || 0 });
    });
    renderAttachChips();
  };

  const renderAttachChips = () => {
    const ta = document.querySelector('textarea');
    if (!ta) return;
    const card = ta.closest('[class*="card"]');
    if (!card) return;
    let box = document.getElementById('aqara-attach-chips');
    if (!att.length) { if (box) box.remove(); return; }
    if (!box) { box = document.createElement('div'); box.id = 'aqara-attach-chips'; }
    if (box.parentElement !== card || card.firstElementChild !== box) card.insertBefore(box, card.firstElementChild);
    box.innerHTML = att.map((a, i) => {
      const isImg = /\.(png|jpe?g|webp|gif|heic|svg)$/i.test(a.name);
      return '<div class="chip" data-i="' + i + '" title="' + a.path + '">' +
        (isImg ? '<img data-thumb="' + i + '" src="" alt="">' : '<span class="ph">📄</span>') +
        '<span class="nm">' + a.name + '</span>' +
        '<button class="x" data-del="' + i + '" title="移除">×</button></div>';
    }).join('');
    box.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', (e) => {
      e.preventDefault(); e.stopPropagation();
      att.splice(parseInt(b.getAttribute('data-del'), 10), 1);
      renderAttachChips();
    }));
    if (window.aqaraFiles) {
      box.querySelectorAll('img[data-thumb]').forEach(async (img) => {
        const a = att[parseInt(img.getAttribute('data-thumb'), 10)];
        if (!a) return;
        const d = await window.aqaraFiles.thumb(a.path);
        if (d) img.src = d;
      });
    }
  };

  const sendWithAttachments = () => {
    const ta = document.querySelector('textarea');
    const base = ta ? String(ta.value || '').trim() : '';
    const parts = [];
    if (ext3d) parts.push('[扩展] 3D 建模：按空间智能 3D 建模流程处理（户型图/照片 → 可加载的 3D 空间）');
    if (base) parts.push(base);
    if (att.length) parts.push('[附件] ' + att.length + ' 个\n' + att.map((a, i) => (i + 1) + '. ' + a.name + ' — ' + a.path).join('\n'));
    const text = parts.join('\n\n');
    att = [];
    if (ext3d) { ext3d = false; }
    renderAttachChips(); renderExtChips();
    if (window.aqaraChat) window.aqaraChat.send(text);
  };

  const openLibraryPicker = async () => {
    const m = document.getElementById('aqara-attach-menu');
    if (!m) return;
    m.innerHTML = '<div class="hd">从资料库选择（可多选）</div><div class="lib"><div class="hd">加载中…</div></div><div class="ft"><button data-close>返回</button><button class="p" data-done>完成</button></div>';
    const r = (window.aqaraFiles && window.aqaraFiles.library) ? await window.aqaraFiles.library() : null;
    const files = ((r && r.files) || []).slice(0, 200);
    const lib = m.querySelector('.lib');
    lib.innerHTML = files.length ? files.map((f) => {
      const abs = String(f.abs || f.path || '');
      const sz = typeof f.size === 'number' ? fmtSize2(f.size) : String(f.size || '');
      return '<div class="row" data-abs="' + abs + '" data-name="' + f.name + '" data-size="' + (typeof f.size === 'number' ? f.size : 0) + '">' +
        '<span class="ck"></span><span style="flex:0 0 auto;color:#8b8b90;display:flex">' + (f.kind === 'image' ? ICON.media : ICON.file) + '</span>' +
        '<span class="nm">' + f.name + '</span><span class="sz">' + sz + '</span></div>';
    }).join('') : '<div class="hd">资料库里还没有文件</div>';
    lib.querySelectorAll('.row').forEach((row) => row.addEventListener('click', () => {
      const abs = row.getAttribute('data-abs');
      const picked = att.some((x) => x.path === abs);
      row.querySelector('.ck').textContent = picked ? '' : '✓';
      if (picked) att = att.filter((x) => x.path !== abs);
      else addAttachments([{ path: abs, name: row.getAttribute('data-name'), size: parseInt(row.getAttribute('data-size'), 10) || 0 }]);
      renderAttachChips();
    }));
    m.querySelector('[data-close]').addEventListener('click', () => openAttachMenu());
    m.querySelector('[data-done]').addEventListener('click', () => closeAttachMenu());
  };

  const openAttachMenu = () => {
    closeAttachMenu();
    ensureAttachStyle();
    const btn = document.querySelector('button[aria-label="命令"]') || document.querySelector('[class*="_add"]');
    const r = btn ? btn.getBoundingClientRect() : { left: 300, top: 600 };
    const m = document.createElement('div');
    m.id = 'aqara-attach-menu';
    m.innerHTML = '<div class="hd">添加</div>' +
      '<div class="it" data-act="files"><span>' + ICON.file + '</span><div><div class="tt">添加文件或文件夹</div><div class="ds">添加本地文件，或批量添加文件夹中的文件。</div></div></div>' +
      '<div class="it" data-act="lib"><span>' + ICON.lib + '</span><div><div class="tt">从资料库选择</div><div class="ds">复用已有素材，减少重复上传。</div></div></div>' +
      '<div class="it" data-act="media"><span>' + ICON.media + '</span><div><div class="tt">从本地素材库选择</div><div class="ds">将本机的图片或视频添加为会话附件。</div></div></div>';
    document.body.appendChild(m);
    const mr = m.getBoundingClientRect();
    m.style.left = Math.round(Math.max(8, r.left)) + 'px';
    m.style.top = Math.round(Math.max(8, r.top - mr.height - 8)) + 'px';
    document.addEventListener('mousedown', onDocDown, true);
    document.addEventListener('keydown', onEsc, true);
    m.querySelectorAll('.it').forEach((it) => it.addEventListener('click', async () => {
      const act = it.getAttribute('data-act');
      if (act === 'lib') { openLibraryPicker(); return; }
      const mode = act === 'media' ? 'media' : 'any';
      const res = window.aqaraFiles ? await window.aqaraFiles.pick(mode) : null;
      if (res && res.files && res.files.length) addAttachments(res.files);
      closeAttachMenu();
    }));
  };

  const ensureAttach = () => {
    const ta = document.querySelector('textarea');
    if (!ta) return;
    const card = ta.closest('[class*="card"]');
    if (!card) return;
    if (att.length) renderAttachChips();
    const addBtn = document.querySelector('button[aria-label="命令"]');
    if (addBtn) {
      addBtn.setAttribute('title', '添加文件或调用指令');
      if (addBtn.dataset.aqaraAttach !== '1') {
        addBtn.dataset.aqaraAttach = '1';
        addBtn.addEventListener('click', (e) => {
          e.preventDefault(); e.stopPropagation();
          if (document.getElementById('aqara-attach-menu')) closeAttachMenu();
          else openAttachMenu();
        }, true);
      }
    }
    if (!attachState.wired) {
      attachState.wired = true;
      document.addEventListener('aqara-attach-files', (e) => {
        let list = [];
        try { list = JSON.parse(e.detail || '[]'); } catch (_) {}
        addAttachments(list);
        const img = list.find((x) => /\.(png|jpe?g|webp)$/i.test(x.name || ''));
        if (img) askWhatToDo(img);
      });
      // 发送拦截：有附件时改走「文本 + 附件清单」
      // /space [名称] —— 列出或切换当前项目的 3D 空间
      const trySpaceCommand = (ta) => {
        const raw = String(ta.value || '').trim();
        if (!/^\/space(\s|$)/i.test(raw)) return false;
        const q = raw.replace(/^\/space\s*/i, '').trim();
        try {
          const set = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
          set.call(ta, '');
          ta.dispatchEvent(new Event('input', { bubbles: true }));
        } catch (_) {}
        const api = window.aqaraSpace;
        if (!api) { toast('/space 暂不可用'); return true; }
        // /space rename <新名> —— 重命名当前空间
        const mRename = /^(rename|重命名)\s+(.+)$/i.exec(q);
        if (mRename) {
          const name = mRename[2].trim();
          api.list().then((r) => {
            const active = r && r.ok ? r.spaces.find((x) => x.id === r.activeSpace) : null;
            if (!active) { toast('当前没有激活的空间'); return; }
            return api.rename({ id: active.id, name }).then((x) => {
              toast(x && x.ok ? ('已重命名为「' + x.space.name + '」') : ('重命名失败：' + ((x && x.reason) || '未知')));
            });
          });
          return true;
        }
        // /space delete|rm —— 删除当前空间（二次确认）
        if (/^(delete|rm|删除)$/i.test(q)) {
          api.list().then(async (r) => {
            const active = r && r.ok ? r.spaces.find((x) => x.id === r.activeSpace) : null;
            if (!active) { toast('当前没有激活的空间'); return; }
            let ok = true;
            try { ok = window.confirm('从清单移除空间「' + active.name + '」？（模型文件保留在资料库，可恢复）'); } catch (_) {}
            if (!ok) { toast('已取消'); return; }
            const x = await api.remove({ id: active.id });
            toast(x && x.ok ? ('已移除「' + x.removed.name + '」') : ('删除失败：' + ((x && x.reason) || '未知')));
          });
          return true;
        }
        if (!q) {
          api.list().then((r) => {
            if (!r || !r.ok) { toast('读取空间失败：' + ((r && r.reason) || '未知')); return; }
            const list = r.spaces || [];
            if (!list.length) { toast('当前项目还没有空间（先粘贴户型图或导入模型）'); return; }
            const cur = (list.find((x) => x.id === r.activeSpace) || {}).name || '';
            toast('空间（' + list.length + '）：' + list.map((x) => (x.name === cur ? '✓' + x.name : x.name)).join(' / ').slice(0, 70));
          });
          return true;
        }
        api.switchTo(q).then((r) => {
          if (r && r.ok) toast('已切换到「' + r.space.name + '」');
          else toast('切换失败：' + ((r && r.reason) || '未知') + (r && r.spaces ? '（可选：' + r.spaces.join(' / ') + '）' : ''));
        });
        return true;
      };

      const tryPlanFallback = (ta) => {
        if (!pendingPlan || Date.now() - pendingPlan.ts > 10 * 60 * 1000) return false;
        if (!matchPlanWord(ta.value)) return false;
        const plan = pendingPlan; pendingPlan = null;
        try {
          const set = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
          set.call(ta, '');
          ta.dispatchEvent(new Event('input', { bubbles: true }));
        } catch (_) {}
        // 顺手把 Agent 挂起的「选择卡」跳掉，避免它一直等答案（卡片可能稍后才渲染，重试两次）
        const skipQuestion = () => {
          try {
            const skip = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '跳过本题');
            if (skip) { skip.click(); return true; }
          } catch (_) {}
          return false;
        };
        skipQuestion();
        setTimeout(skipQuestion, 1200);
        setTimeout(skipQuestion, 3000);
        toast('📐 按「矢量化」处理，正在识别…');
        window.aqaraFiles.floorplanAuto(plan.path).then((r) => {
          if (r && r.ok) toast('📐 已生成 2D 户型：房间 ' + (r.rooms || 0) + ' · 墙 ' + (r.walls || 0) + (r.estimated ? '（比例待校准）' : ''));
          else toast('识别失败：' + ((r && r.reason) || '未知'));
        });
        return true;
      };
      document.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
        if (!e.target || e.target.tagName !== 'TEXTAREA') return;
        if (trySpaceCommand(e.target)) { e.preventDefault(); e.stopPropagation(); return; }
        if (tryPlanFallback(e.target)) { e.preventDefault(); e.stopPropagation(); return; }
        if (!att.length && !ext3d) return;
        e.preventDefault(); e.stopPropagation();
        sendWithAttachments();
      }, true);
      document.addEventListener('click', (e) => {
        const b = e.target && e.target.closest ? e.target.closest('button[aria-label]') : null;
        if (!b || !String(b.getAttribute('aria-label') || '').includes('发送') || b.disabled) return;
        const ta2 = document.querySelector('textarea');
        if (ta2 && trySpaceCommand(ta2)) { e.preventDefault(); e.stopPropagation(); return; }
        if (ta2 && tryPlanFallback(ta2)) { e.preventDefault(); e.stopPropagation(); return; }
        if (!att.length && !ext3d) return;
        e.preventDefault(); e.stopPropagation();
        sendWithAttachments();
      }, true);
    }
  };

  // ---------- 输入框「连接器」按钮 + 菜单（点击跳到连接器详情） ----------
  const ensureConnStyle = () => {
    if (document.getElementById('aqara-conn-style')) return;
    const st = document.createElement('style');
    st.id = 'aqara-conn-style';
    st.textContent = [
      '#aqara-conn-btn{display:flex;align-items:center;justify-content:center;width:32px;height:32px;border-radius:10px;border:0;background:transparent;cursor:pointer;color:#3c4043;padding:0;flex:none;transition:background .15s;}',
      '#aqara-conn-btn:hover{background:#f1f3f4;}',
      '#aqara-conn-btn.on{background:#eceff3;}',
      'html:not(.aqara-light) #aqara-conn-btn{color:#e6e6e6;}',
      'html:not(.aqara-light) #aqara-conn-btn:hover{background:#2a2a2d;}',
      'html:not(.aqara-light) #aqara-conn-btn.on{background:#2f2f33;}',
      '#aqara-conn-menu{position:fixed;z-index:2147482000;width:344px;background:#fff;border:1px solid #ececec;border-radius:14px;box-shadow:0 16px 44px rgba(0,0,0,.14);padding:8px;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;max-height:60vh;overflow:auto;}',
      'html:not(.aqara-light) #aqara-conn-menu{background:#1c1c1e;border-color:#303032;box-shadow:0 16px 44px rgba(0,0,0,.6);}',
      '#aqara-conn-menu .hd{font-size:11.5px;color:#8d8d92;padding:6px 10px 8px;letter-spacing:.02em;}',
      '#aqara-conn-menu .it{display:flex;align-items:center;gap:10px;padding:9px 10px;border-radius:10px;cursor:pointer;}',
      '#aqara-conn-menu .it:hover{background:#f5f5f7;}',
      'html:not(.aqara-light) #aqara-conn-menu .it:hover{background:#26262a;}',
      '#aqara-conn-menu .ic{width:26px;height:26px;border-radius:7px;background:#f1f2f4;color:#2b2b2f;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:700;flex:none;}',
      'html:not(.aqara-light) #aqara-conn-menu .ic{background:#2b2b2f;color:#e8e8ec;}',
      '#aqara-conn-menu .nm{flex:1;min-width:0;font-size:13.5px;color:#1f1f22;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
      'html:not(.aqara-light) #aqara-conn-menu .nm{color:#ededf0;}',
      '#aqara-conn-menu .stt{font-size:11.5px;color:#9a9aa0;flex:none;}',
      '#aqara-conn-menu .stt.on{color:#2f7d4f;}',
      '#aqara-conn-menu .ft{margin-top:4px;border-top:1px solid #f0f0f2;padding:8px 10px 4px;font-size:12px;color:#6b6b70;cursor:pointer;}',
      'html:not(.aqara-light) #aqara-conn-menu .ft{border-color:#2a2a2c;color:#a6a6ac;}',
      '#aqara-conn-menu .ft:hover{color:#141414;}',
    ].join('\n');
    document.head.appendChild(st);
  };

  const closeConnMenu = () => {
    const m = document.getElementById('aqara-conn-menu');
    if (m) m.remove();
    const b = document.getElementById('aqara-conn-btn');
    if (b) b.classList.remove('on');
    document.removeEventListener('mousedown', onConnDocDown, true);
    document.removeEventListener('keydown', onConnEsc, true);
  };
  const onConnDocDown = (e) => { const m = document.getElementById('aqara-conn-menu'); if (m && !m.contains(e.target) && !e.target.closest('#aqara-conn-btn')) closeConnMenu(); };
  const onConnEsc = (e) => { if (e.key === 'Escape') closeConnMenu(); };

  const openConnMenu = async () => {
    ensureConnStyle();
    if (document.getElementById('aqara-conn-menu')) { closeConnMenu(); return; }
    const btn = document.getElementById('aqara-conn-btn');
    const r = btn.getBoundingClientRect();
    const m = document.createElement('div');
    m.id = 'aqara-conn-menu';
    m.innerHTML = '<div class="hd">连接器</div><div class="hd" style="padding:2px 10px 8px">加载中…</div>';
    document.body.appendChild(m);
    const mr = m.getBoundingClientRect();
    m.style.left = Math.round(Math.max(8, Math.min(r.left, window.innerWidth - mr.width - 12))) + 'px';
    m.style.top = Math.round(Math.max(8, r.top - mr.height - 8)) + 'px';
    document.addEventListener('mousedown', onConnDocDown, true);
    document.addEventListener('keydown', onConnEsc, true);
    btn.classList.add('on');

    const res = (window.aqaraNav && window.aqaraNav.listConnectors) ? await window.aqaraNav.listConnectors() : null;
    const items = (res && res.items) || [];
    m.innerHTML = '<div class="hd">连接器</div>' + (items.length ? items.map((it) => {
      const initials = it.id === 'studio' ? 'St' : it.id === 'blender' ? 'Bl' : it.id === 'aqara-cloud' ? 'Aq' : String(it.name || '?').slice(0, 2);
      return '<div class="it" data-key="' + it.id + '"><span class="ic">' + initials + '</span><span class="nm">' + it.name + '</span><span class="stt' + (it.status === 'on' ? ' on' : '') + '">' + it.statusText + '</span></div>';
    }).join('') : '<div class="hd">还没有连接器</div>') +
      '<div class="ft" data-all="1">查看全部连接器 →</div>';
    m.querySelectorAll('.it').forEach((it) => it.addEventListener('click', () => {
      const key = it.getAttribute('data-key');
      closeConnMenu();
      if (window.aqaraNav && window.aqaraNav.openConnector) window.aqaraNav.openConnector(key);
    }));
    const all = m.querySelector('.ft');
    if (all) all.addEventListener('click', () => {
      closeConnMenu();
      if (window.aqaraNav && window.aqaraNav.open) window.aqaraNav.open('partners');
    });
    const mr2 = m.getBoundingClientRect();
    m.style.top = Math.round(Math.max(8, r.top - mr2.height - 8)) + 'px';
  };

  const ensureConnector = () => {
    ensureConnStyle();
    const addBtn = document.querySelector('button[aria-label="命令"]');
    if (!addBtn || !addBtn.parentElement) return;
    let btn = document.getElementById('aqara-conn-btn');
    if (!btn) {
      btn = document.createElement('button');
      btn.id = 'aqara-conn-btn';
      btn.type = 'button';
      btn.title = '连接器';
      btn.setAttribute('aria-label', '连接器');
      btn.innerHTML = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M9 2v6"/><path d="M15 2v6"/><path d="M6 8h12v4a6 6 0 0 1-12 0V8Z"/><path d="M12 18v4"/></svg>';
      btn.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); openConnMenu(); }, true);
    }
    if (btn.previousElementSibling !== addBtn) addBtn.parentElement.insertBefore(btn, addBtn.nextSibling);
  };

  // ---------- 访问模式（权限）菜单：中文化与 ArkWork 风格 ----------
  const PERM_META = [
    { label: '只读', desc: '仅可读取文件与资料，不产生任何修改。' },
    { label: '请求批准', desc: '工作区内可修改，额外操作请求确认。' },
    { label: '完全权限', desc: '允许更广泛的本地操作，请谨慎使用。', danger: true },
  ];
  const EN_TO_CN = { 'Read Only': '只读', 'Workspace Write': '请求批准', 'Full access': '完全权限' };
  const ensurePermStyle = () => {
    if (document.getElementById('aqara-perm-style')) return;
    const st = document.createElement('style');
    st.id = 'aqara-perm-style';
    st.textContent = [
      '.ap-item{flex-wrap:wrap!important;align-items:flex-start!important;row-gap:2px;padding:10px 12px!important;}',
      '.ap-item .ap-l{flex:1 1 auto;font-size:13.5px;font-weight:600;line-height:1.4;color:#141414;}',
      'html:not(.aqara-light) .ap-item .ap-l{color:#f0f0f2;}',
      '.ap-item .ap-d{flex:1 0 100%;font-size:11.5px;line-height:1.5;color:#8d8d92;margin-left:26px;}',
      'html:not(.aqara-light) .ap-item .ap-d{color:#9a9aa2;}',
      '.ap-item.ap-danger .ap-l,.ap-item.ap-danger .ap-d{color:#d93025;}',
      'html:not(.aqara-light) .ap-item.ap-danger .ap-l,html:not(.aqara-light) .ap-item.ap-danger .ap-d{color:#ff6b5e;}',
      '.ap-item.ap-danger .ap-d{margin-top:2px;}',
      '.ap-item{position:relative;}',
      '.ap-item > svg{position:absolute;right:12px;top:12px;}',
      '[class*="_list_"]{min-width:428px!important;width:428px!important;overflow-x:hidden!important;}',
      '[class*="_list_"]::-webkit-scrollbar{width:0;height:0;}',
      '[class*="_scrollable_"]{overflow-x:hidden!important;}',
      '[class*="_scrollable_"]::-webkit-scrollbar{width:0;height:0;}',
      '.ap-item .ap-l{padding-right:26px;}',
    ].join('\n');
    document.head.appendChild(st);
  };

  const localizePerm = () => {
    const trigger = document.querySelector('button[aria-label^="访问模式"]');
    if (trigger) {
      const en = Object.keys(EN_TO_CN).find((k) => (trigger.textContent || '').includes(k));
      if (en) {
        const cnLabel = EN_TO_CN[en];
        const walk = (node) => {
          node.childNodes.forEach((n) => {
            if (n.nodeType === 3 && n.textContent.trim()) n.textContent = n.textContent.replace(en, cnLabel);
            else if (n.nodeType === 1) walk(n);
          });
        };
        walk(trigger);
        trigger.setAttribute('aria-label', '访问模式，当前：' + cnLabel);
        trigger.setAttribute('title', '访问模式');
      }
    }
    const items = [...document.querySelectorAll('button[role="menuitem"]')].filter((b) => /Read Only|Workspace Write|Full access|只读|请求批准|完全权限/.test(b.textContent || ''));
    if (items.length < 2) return;
    ensurePermStyle();
    items.forEach((b, i) => {
      const meta = PERM_META[i]; if (!meta) return;
      if (b.dataset.ap) return;
      b.dataset.ap = '1';
      b.classList.add('ap-item');
      if (meta.danger) b.classList.add('ap-danger');
      // 清掉原始纯文本标签，换成结构化标题 + 说明
      b.childNodes.forEach((n) => { if (n.nodeType === 3 && n.textContent.trim()) n.textContent = ''; });
      const t = document.createElement('span'); t.className = 'ap-l'; t.textContent = meta.label;
      const d = document.createElement('span'); d.className = 'ap-d'; d.textContent = meta.desc;
      const icon = b.querySelector('span');
      if (icon) { icon.after(t, d); } else { b.prepend(t, d); }
      // 隐藏原来的英文标签（可能在文本节点或子元素里）
      const EN = ['Read Only', 'Workspace Write', 'Full access'];
      b.querySelectorAll('*').forEach((el) => {
        if (el.classList.contains('ap-l') || el.classList.contains('ap-d')) return;
        if (EN.includes((el.textContent || '').trim())) el.style.display = 'none';
      });
    });
  };

  const toast = (msg) => {
    try {
      let t = document.getElementById('aqara-toast');
      if (!t) {
        t = document.createElement('div');
        t.id = 'aqara-toast';
        t.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);bottom:150px;z-index:2147483000;background:#141414;color:#fff;font-size:12.5px;padding:8px 14px;border-radius:9px;opacity:0;transition:opacity .18s;pointer-events:none;font-family:-apple-system,"PingFang SC",sans-serif;';
        document.body.appendChild(t);
      }
      t.textContent = msg; t.style.opacity = '1';
      clearTimeout(t.__h); t.__h = setTimeout(() => { t.style.opacity = '0'; }, 1800);
    } catch (_) {}
  };

  // ---------- 拓展应用（▦）：当前只落地「3D 建模」 ----------
  let ext3d = false;
  const EXT_ICON = {
    cube: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 20 7.5v9L12 21 4 16.5v-9L12 3Z"/><path d="M4 7.5 12 12l8-4.5"/><path d="M12 12v9"/></svg>',
  };
  // 只保留空间业务相关的扩展（截图/以图找图/AI 放大/AI 橡皮擦属于 ArkWork 的设计类业务，不做）
  const EXT_ITEMS = [
    { key: 'model3d', icon: 'cube', name: '3D 建模', desc: '用户型图 / 照片快速搭建可加载的 3D 空间', ready: true },
  ];

  const ensureExtStyle = () => {
    if (document.getElementById('aqara-ext-style')) return;
    const st = document.createElement('style');
    st.id = 'aqara-ext-style';
    st.textContent = [
      '#aqara-ext-btn{display:flex;align-items:center;justify-content:center;width:32px;height:32px;border-radius:10px;border:0;background:transparent;cursor:pointer;color:#3c4043;padding:0;flex:none;transition:background .15s;}',
      '#aqara-ext-btn:hover{background:#f1f3f4;}',
      '#aqara-ext-btn.on{background:#eceff3;}',
      'html:not(.aqara-light) #aqara-ext-btn{color:#e6e6e6;}',
      'html:not(.aqara-light) #aqara-ext-btn:hover{background:#2a2a2d;}',
      '#aqara-ext-menu{position:fixed;z-index:2147482000;width:560px;background:#fff;border:1px solid #ececec;border-radius:16px;box-shadow:0 18px 48px rgba(0,0,0,.14);padding:10px;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;}',
      'html:not(.aqara-light) #aqara-ext-menu{background:#1c1c1e;border-color:#303032;box-shadow:0 18px 48px rgba(0,0,0,.6);}',
      '#aqara-ext-menu .hd{font-size:12px;color:#8d8d92;padding:8px 12px 10px;letter-spacing:.02em;}',
      '#aqara-ext-menu .it{display:flex;align-items:center;gap:12px;padding:13px 12px;border-radius:12px;cursor:pointer;}',
      '#aqara-ext-menu .it:hover{background:#f4f5f7;}',
      'html:not(.aqara-light) #aqara-ext-menu .it:hover{background:#26262a;}',
      '#aqara-ext-menu .it.disabled{opacity:.55;cursor:default;}',
      '#aqara-ext-menu .it.disabled:hover{background:transparent;}',
      '#aqara-ext-menu .ic{width:20px;height:20px;flex:none;display:flex;align-items:center;justify-content:center;color:#3c4043;}',
      'html:not(.aqara-light) #aqara-ext-menu .ic{color:#e4e4e8;}',
      '#aqara-ext-menu .nm{font-size:14px;color:#141414;font-weight:600;flex:none;}',
      'html:not(.aqara-light) #aqara-ext-menu .nm{color:#f0f0f2;}',
      '#aqara-ext-menu .ds{font-size:12.5px;color:#9a9aa0;flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
      '#aqara-ext-menu .soon{font-size:11px;color:#b4b4ba;flex:none;}',
      '#aqara-ext-chips{display:flex;flex-wrap:wrap;gap:7px;padding:2px 0 8px;}',
      '#aqara-ext-chips .echip{display:flex;align-items:center;gap:6px;padding:5px 8px;border-radius:9px;background:#f2f2f4;border:1px solid #e6e6e8;font-size:12px;color:#2a2a2e;}',
      'html:not(.aqara-light) #aqara-ext-chips .echip{background:#26262a;border-color:#37373b;color:#e8e8ec;}',
      '#aqara-ext-chips .echip .x{border:0;background:transparent;color:#9a9aa0;cursor:pointer;font-size:13px;line-height:1;}',
    ].join('\n');
    document.head.appendChild(st);
  };

  const closeExtMenu = () => {
    const m = document.getElementById('aqara-ext-menu');
    if (m) m.remove();
    const b = document.getElementById('aqara-ext-btn');
    if (b) b.classList.remove('on');
    document.removeEventListener('mousedown', onExtDocDown, true);
    document.removeEventListener('keydown', onExtEsc, true);
  };
  const onExtDocDown = (e) => { const m = document.getElementById('aqara-ext-menu'); if (m && !m.contains(e.target) && !e.target.closest('#aqara-ext-btn')) closeExtMenu(); };
  const onExtEsc = (e) => { if (e.key === 'Escape') closeExtMenu(); };

  const renderExtChips = () => {
    const ta = document.querySelector('textarea');
    if (!ta) return;
    const card = ta.closest('[class*="card"]');
    if (!card) return;
    let box = document.getElementById('aqara-ext-chips');
    if (!ext3d) { if (box) box.remove(); return; }
    if (!box) { box = document.createElement('div'); box.id = 'aqara-ext-chips'; }
    const first = card.querySelector('#aqara-attach-chips') || card.firstElementChild;
    if (box.parentElement !== card || box.nextElementSibling !== first) card.insertBefore(box, first);
    if (!box.dataset.on) {
      box.dataset.on = '1';
      box.innerHTML = '<div class="echip"><span style="display:flex">' + EXT_ICON.cube + '</span><span>3D 建模</span><button class="x" title="移除">×</button></div>';
      box.querySelector('.x').addEventListener('click', () => { ext3d = false; renderExtChips(); });
    }
  };

  const openExtMenu = () => {
    ensureExtStyle();
    if (document.getElementById('aqara-ext-menu')) { closeExtMenu(); return; }
    const btn = document.getElementById('aqara-ext-btn');
    const r = btn.getBoundingClientRect();
    const m = document.createElement('div');
    m.id = 'aqara-ext-menu';
    m.innerHTML = '<div class="hd">拓展应用</div>' + EXT_ITEMS.map((it) => (
      '<div class="it' + (it.ready ? '' : ' disabled') + '" data-key="' + it.key + '">' +
      '<span class="ic">' + EXT_ICON[it.icon] + '</span><span class="nm">' + it.name + '</span>' +
      '<span class="ds">' + it.desc + '</span>' + (it.ready ? '' : '<span class="soon">即将上线</span>') + '</div>'
    )).join('');
    document.body.appendChild(m);
    const mr = m.getBoundingClientRect();
    m.style.left = Math.round(Math.max(8, Math.min(r.left - 90, window.innerWidth - mr.width - 12))) + 'px';
    m.style.top = Math.round(Math.max(8, r.top - mr.height - 10)) + 'px';
    document.addEventListener('mousedown', onExtDocDown, true);
    document.addEventListener('keydown', onExtEsc, true);
    btn.classList.add('on');
    m.querySelectorAll('.it').forEach((it) => it.addEventListener('click', () => {
      const key = it.getAttribute('data-key');
      if (key !== 'model3d') { toast(it.querySelector('.nm').textContent + ' · 即将上线'); return; }
      ext3d = true; renderExtChips(); closeExtMenu();
    }));
  };

  // 粘贴户型图后的自动识别结果提示
  document.addEventListener('aqara-floorplan-auto', (e) => {
    try {
      const d = JSON.parse(e.detail || '{}');
      if (d && d.ok) toast('📐 已识别户型图：房间 ' + (d.rooms || 0) + ' · 墙 ' + (d.walls || 0) + '，右侧已生成 2D 户型' + (d.estimated ? '（比例待校准）' : ''));
      else toast('户型图识别失败：' + ((d && d.reason) || '未知'));
    } catch (_) {}
  });

  // ---------- 粘贴户型图：交给 Agent 用内置「ask_user_question」卡片询问要做什么 ----------
  let pendingPlan = null;   // { path, name, ts } 最近一次粘贴的户型图，用于关键词兜底
  const PLAN_WORDS = ['矢量化', '户型图矢量化', '2d', '2d户型图', '生成2d', 'a', '做2d', '只要2d', '走矢量化', '识别户型图'];
  const matchPlanWord = (text) => {
    const t = String(text || '').trim().toLowerCase().replace(/\s+/g, '');
    if (!t || t.length > 12) return false;
    return PLAN_WORDS.some((w) => t === w || (w.length > 2 && (t === w + '吧' || t === w + '。' || t === w + '！')));
  };

  const askWhatToDo = (file) => {
    pendingPlan = { path: file.path, name: file.name, ts: Date.now() };
    const say = '我刚粘贴了一张户型图（' + (file.name || 'floorplan.png') + '，本地路径：' + file.path + '）。\n' +
      '请**用 ask_user_question 工具**让我选择接下来做什么（不要自己替我决定）：\n' +
      'A. 只做户型图矢量化：识别墙体 / 门窗 / 房间，生成 2D 户型图与图谱（较快）\n' +
      'B. 做 3D 数字孪生：按这张图搭可加载的 3D 空间（较慢）\n' +
      '我选完之后：选 A 就调用 mcp__floorplan__vectorize_floorplan（image_path 用上面的路径）；选 B 就走 3D 建模流程。\n' +
      '注意：如果我直接回复「矢量化 / 2D / A / 生成 2D 户型图」这类词，就视为选了 A，请**立刻调用工具**，不要再追问；如果我回复「3D / 建模 / B」，直接进入 3D 建模流程。';
    if (window.aqaraChat) window.aqaraChat.send(say);
  };

  const ensureExt = () => {
    ensureExtStyle();
    const perm = document.querySelector('button[aria-label^="访问模式"]');
    if (!perm || !perm.parentElement) return;
    let btn = document.getElementById('aqara-ext-btn');
    if (!btn) {
      btn = document.createElement('button');
      btn.id = 'aqara-ext-btn';
      btn.type = 'button';
      btn.title = '拓展应用';
      btn.setAttribute('aria-label', '拓展应用');
      btn.innerHTML = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="3.5" y="3.5" width="7" height="7" rx="1.6"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.6"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.6"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.6"/></svg>';
      btn.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); openExtMenu(); }, true);
    }
    if (btn.previousElementSibling !== perm) perm.parentElement.insertBefore(btn, perm.nextSibling);
    if (ext3d) renderExtChips();
  };

  // ---------- 设置里的「记忆」页 ----------
  const MEM_STYLE = 'aqara-mem-style';
  const ensureMemStyle = () => {
    if (document.getElementById(MEM_STYLE)) return;
    const st = document.createElement('style');
    st.id = MEM_STYLE;
    st.textContent = [
      '#aqara-mem-mask{position:fixed;inset:0;z-index:2147482600;background:rgba(20,20,24,.35);display:flex;align-items:center;justify-content:center;}',
      '#aqara-mem-box{width:min(860px,92vw);max-height:86vh;background:#fff;border-radius:14px;box-shadow:0 24px 60px rgba(0,0,0,.26);display:flex;flex-direction:column;overflow:hidden;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;}',
      'html:not(.aqara-light) #aqara-mem-box{background:#1c1c1e;}',
      '#aqara-mem-box .hd{display:flex;align-items:center;gap:10px;padding:14px 18px;border-bottom:1px solid #eee;font-size:14px;font-weight:700;color:#141414;}',
      'html:not(.aqara-light) #aqara-mem-box .hd{color:#f0f0f2;border-color:#2c2c2f;}',
      '#aqara-mem-box .hd .sub{font-size:11.5px;font-weight:400;color:#8d8d92;}',
      '#aqara-mem-box .hd .x{margin-left:auto;border:0;background:transparent;color:#9a9aa0;font-size:16px;cursor:pointer;}',
      '#aqara-mem-box .bd{padding:16px 18px;overflow:auto;}',
      '#aqara-mem-box .sec{font-size:11px;letter-spacing:.1em;color:#8d8d92;margin:16px 0 8px;font-family:ui-monospace,Menlo,monospace;}',
      '#aqara-mem-box .sec:first-child{margin-top:0;}',
      '#aqara-mem-box .flag{display:flex;align-items:center;gap:12px;padding:11px 13px;border:1px solid #e8e8ea;border-radius:9px;margin-bottom:8px;}',
      'html:not(.aqara-light) #aqara-mem-box .flag{border-color:#333336;}',
      '#aqara-mem-box .flag .t{font-size:12.5px;font-weight:600;color:#141414;}',
      'html:not(.aqara-light) #aqara-mem-box .flag .t{color:#f0f0f2;}',
      '#aqara-mem-box .flag .d{font-size:11px;color:#8d8d92;margin-top:3px;line-height:1.5;}',
      '#aqara-mem-box .flag .tx{flex:1;min-width:0;}',
      '#aqara-mem-box .sw{width:40px;height:22px;border-radius:99px;background:#e3e3e6;position:relative;cursor:pointer;flex:none;transition:background .15s;}',
      '#aqara-mem-box .sw::after{content:"";position:absolute;top:2px;left:2px;width:18px;height:18px;border-radius:50%;background:#fff;transition:left .15s;}',
      '#aqara-mem-box .sw.on{background:#141414;}',
      '#aqara-mem-box .sw.on::after{left:20px;}',
      'html:not(.aqara-light) #aqara-mem-box .sw{background:#3a3a3d;}',
      'html:not(.aqara-light) #aqara-mem-box .sw.on{background:#f0f0f2;}',
      'html:not(.aqara-light) #aqara-mem-box .sw.on::after{background:#141414;}',
      '#aqara-mem-box .card{border:1px solid #e8e8ea;border-radius:9px;padding:12px 13px;}',
      'html:not(.aqara-light) #aqara-mem-box .card{border-color:#333336;}',
      '#aqara-mem-box .sum{font-size:11.5px;color:#5f5f66;white-space:pre-wrap;line-height:1.65;max-height:150px;overflow:auto;font-family:ui-monospace,Menlo,monospace;}',
      'html:not(.aqara-light) #aqara-mem-box .sum{color:#b9b9c0;}',
      '#aqara-mem-box .acts{display:flex;gap:8px;margin-top:10px;}',
      '#aqara-mem-box .btn{font-size:11.5px;padding:6px 11px;border:1px solid #e2e2e4;background:#fff;color:#141414;border-radius:7px;cursor:pointer;}',
      'html:not(.aqara-light) #aqara-mem-box .btn{background:#26262a;border-color:#3a3a3d;color:#ededf0;}',
      '#aqara-mem-box .btn:hover{background:#f6f6f8;}',
      '#aqara-mem-box .item{display:flex;align-items:flex-start;gap:9px;padding:8px 10px;border:1px solid #ececee;border-radius:8px;margin-bottom:6px;}',
      'html:not(.aqara-light) #aqara-mem-box .item{border-color:#333336;}',
      '#aqara-mem-box .item .bg{font-size:10px;padding:2px 7px;border-radius:99px;background:#f2f2f4;color:#6b6b72;flex:none;}',
      'html:not(.aqara-light) #aqara-mem-box .item .bg{background:#2c2c30;color:#a8a8b0;}',
      '#aqara-mem-box .item .tx{flex:1;min-width:0;font-size:12px;line-height:1.55;color:#141414;}',
      'html:not(.aqara-light) #aqara-mem-box .item .tx{color:#eaeaee;}',
      '#aqara-mem-box .item .rm{border:0;background:transparent;color:#9a9aa0;cursor:pointer;font-size:13px;}',
      '#aqara-mem-box .add{display:flex;gap:8px;margin-top:10px;}',
      '#aqara-mem-box .add input{flex:1;border:1px solid #e2e2e4;border-radius:8px;padding:8px 10px;font-size:12px;background:#fff;color:#141414;outline:none;}',
      'html:not(.aqara-light) #aqara-mem-box .add input{background:#26262a;border-color:#3a3a3d;color:#ededf0;}',
      '#aqara-mem-box .danger{display:flex;align-items:center;gap:12px;margin-top:16px;padding:11px 13px;border:1px solid #f0c4c0;border-radius:9px;}',
      '#aqara-mem-box .danger .btn{color:#d93025;border-color:#f0c4c0;margin-left:auto;}',
      // 内嵌页样式
      '#aqara-mem-page .mem-h{font-size:15px;font-weight:700;color:#141414;margin-bottom:6px;display:flex;align-items:center;gap:10px;}',
      'html:not(.aqara-light) #aqara-mem-page .mem-h{color:#f0f0f2;}',
      '#aqara-mem-page .mem-sub{font-size:11.5px;font-weight:400;color:#8d8d92;}',
      '#aqara-mem-page .mem-sec{font-size:11px;letter-spacing:.1em;color:#8d8d92;margin:18px 0 8px;font-family:ui-monospace,Menlo,monospace;}',
      '#aqara-mem-page .mem-flag{display:flex;align-items:center;gap:12px;padding:12px 14px;border:1px solid #e8e8ea;border-radius:10px;margin-bottom:8px;}',
      'html:not(.aqara-light) #aqara-mem-page .mem-flag{border-color:#333336;}',
      '#aqara-mem-page .mem-flag .tx{flex:1;min-width:0;}',
      '#aqara-mem-page .mem-flag .t{font-size:12.5px;font-weight:600;color:#141414;}',
      'html:not(.aqara-light) #aqara-mem-page .mem-flag .t{color:#f0f0f2;}',
      '#aqara-mem-page .mem-flag .d{font-size:11px;color:#8d8d92;margin-top:3px;line-height:1.5;}',
      '#aqara-mem-page .mem-sw{width:40px;height:22px;border-radius:99px;background:#e3e3e6;position:relative;cursor:pointer;flex:none;transition:background .15s;}',
      '#aqara-mem-page .mem-sw::after{content:"";position:absolute;top:2px;left:2px;width:18px;height:18px;border-radius:50%;background:#fff;transition:left .15s;}',
      '#aqara-mem-page .mem-sw.on{background:#141414;}',
      '#aqara-mem-page .mem-sw.on::after{left:20px;}',
      'html:not(.aqara-light) #aqara-mem-page .mem-sw{background:#3a3a3d;}',
      'html:not(.aqara-light) #aqara-mem-page .mem-sw.on{background:#f0f0f2;}',
      'html:not(.aqara-light) #aqara-mem-page .mem-sw.on::after{background:#141414;}',
      '#aqara-mem-page .mem-card{border:1px solid #e8e8ea;border-radius:10px;padding:12px 14px;}',
      'html:not(.aqara-light) #aqara-mem-page .mem-card{border-color:#333336;}',
      '#aqara-mem-page .mem-sum{font-size:11.5px;color:#5f5f66;white-space:pre-wrap;line-height:1.65;max-height:170px;overflow:auto;font-family:ui-monospace,Menlo,monospace;}',
      'html:not(.aqara-light) #aqara-mem-page .mem-sum{color:#b9b9c0;}',
      '#aqara-mem-page .mem-acts{display:flex;gap:8px;margin-top:10px;}',
      '#aqara-mem-page .mem-btn{font-size:11.5px;padding:6px 11px;border:1px solid #e2e2e4;background:#fff;color:#141414;border-radius:7px;cursor:pointer;}',
      'html:not(.aqara-light) #aqara-mem-page .mem-btn{background:#26262a;border-color:#3a3a3d;color:#ededf0;}',
      '#aqara-mem-page .mem-btn:hover{background:#f6f6f8;}',
      '#aqara-mem-page .mem-btn.danger{color:#d93025;border-color:#f0c4c0;}',
      '#aqara-mem-page .mem-item{display:flex;align-items:flex-start;gap:9px;padding:9px 11px;border:1px solid #ececee;border-radius:9px;margin-bottom:6px;}',
      'html:not(.aqara-light) #aqara-mem-page .mem-item{border-color:#333336;}',
      '#aqara-mem-page .mem-bg{font-size:10px;padding:2px 7px;border-radius:99px;background:#f2f2f4;color:#6b6b72;flex:none;}',
      'html:not(.aqara-light) #aqara-mem-page .mem-bg{background:#2c2c30;color:#a8a8b0;}',
      '#aqara-mem-page .mem-item .tx{flex:1;min-width:0;font-size:12px;line-height:1.55;color:#141414;}',
      'html:not(.aqara-light) #aqara-mem-page .mem-item .tx{color:#eaeaee;}',
      '#aqara-mem-page .mem-item .rm{border:0;background:transparent;color:#9a9aa0;cursor:pointer;font-size:13px;}',
      '#aqara-mem-page .mem-add{display:flex;gap:8px;margin-top:10px;}',
      '#aqara-mem-page .mem-add input{flex:1;border:1px solid #e2e2e4;border-radius:8px;padding:8px 10px;font-size:12px;background:#fff;color:#141414;outline:none;}',
      'html:not(.aqara-light) #aqara-mem-page .mem-add input{background:#26262a;border-color:#3a3a3d;color:#ededf0;}',
      '#aqara-mem-page .mem-danger{display:flex;align-items:center;gap:12px;margin-top:18px;padding:12px 14px;border:1px solid #f0c4c0;border-radius:10px;}',
      '#aqara-mem-page .mem-danger .t{font-size:12.5px;font-weight:600;color:#141414;}',
      'html:not(.aqara-light) #aqara-mem-page .mem-danger .t{color:#f0f0f2;}',
      '#aqara-mem-page .mem-danger .d{font-size:11px;color:#8d8d92;margin-top:3px;}',
      '#aqara-mem-page .mem-danger .mem-btn{margin-left:auto;}',
    ].join('\n');
    document.head.appendChild(st);
  };

  const MEM_TYPE = { preference: '偏好', fact: '事实', pattern: '习惯', decision: '决策' };

  const memHtml = (data) => {
    const flags = data.flags || {};
    const items = data.items || [];
    const defs = [
      { k: 'read', t: '读取记忆', d: '新对话开始时把本项目的记忆摘要读给模型。' },
      { k: 'write', t: '自动生成记忆', d: '每轮对话结束后空闲约 20 秒，自动让 Agent 提炼一次值得记住的内容。' },
      { k: 'consolidate', t: '记忆巩固', d: '添加记忆时自动去重、合并重复项。' },
    ];
    return '<div class="mem-h">记忆<span class="mem-sub">按项目隔离 · 记忆会随项目一起切换</span></div>' +
      '<div class="mem-sec">设置</div>' +
      defs.map((f) => '<div class="mem-flag"><div class="tx"><div class="t">' + f.t + '</div><div class="d">' + f.d + '</div></div><span class="mem-sw' + (flags[f.k] ? ' on' : '') + '" data-k="' + f.k + '"></span></div>').join('') +
      '<div class="mem-sec">记忆摘要</div><div class="mem-card"><div class="mem-sum" data-role="sum"></div><div class="mem-acts">' +
      '<button class="mem-btn" data-act="refresh">刷新</button><button class="mem-btn" data-act="consolidate">整理去重</button><button class="mem-btn" data-act="distill">从本次会话提炼</button></div></div>' +
      '<div class="mem-sec">记忆条目 · ' + items.length + ' 条</div><div data-role="list"></div>' +
      '<div class="mem-add"><input data-role="input" placeholder="手动添加一条记忆，例如：客厅主灯常用 3000K / 40%"><button class="mem-btn" data-act="add">添加</button></div>' +
      '<div class="mem-danger"><div><div class="t">删除全部记忆</div><div class="d">只清空本项目的记忆条目，对话记录不受影响</div></div><button class="mem-btn danger" data-act="clear">删除</button></div>';
  };

  const bindMem = (root, data) => {
    const api = window.aqaraMemory;
    root.querySelector('[data-role="sum"]').textContent = data.summary || '（暂无记忆）';
    const items = data.items || [];
    const list = root.querySelector('[data-role="list"]');
    list.innerHTML = items.length ? items.map((x) => '<div class="mem-item" data-id="' + x.id + '"><span class="mem-bg">' + (MEM_TYPE[x.type] || '记忆') + '</span><span class="tx"></span><button class="rm">×</button></div>').join('') : '<div style="font-size:11.5px;color:#8d8d92;">还没有记忆</div>';
    list.querySelectorAll('.mem-item').forEach((row, i) => {
      row.querySelector('.tx').textContent = items[i].text;
      row.querySelector('.rm').addEventListener('click', async () => { await api.del(items[i].id); refreshInlineMem(); });
    });
    root.querySelectorAll('.mem-sw').forEach((sw) => sw.addEventListener('click', async () => {
      const k = sw.getAttribute('data-k'); const next = !sw.classList.contains('on');
      sw.classList.toggle('on', next); await api.setFlags({ [k]: next }); refreshInlineMem();
    }));
    root.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', async () => {
      const a = b.getAttribute('data-act');
      if (a === 'refresh') { refreshInlineMem(); return; }
      if (a === 'consolidate') { await api.consolidate(); refreshInlineMem(); toast('已整理去重'); return; }
      if (a === 'add') {
        const inp = root.querySelector('[data-role="input"]'); const text = inp.value.trim();
        if (!text) return;
        const r = await api.add({ text, type: 'fact', source: 'user' });
        if (r && r.ok) { inp.value = ''; refreshInlineMem(); toast('已添加记忆'); }
        return;
      }
      if (a === 'distill') {
        if (window.aqaraMemory) window.aqaraMemory.distill();
        toast('已交给 Agent 提炼本次会话');
        return;
      }
      if (a === 'clear') {
        if (!window.confirm('清空本项目的全部记忆？对话记录不受影响。')) return;
        await api.clear(); refreshInlineMem(); toast('已清空记忆');
      }
    }));
  };

  const memState = { page: null };
  const refreshInlineMem = async () => {
    if (!memState.page || !window.aqaraMemory) return;
    const data = await window.aqaraMemory.get();
    if (!data || !data.ok) { memState.page.innerHTML = '<div class="mem-h">记忆</div><div style="font-size:12px;color:#8d8d92;">读取失败：' + ((data && data.reason) || '未知') + '</div>'; return; }
    memState.page.innerHTML = memHtml(data);
    bindMem(memState.page, data);
  };

  const closeInlineMem = () => {
    const page = document.getElementById('aqara-mem-page');
    if (page) page.remove();
    memState.page = null;
    const content = document.querySelector('[class*="_content"]');
    if (content && content.dataset.aqaraHidden === '1') { content.style.display = ''; delete content.dataset.aqaraHidden; }
    const btn = document.getElementById('aqara-settings-memory');
    if (btn) { btn.style.background = 'transparent'; btn.style.fontWeight = ''; btn.dataset.active = ''; }
  };

  const openInlineMem = async () => {
    ensureMemStyle();
    closeInlineMem();
    const content = document.querySelector('.OuYLAq_content') || document.querySelector('[class*="_content"]');
    if (!content || !content.parentElement) { toast('找不到设置内容区'); return; }
    content.style.display = 'none'; content.dataset.aqaraHidden = '1';
    const page = document.createElement('div');
    page.id = 'aqara-mem-page';
    page.style.cssText = 'flex:1;min-width:0;height:100%;overflow:auto;padding:22px 26px 40px;box-sizing:border-box;';
    content.parentElement.appendChild(page);
    memState.page = page;
    const btn = document.getElementById('aqara-settings-memory');
    if (btn) { btn.style.background = 'rgba(127,127,127,.14)'; btn.style.fontWeight = '600'; btn.dataset.active = '1'; }
    await refreshInlineMem();
  };

  // 在 dsh 设置弹窗里注入「记忆」入口
  const injectSettingsEntry = () => {
    const nav = [...document.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '通用设置');
    if (!nav || !nav.parentElement) return;
    let btn = document.getElementById('aqara-settings-memory');
    if (!btn) {
      btn = document.createElement('button');
      btn.id = 'aqara-settings-memory';
      btn.type = 'button';
      btn.textContent = '记忆';
      btn.style.cssText = 'display:block;width:100%;text-align:left;padding:8px 12px;border:0;background:transparent;font-size:13px;color:inherit;cursor:pointer;border-radius:8px;font-family:inherit;';
      btn.addEventListener('mouseenter', () => { btn.style.background = 'rgba(127,127,127,.12)'; });
      btn.addEventListener('mouseleave', () => { btn.style.background = 'transparent'; });
      btn.addEventListener('click', () => openInlineMem());
    }
    if (btn.parentElement !== nav.parentElement) nav.parentElement.insertBefore(btn, nav.nextSibling);
  };
  document.addEventListener('click', (e) => {
    const navBtn = e.target && e.target.closest && e.target.closest('.OuYLAq_navList button');
    if (!navBtn) return;
    if (navBtn.id === 'aqara-settings-memory') return;
    closeInlineMem();
  }, true);
  // 记忆被自动更新时，刷新当前记忆页
  if (window.aqaraMemory && window.aqaraMemory.onMemoryUpdated) {
    window.aqaraMemory.onMemoryUpdated(() => { try { refreshInlineMem(); } catch (_) {} });
  }
  setInterval(injectSettingsEntry, 1500);

  // ---------- 隐藏「自动记忆」内部提示 ----------
  // 记忆提炼是把提示词模拟成用户消息发进对话的，用户不该看到它和它的 JSON 回复。
  // 识别：以「（自动记忆）/（记忆提炼）」开头的用户气泡 → 从它起隐藏，
  //       直到下一条真实用户气泡（data-align=end）为止（不含那条）。
  // 注意：display:none 不影响 textContent，主进程仍能正常提取 JSON 结果。
  const MEM_PREFIX = ['（自动记忆）', '（记忆提炼）'];
  let memObserver = null;
  const hideMemoryPrompts = () => {
    const flow = document.querySelector('[data-chat-flow]');
    if (!flow) return;
    const kids = Array.from(flow.children);
    let hideUntilNextUser = false;
    for (const node of kids) {
      if (!node || node.nodeType !== 1) continue;
      const txt = (node.textContent || '').replace(/^\s+/, '');
      const isUser = node.getAttribute('data-align') === 'end';
      const isMemPrompt = isUser && MEM_PREFIX.some((m) => txt.indexOf(m) === 0);
      if (isMemPrompt) {
        hideUntilNextUser = true;
      } else if (hideUntilNextUser && isUser) {
        // 遇到下一条真实用户消息 → 停止隐藏
        hideUntilNextUser = false;
      }
      const shouldHide = hideUntilNextUser || isMemPrompt;
      if (shouldHide) {
        if (node.getAttribute('data-aqara-mem') !== '1') node.setAttribute('data-aqara-mem', '1');
      } else if (node.getAttribute('data-aqara-mem') === '1') {
        node.removeAttribute('data-aqara-mem');
      }
    }
  };
  const startMemObserver = () => {
    if (memObserver) return;
    try {
      memObserver = new MutationObserver(() => { try { hideMemoryPrompts(); } catch (_) {} });
      memObserver.observe(document.body, { childList: true, subtree: true, characterData: true });
    } catch (_) {}
  };

  const apply = () => {
    try { setTitle(); ensureStyle(); applyThemeClass(); ensureNav(); ensureChips(); ensureAttach(); ensureConnector(); localizePerm(); ensureExt(); swapTexts(); hideMemoryPrompts(); } catch (_) {}
  };

  // 左栏点击 → 上报被点中的条目文本（主进程按项目名精确匹配后切换右栏项目）。
  // 取「最多上溯 4 层」的第一段短文本：点工作区名 → 项目名；点会话行 → 会话标题（主进程会忽略）。
  document.addEventListener('click', (e) => {
    try {
      if (!window.aqaraWs || typeof window.aqaraWs.click !== 'function') return;
      // 只认「左侧工作区栏内」的点击：避免聊天区里恰好出现同名文本时误切项目
      const side = findSidebarEl();
      if (!side || !side.contains(e.target)) return;
      let el = e.target, text = '';
      for (let i = 0; i < 4 && el && el !== document.body; i++) {
        const t = (el.textContent || '').trim();
        const first = t.split('\n')[0].trim();
        if (first && first.length <= 24) { text = first; break; }
        el = el.parentElement;
      }
      if (text) window.aqaraWs.click(text);
    } catch (_) {}
  }, true);

  apply();
  startMemObserver();
  setInterval(apply, 1200);
  // 窗口尺寸变化 / 侧栏折叠切换 → 立刻重算导航位置（不等 1.2s 轮询）
  try {
    window.addEventListener('resize', () => { try { ensureNav(); } catch (_) {} });
    if (window.ResizeObserver) {
      const ro = new ResizeObserver(() => { try { ensureNav(); } catch (_) {} });
      document.addEventListener('DOMContentLoaded', () => {
        const c = findSidebarEl();
        if (c) { try { ro.observe(c); } catch (_) {} }
      });
      setTimeout(() => { const c = findSidebarEl(); if (c) { try { ro.observe(c); } catch (_) {} } }, 1500);
    }
  } catch (_) {}
})();
