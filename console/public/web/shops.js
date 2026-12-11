// ★ 服务端注入的界面前缀（'/' 或 '/ui/'）。
//   为什么需要：界面可以挂在 /ui 下（nginx / 插件转发），
//   而 fetch('/api/...') 是【绝对】路径，不带前缀会打到根上去。
//   ★ 相对路径（config.css）由 <base href> 管，两者是两套机制。
//   ★★ 挂在 window 上而不是 const —— 一个页面会加载多个 JS，
//      各自 const BASE 会撞成 "Identifier 'BASE' has already been declared"，
//      而且第二个文件会【整段不执行】（运行时才炸，语法检查看不出来）。
(function () {
  if (typeof window === 'undefined' || window.__dshBaseReady) return;
  window.__dshBaseReady = true;
  window.__dshBase = window.__DSH_BASE__ || '/';
  window.withBase = function (p) {
    return (typeof p === 'string' && p.charAt(0) === '/')
      ? window.__dshBase.replace(/\/$/, '') + p : p;
  };
})();
/* ============================================================ 店铺选择器
   ★★ 2026-10-14：店主「当前账号 读取当前店铺配置」。

   /api/shops 聚合现有闲鱼插件目录和淘宝、拼多多连接目录。
   页面不从昵称、数字店铺号或连接状态推断平台身份和实测能力。

   ★ 为什么不让各页各写一遍：
     账号/店铺下拉出现在两个地方（页头「当前店铺」+ 底部推送栏「请选择店铺」），
     各写一遍必然出现"一处修了一处没修"。统一放这里。

   ★ 失败不静默：/api/shops 会带 error_code 回来，这里把原因显示在下拉旁边。
     几种原因处置完全不同，不能都显示成"没有店铺"：
       PLUGIN_SECRET_MISSING     插件还没自注册交接密钥
       PLUGIN_UNREACHABLE        插件进程没起来 / 地址不对
       SHOP_SCOPE_REQUIRED       租户没同意 account.read
       PLUGIN_SIGNATURE_REJECTED 两边密钥不一致
*/
(function () {
  'use strict';

  var STORE_KEY = 'ticket-shop-v2';        // 只保存完整平台/租户/店铺身份

  // 后端 error_code → 给人看的话
  var WHY = {
    PLUGIN_SECRET_MISSING: '插件还没自注册（拿不到密钥）',
    PLUGIN_UNREACHABLE: '连不上插件进程',
    PLUGIN_SIGNATURE_REJECTED: '插件拒绝了签名（两边密钥不一致）',
    SHOP_SCOPE_REQUIRED: '租户没有授权读店铺（account.read）',
    TENANT_ID_MISSING: '没配租户 id',
    PLUGIN_SHOP_READ_FAILED: '插件读店铺失败',
    PLUGIN_SHOP_BAD_JSON: '插件返回的不是 JSON',
    PLUGIN_SHOP_BAD_SHAPE: '插件返回的形状不对'
  };


  // ★ error_code → 具体怎么排查（不是笼统一句"加载失败"）
  //   为什么分这么细：四种原因处置完全不同，
  //   混成一句"读不到店铺"等于没说。
  //   ★★ 2026-10-14 店主定的：操作台上不许出现"光秃秃的英文"。
  //      下面 these 是【错误码】(后端返回的，不能改) 和【环境变量名】，
  //      所以每条后面都跟一句中文说明它是什么意思、该怎么处理。
  var FIX = {
    PLUGIN_SECRET_MISSING: {
      why: '插件进程还没把密钥交给后端。',
      steps: [
        '确认插件进程在跑（默认 127.0.0.1:4015）。',
        '插件要设 YUMAIDUO_AUTO_REGISTER=true（鱼麦多自动注册开关=真）' +
          '才会去注册，并把 webhookSecret（网页回调密钥）写到' +
          ' V5_BACKEND_SECRET_FILE（后台密钥交接文件）。',
        '检查那个文件在不在、后端能不能读到它。'
      ]
    },
    PLUGIN_UNREACHABLE: {
      why: '连不上插件进程。',
      steps: [
        '确认插件在跑，端口对得上。',
        '后端读的是环境变量 YUMAIDUO_PLUGIN_URL（插件后端地址，' +
          '默认 http://127.0.0.1:4015）。'
      ]
    },
    PLUGIN_SIGNATURE_REJECTED: {
      why: '插件拒绝了后端的签名 —— 两边密钥不一致。',
      steps: [
        '多半是密钥文件被覆盖过（插件重新注册会换一把）。',
        '重启后端让它重新读密钥文件。'
      ]
    },
    SHOP_SCOPE_REQUIRED: {
      // ★ account.read 是鱼麦多的权限名（授权页上写的就是它），不能翻译
      why: '租户没有授权读店铺列表（缺 account.read 权限，即"读取账号"授权）。',
      steps: [
        '去鱼麦多的授权页，把「读取账号/店铺」这一项勾上。',
        '授权是租户级的，改完回这里点刷新。'
      ]
    },
    TENANT_ID_MISSING: {
      why: '没配租户 id，注册时没法指名道姓。',
      // ★ 环境变量名不能翻译
      steps: ['核对插件的 YUMAIDUO_TENANT_ID（真实租户编号），不要使用平台名称代替。']
    }
  };

  // ★★ 2026-10-14 店主定的：操作台上不许出现"光秃秃的英文"。
  //   平台状态码是鱼麦多返回的英文（不能改），这里给一张中文对照表，
  //   显示成「正常（online）」—— 中文在前、原文放括号里。
  //   ★ 认不出来的状态码【原样显示】：宁可露出英文，
  //     也不要把一个没见过的新状态悄悄显示成"正常"。
  var STATUS_CN = {
    online: '正常',
    offline: '已下线',
    risk_pending: '风控审核中',
    pending: '待审核',
    rejected: '未通过',
    disabled: '已停用',
    suspended: '已暂停'
  };

  function statusText(code) {
    var s = String(code == null ? '' : code);
    var cn = STATUS_CN[s];
    return cn ? cn + '（' + s + '）' : s;
  }

  var PLATFORMS = { xianyu: '闲鱼', taobao: '淘宝', pinduoduo: '拼多多' };
  var CAPABILITIES = {
    login: '登录', receive_message: '收消息', receive_original_image: '收原图',
    send_text: '发文字', send_image: '发图片', read_order: '读订单'
  };
  var CONNECTIONS = {
    connected: '已连接', disconnected: '未连接', offline: '已离线',
    connecting: '连接中', unregistered: '未接入', stale: '连接已过期',
    blocked: '连接受阻', unknown: '未验证'
  };
  var EVIDENCE = {
    UNKNOWN: '证据未验证', OFFLINE_TESTED: '离线测试',
    MANUAL_CONFIRMED: '人工确认', PLATFORM_ACK: '平台回执'
  };
  var directory = [];
  var canManage = false;
  var activePlatform = new URLSearchParams(location.search).get('platform') || 'xianyu';
  var requestSerial = 0;
  var pending = Object.create(null);

  function cleanId(value) {
    if (typeof value === 'string') return value.trim();
    return typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : '';
  }
  function identity(row) {
    var platform = row && row.platform;
    var tenant = cleanId(row && row.tenant_id), shop = cleanId(row && row.shop_id);
    if (!Object.prototype.hasOwnProperty.call(PLATFORMS, platform) || !tenant || !shop) return null;
    return { platform: platform, tenant_id: tenant, shop_id: shop };
  }
  function identityKey(row) {
    var value = identity(row);
    return value ? JSON.stringify([value.platform, value.tenant_id, value.shop_id]) : '';
  }
  function sameIdentity(left, right) {
    return !!identityKey(left) && identityKey(left) === identityKey(right);
  }
  function platformName(platform) {
    return Object.prototype.hasOwnProperty.call(PLATFORMS, platform) ? PLATFORMS[platform] : '平台未确认';
  }
  function normalize(row) {
    var copy = Object.assign({}, row);
    copy._identity = identity(copy);
    copy._key = identityKey(copy);
    copy.scope_key = typeof copy.scope_key === 'string' && copy.scope_key ? copy.scope_key : copy._key;
    // 旧字段只用于已经明确标为闲鱼的行，不能借此推断新平台身份。
    if (typeof copy.auto_send !== 'boolean' && copy.platform === 'xianyu'
        && typeof copy.send_enabled === 'boolean') copy.auto_send = copy.send_enabled;
    return copy;
  }
  function uniqueRows(rows) {
    return rows.filter(function (row) {
      return row._identity && directory.filter(function (other) { return other._key === row._key; }).length === 1;
    });
  }
  function visibleRows() {
    var scope = window.consoleContext?.current;
    return directory.filter(function (row) { return (!scope || !scope.shop_id || window.consoleContext.same(row, scope)) && (activePlatform === 'all' || row.platform === activePlatform); });
  }
  function load() {
    try { return identity(JSON.parse(localStorage.getItem(STORE_KEY) || 'null')); }
    catch (e) { return null; }
  }
  function save(row) {
    var value = identity(row);
    if (!value) return;
    try { localStorage.setItem(STORE_KEY, JSON.stringify(value)); } catch (e) { /* 隐私模式 */ }
  }
  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (character) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character];
    });
  }
  function getCurrentShop(target) {
    var select = typeof target === 'string' ? document.getElementById(target) : target;
    select = select || document.getElementById('account');
    if (!select) return null;
    var rows = directory.filter(function (row) { return row._key && row._key === select.value; });
    if (rows.length !== 1) return null;
    return Object.assign({}, rows[0]._identity, { scope_key: rows[0].scope_key });
  }
  window.getCurrentShop = getCurrentShop;

  function fill(selects, shops, remembered) {
    selects.forEach(function (select) {
      var previous = select.value;
      var isPush = select.id === 'push-shop';
      select.innerHTML = '';
      if (isPush || !shops.length) {
        var placeholder = document.createElement('option');
        placeholder.value = '';
        placeholder.textContent = isPush ? '请选择店铺' : emptyText();
        select.appendChild(placeholder);
      }
      shops.forEach(function (row) {
        var option = document.createElement('option');
        option.value = row._key;
        option.dataset.platform = row.platform;
        option.dataset.tenantId = row._identity.tenant_id;
        option.dataset.shopId = row._identity.shop_id;
        option.dataset.scopeKey = row.scope_key;
        option.textContent = platformName(row.platform) + ' · ' + (row.display_name || row._identity.shop_id)
          + '（租户 ' + row._identity.tenant_id + '）';
        if (row.platform_enabled === false) option.textContent += '（未启用）';
        select.appendChild(option);
      });
      var wanted = [previous, identityKey(remembered)].find(function (key) {
        return key && shops.some(function (row) { return row._key === key; });
      });
      select.value = wanted || (isPush || !shops.length ? '' : shops[0]._key);
      select.disabled = !shops.length;
      select.title = shops.length ? '平台、租户与店铺共同定位当前账号' : emptyText();
    });
  }
  function mount() {
    var selects = ['account', 'push-shop'].map(function (id) { return document.getElementById(id); }).filter(Boolean);
    fill(selects, uniqueRows(visibleRows()), load());
    selects.forEach(function (select) {
      if (select.dataset.ticketShopsReady || select.id === 'push-shop') return;
      select.dataset.ticketShopsReady = 'true';
      select.addEventListener('change', function () {
        var current = getCurrentShop(select);
        if (current) save(current);
        window.dispatchEvent(new CustomEvent('ticket-shop-change', { detail: current }));
      });
    });
  }
  function emptyText() {
    return activePlatform === 'all' ? '尚未接入店铺' : platformName(activePlatform) + '尚未接入店铺';
  }
  function triState(value, yes, no) {
    return value === true ? yes : value === false ? no : '未验证';
  }
  function capabilityText(capability) {
    if (!capability || typeof capability !== 'object') return '实现情况未知 · 未验证';
    var implemented = triState(capability.implemented, '已实现', '未实现');
    var liveEvidence = capability.evidence_level === 'MANUAL_CONFIRMED' || capability.evidence_level === 'PLATFORM_ACK';
    var verified = capability.live_verified === true && liveEvidence ? '实测通过' : '尚未实测验证';
    var level = Object.prototype.hasOwnProperty.call(EVIDENCE, capability.evidence_level)
      ? EVIDENCE[capability.evidence_level] : EVIDENCE.UNKNOWN;
    return implemented + ' · ' + verified + ' · ' + level;
  }
  function capabilityHtml(row) {
    var caps = row.capabilities && typeof row.capabilities === 'object' ? row.capabilities : {};
    var keys = Object.keys(caps);
    var result = '<div>消息权限：' + triState(row.im_enabled, '已开通', '未开通') + '</div>';
    if (!keys.length) return result + '<div class="dim">能力尚未登记</div>';
    return result + keys.map(function (name) {
      var label = Object.prototype.hasOwnProperty.call(CAPABILITIES, name) ? CAPABILITIES[name] : '能力（' + name + '）';
      return '<div class="dim" data-capability="' + esc(name) + '">' + esc(label) + '：'
        + esc(capabilityText(caps[name])) + '</div>';
    }).join('');
  }
  function connectionText(row) {
    var state = typeof row.connection_state === 'string' ? row.connection_state.toLowerCase() : '';
    return Object.prototype.hasOwnProperty.call(CONNECTIONS, state) ? CONNECTIONS[state]
      : (state ? '连接状态待确认（' + state + '）' : '未验证');
  }
  function renderRow(row) {
    var complete = row._identity && uniqueRows([row]).length === 1;
    var known = typeof row.auto_send === 'boolean';
    var on = row.auto_send === true;
    var switchLabel = platformName(row.platform) + ' ' + (row.display_name || row.shop_id) + ' 自动发送';
    var disabled = !canManage || (row.platform !== 'xianyu' && row.send_available !== true) || !complete || !known || pending[row._key];
    var title = !complete ? '店铺身份不完整或重复，无法修改' : !known ? '当前开关状态未知，请刷新后再试'
      : '只修改这个平台、租户和店铺的自动消息发送';
    var toggle = '<button type="button" role="switch" class="switch' + (on ? ' on' : '')
      + '" aria-checked="' + on + '" aria-label="' + esc(switchLabel) + '" data-scope="' + esc(row._key)
      + '" data-platform="' + esc(row.platform) + '" data-tenant-id="' + esc(row.tenant_id)
      + '" data-shop-id="' + esc(row.shop_id) + '" title="' + esc(title) + '"'
      + (disabled ? ' disabled' : '') + '></button>'
      + (!known ? '<div class="dim">状态未知</div>' : '');
    var status = row.status || (row.platform === 'xianyu' ? row.platform_status : '') || '';
    return '<tr data-platform="' + esc(row.platform) + '" data-scope="' + esc(row._key) + '">'
      + '<td><b>' + esc(row.display_name || row.shop_id || '身份待确认') + '</b><br>'
      + '<span class="dim">' + esc(platformName(row.platform)) + ' · ' + esc(row.shop_id) + '</span><br>'
      + '<span class="dim">租户 ' + esc(row.tenant_id || '未绑定') + '</span></td>'
      + '<td>' + (status ? '<span class="tag">' + esc(statusText(status)) + '</span>' : '<span class="dim">未验证</span>')
      + '<div class="dim">平台授权：' + triState(row.platform_enabled, '启用', '未启用') + '</div></td>'
      + '<td>' + esc(connectionText(row)) + (row.platform !== 'xianyu' ? '<div class="dim">最后在线：' + esc(row.last_seen ? new Date(row.last_seen).toLocaleString('zh-CN') : '暂无') + '</div>' : '') + (row.device_name ? '<div class="dim">登录电脑：' + esc(row.device_name) + '</div>' : '') + '</td><td>' + toggle + '</td>'
      + '<td>' + capabilityHtml(row) + '</td><td>' + esc(row.area || '—') + '</td></tr>';
  }
  function renderShopsPage() {
    var body = document.getElementById('shops-body');
    if (!body) return;
    var rows = visibleRows();
    var note = document.getElementById('list-note');
    var summary = document.getElementById('platform-summary');
    if (note) note.textContent = rows.length + ' 个店铺';
    if (summary) summary.textContent = (activePlatform === 'all' ? '全部平台' : platformName(activePlatform))
      + ' · ' + rows.length + ' 个店铺';
    body.innerHTML = rows.length ? rows.map(renderRow).join('')
      : '<tr><td colspan="6" class="od-empty">' + esc(emptyText()) + '。请先连接对应平台账号。</td></tr>';
    mountSendSwitches(body);
    var alert = document.getElementById('connection-alert');
    if (alert) {
      var offline = rows.filter(function(r) { return r.platform === 'pinduoduo' && r.binding_state !== 'UNBOUND' && String(r.connection_state).toUpperCase() !== 'CONNECTED'; });
      alert.hidden = !offline.length;
      alert.textContent = offline.map(function(r) { return r.display_name || r.shop_id; }).join('、') + ' 当前未连接，请在登录电脑打开连接助手。电脑关机或休眠时无法自动接待。';
    }
  }
  function redraw() {
    mount();
    renderShopsPage();
    var reload = document.getElementById('btn-reload');
    if (reload) reload.disabled = Object.keys(pending).length > 0;
  }
  function say(message) {
    var element = document.getElementById('sw-note');
    if (!element) {
      var body = document.getElementById('shops-body');
      var card = body && body.closest('.card');
      if (!card || !card.parentElement) return;
      element = document.createElement('p');
      element.id = 'sw-note';
      element.className = 'hint';
      element.setAttribute('role', 'status');
      card.parentElement.insertBefore(element, card.nextSibling);
    }
    element.textContent = message;
    element.hidden = false;
  }
  function mountSendSwitches(body) {
    body.querySelectorAll('.switch[data-scope]').forEach(function (button) {
      button.addEventListener('click', function () {
        var key = button.dataset.scope;
        var rows = directory.filter(function (row) { return row._key === key; });
        if (rows.length !== 1 || !rows[0]._identity || typeof rows[0].auto_send !== 'boolean' || pending[key]) return;
        var row = rows[0], before = row.auto_send, wanted = !before;
        var target = Object.assign({}, row._identity);
        pending[key] = true;
        button.classList.toggle('on', wanted);
        button.setAttribute('aria-checked', String(wanted));
        button.disabled = true;
        var reload = document.getElementById('btn-reload');
        if (reload) reload.disabled = true;
        fetch(window.withBase('/api/shops/auto-send'), {
          method: 'PUT', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(Object.assign({}, target, { enabled: wanted }))
        }).then(function (response) {
          return response.json().then(function (data) { return { ok: response.ok, status: response.status, data: data }; });
        }).then(function (response) {
          var data = response.data;
          if (!response.ok || !data || data.ok !== true || typeof data.enabled !== 'boolean'
              || !sameIdentity(target, data)) throw new Error((data && data.error) || '返回的店铺身份或开关状态不完整');
          directory.forEach(function (current) { if (current._key === key) current.auto_send = data.enabled; });
          say(platformName(target.platform) + ' · ' + (row.display_name || target.shop_id)
            + '的自动发送已' + (data.enabled ? '开启' : '关闭') + (row.operator_paired ? '。请在连接助手暂停后重新开始接待以应用设置。' : ''));
        }).catch(function (error) {
          directory.forEach(function (current) { if (current._key === key) current.auto_send = before; });
          say('保存失败：' + error.message + '。已保留原开关状态，请刷新核对。');
        }).then(function () { delete pending[key]; redraw(); });
      });
    });
  }
  function showProblems(payload) {
    var warnings = Array.isArray(payload.warnings) ? payload.warnings : [];
    var messages = warnings.map(function (warning) {
      if (typeof warning === 'string') return warning;
      warning = warning || {};
      return platformName(warning.platform) + '：' + (warning.error || WHY[warning.error_code] || '目录读取受阻');
    });
    if (payload.ok !== true) messages.unshift(payload.error || WHY[payload.error_code] || '店铺目录读取失败');
    var warn = document.getElementById('load-warn');
    if (warn) { warn.hidden = !messages.length; warn.textContent = messages.join('；'); }
    var trouble = document.getElementById('trouble');
    if (trouble) {
      var fix = FIX[payload.error_code];
      trouble.hidden = directory.length > 0 || payload.ok === true;
      document.getElementById('trouble-code').textContent = payload.error_code ? '错误码 · ' + payload.error_code : '';
      document.getElementById('trouble-why').textContent = fix ? fix.why : (messages[0] || '');
      document.getElementById('trouble-steps').innerHTML = (fix ? fix.steps : ['核对对应平台的连接和店铺绑定后刷新。'])
        .map(function (step) { return '<li>' + esc(step) + '</li>'; }).join('');
    }
  }
  var observedChannelPresence = false;
  function needsPresenceRefresh() {
    return activePlatform === 'taobao' || activePlatform === 'pinduoduo'
      || observedChannelPresence;
  }
  function refresh() {
    if (Object.keys(pending).length) return Promise.resolve();
    var serial = ++requestSerial;
    window.__shopsLoaded = false;
    var controller = needsPresenceRefresh() ? new AbortController() : null;
    var timeout;
    var request = fetch(window.withBase('/api/shops'), { headers: { accept: 'application/json' },
      signal: controller ? controller.signal : undefined })
      .then(function (response) {
        if (!response.ok) throw new Error('店铺目录读取失败（HTTP ' + response.status + '）');
        return response.json();
      });
    if (controller) request = Promise.race([request, new Promise(function (_, reject) {
      timeout = window.setTimeout(function () {
        reject(new Error('连接状态读取超时，当前连接未知，请检查云端连接。'));
        controller.abort();
      }, 10000);
    })]);
    return request.then(function (payload) {
        if (serial !== requestSerial) return;
        if (!payload || !Array.isArray(payload.shops)) throw new Error('店铺目录格式不完整');
        canManage = payload.can_manage === true;
        directory = payload.shops.filter(function (row) { return row && typeof row === 'object'; }).map(normalize);
        if (directory.some(function (row) { return row.platform === 'taobao' || row.platform === 'pinduoduo'; })) {
          observedChannelPresence = true;
        }
        showProblems(payload);
        redraw();
      }).catch(function (error) {
        if (serial !== requestSerial) return;
        directory = [];
        showProblems({ ok: false, error: error.message });
        redraw();
      }).then(function () {
        if (timeout) window.clearTimeout(timeout);
        if (serial === requestSerial) window.__shopsLoaded = true;
      });
  }
  window.TicketShops = { getCurrentShop: getCurrentShop, refresh: refresh };
  function mountRegistration() {
    var form = document.getElementById('binding-form');
    if (!form) return;
    var panel = document.getElementById('binding-token-panel');
    var token = document.getElementById('binding-token');
    var status = document.getElementById('binding-status');
    var details = document.getElementById('binding-registration');
    var submit = form.querySelector('button[type="submit"]');
    var registering = false;
    function clearToken() { token.value = ''; panel.hidden = true; }
    document.getElementById('binding-token-clear').addEventListener('click', clearToken);
    details.addEventListener('toggle', function () { if (!details.open) clearToken(); });
    window.addEventListener('pagehide', clearToken);
    document.getElementById('binding-token-copy').addEventListener('click', async function () {
      if (!token.value) return;
      try {
        await navigator.clipboard.writeText(token.value);
        clearToken();
        status.textContent = '已复制令牌并清除页面显示，请配置到对应桥接程序。';
      } catch (_) { status.textContent = '浏览器未允许复制，请手动复制令牌后清除显示。'; }
    });
    form.addEventListener('submit', async function (event) {
      event.preventDefault();
      if (registering || !form.reportValidity()) return;
      var values = new FormData(form);
      var target = {
        platform: String(values.get('platform') || '').trim(),
        tenant_id: String(values.get('tenant_id') || '').trim(),
        shop_id: String(values.get('shop_id') || '').trim(),
        adapter_id: String(values.get('adapter_id') || '').trim(),
        display_name: String(values.get('display_name') || '').trim(),
        chat_identity_mode: String(values.get('chat_identity_mode') || ''),
        allowed_buyer_ids: String(values.get('allowed_buyer_ids') || '').split(/\r?\n/).map(function (value) { return value.trim(); }).filter(Boolean),
        send_text_enabled: false
      };
      if (!identity(target) || target.platform === 'xianyu' || !target.adapter_id || !target.display_name) {
        status.textContent = '请填写明确的平台、真实租户、店铺和桥接程序编号。'; return;
      }
      clearToken(); registering = true; submit.disabled = true;
      status.textContent = '正在登记连接…';
      try {
        var response = await fetch(window.withBase('/api/channel-bindings'), {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(target)
        });
        var data = await response.json();
        if (!response.ok || data.ok !== true || !sameIdentity(target, data.binding)
            || data.binding.adapter_id !== target.adapter_id || typeof data.token !== 'string' || !data.token) {
          throw new Error('登记未确认');
        }
        if (details.open) { token.value = data.token; panel.hidden = false; }
        status.textContent = '连接已登记，消息发送保持关闭。请配置桥接程序后逐项验证连接能力。';
        await refresh();
      } catch (_) {
        clearToken(); status.textContent = '登记结果未确认，请先刷新店铺目录核对，再处理连接登记。';
      } finally { registering = false; submit.disabled = false; }
    });
  }
  function boot() {
    mountRegistration();
    window.consoleContext?.ready.then(function(scope){ activePlatform=scope.platform; redraw(); }).catch(function(){});
    document.querySelectorAll('#platform-filters [data-platform]').forEach(function (button) {
      button.addEventListener('click', function () {
        var platform = button.dataset.platform;
        if (platform !== 'all' && !PLATFORMS[platform]) return;
        activePlatform = platform;
        var loginInstruction = document.getElementById('platform-login-instruction');
        if (loginInstruction) loginInstruction.textContent = platform === 'taobao'
          ? '在这台电脑的官方千牛中登录淘宝店铺；网页不会代填密码或冒认已登录。'
          : platform === 'pinduoduo'
            ? '在这台电脑的受控拼多多商家浏览器中登录；关闭浏览器会影响连接。'
            : '淘宝：在本机千牛登录。拼多多：在本机受控商家浏览器登录。';
        document.querySelectorAll('#platform-filters [data-platform]').forEach(function (tab) {
          var active = tab.dataset.platform === platform;
          tab.classList.toggle('active', active);
          tab.setAttribute('aria-pressed', String(active));
        });
        redraw();
      });
    });
    var reload = document.getElementById('btn-reload');
    if (reload) reload.addEventListener('click', refresh);
    window.addEventListener('ticket-account-approved', refresh);
    if (document.getElementById('shops-body') || document.getElementById('account') || document.getElementById('push-shop')) refresh();
    if (document.getElementById('shops-body')) {
      window.setInterval(function () {
        if (!document.hidden && window.__shopsLoaded === true && needsPresenceRefresh()) refresh();
      }, 30000);
      document.addEventListener('visibilitychange', function () {
        if (!document.hidden && needsPresenceRefresh()) refresh();
      });
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
