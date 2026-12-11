const money = value => typeof value === 'number' && Number.isFinite(value)
  ? '¥' + value.toFixed(2) : '—';
const centsMoney = value => Number.isSafeInteger(value) ? money(value / 100) : '—';

export function quotePricingWarning(row) {
  if (row?.provider !== 'LIANGPIAO') return '';
  return row.pricing_warning || (String(row.pricing_rule_id || '').includes('无命中规则')
    ? '未命中报价规则，按预估成本报价，请核对售价' : '');
}

export function parseCostCents(value) {
  if (typeof value !== 'string' || value.length > 50 || !/^\d+(?:\.\d{1,2})?$/.test(value.trim())) {
    throw Error('请填写总成本，最多保留两位小数，允许为0。');
  }
  const [whole, fraction = ''] = value.trim().split('.');
  const cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
  if (cents > BigInt(Number.MAX_SAFE_INTEGER)) throw Error('成本金额过大，请核对。');
  return Number(cents);
}
export function costRequestScope(row) {
  if (!row || !['xianyu', 'taobao', 'pinduoduo'].includes(row.platform)
      || !['tenant_id', 'shop_id'].every(key => typeof row[key] === 'string' && /^\d{1,64}$/.test(row[key]))) {
    throw Error('订单归属信息不完整，请刷新记录后再修改成本。');
  }
  return {platform: row.platform, tenant_id: row.tenant_id, shop_id: row.shop_id};
}
const time = value => {
  const date = new Date(value || '');
  return Number.isFinite(date.getTime()) ? date.toLocaleString('zh-CN', {hour12: false}) : '—';
};
const providers = {WANDA: '万达', LIANGPIAO: '良票'};
const repriceLabels = {SUCCEEDED: '改价成功', PENDING: '等待改价', CLAIMED: '改价处理中',
  SENDING: '改价处理中', SENT: '请求已发出', UNKNOWN: '结果待核实', FAILED: '改价失败',
  SUPPRESSED: '改价已停止', GATE_REJECTED: '改价检查未通过', MANUAL_CONFIRMED: '人工价已核对'};

function el(tag, cls, text) {
  const item = document.createElement(tag);
  if (cls) item.className = cls;
  if (text != null) item.textContent = String(text);
  return item;
}
function button(text, cls = 'ops-button') {
  const item = el('button', cls, text); item.type = 'button'; return item;
}
function code(row, kind) {
  if (kind === 'orders') return '尾号 ' + String(row.platform_order_id || row.source_order_id || row.order_id || '').slice(-6);
  const id = row.source_offer_id || row.quote_id || '';
  return 'Q-' + String(id).replace(/^runtime:quote:/, '').slice(0, 8).toUpperCase()
    + (row.source_option ? '-' + row.source_option : '');
}
function fullId(row, kind) {
  return kind === 'orders' ? row.platform_order_id || row.source_order_id || row.order_id : row.quote_id;
}
function badge(text, tone = '') { return el('span', 'ops-badge ' + tone, text); }
function uncertain(row) {
  return row.needs_attention || row.payment_state === 'UNKNOWN'
    || ['UNKNOWN', 'FAILED', 'GATE_REJECTED'].includes(row.reprice_status);
}
function available(row) {
  return row.status === 'READY' && row.usable_for_order === true
    || row.status === 'RUNTIME' && row.status_label?.includes('已送达')
      && Number.isFinite(Date.parse(row.expires_at)) && Date.parse(row.expires_at) > Date.now();
}
function actualFacts(row) {
  const fields = ['platform_status', 'payment_state', 'payment_label', 'platform_paid_yuan',
    'observed_amount_yuan', 'paid_at', 'platform_shipped_observed', 'ticket_delivery_status',
    'platform_shipping_status', 'updated_at'];
  return row.platform_facts || row.facts || Object.fromEntries(fields.filter(k => row[k] != null).map(k => [k, row[k]]));
}
function receiptFacts(row) {
  return row.operation || row.receipt || Object.fromEntries(['reprice_status', 'reprice_target_yuan',
    'reprice_failure_reason', 'failure_code', 'delivered_at'].filter(k => row[k] != null && row[k] !== '').map(k => [k, row[k]]));
}

/** Business records stay read-only; cost bookkeeping uses the authenticated API. */
export function initOperations({apiFetch, toast, initialView, singleView=false, headingText='交易工作台'}) {
  const root = document.querySelector('#page-operations');
  if (!root) throw Error('OPERATIONS_HOST_REQUIRED');
  const view = initialView || new URLSearchParams(location.search).get('view');
  let data = null, kind = view === 'quotes' ? 'quotes' : 'orders', visible = false, loading = false, controller = null;
  let requestVersion = 0, lastRead = 0, searchValue = '', statusValue = 'all', page = 0;
  let costSaving = false, costUncertain = false, editingOrder = null;
  const pageSize = 30;
  root.classList.add('operations');
  const heading = el('div', 'ops-heading');
  const title = el('div'); title.append(el('p', 'ops-kicker', 'CUSTOMER OPERATIONS'), el('h1', '', headingText));
  const scopeLabel = el('p', 'ops-scope', '正在读取当前店铺'); title.append(scopeLabel);
  heading.append(title, badge('业务记录 · 成本可维护', 'neutral'));
  const stats = el('div', 'ops-stats');
  const statNodes = [];
  for (const name of ['待核对', '待付款', '已付款待出票', '已送达有效报价']) {
    const block = el('div', 'ops-stat');
    const value = el('strong', '', '—'); statNodes.push(value);
    block.append(el('span', '', name), value); stats.append(block);
  }
  const panel = el('section', 'ops-panel');
  const tabs = el('div', 'ops-tabs'); tabs.setAttribute('role', 'tablist'); tabs.setAttribute('aria-label', '交易记录类型');
  tabs.hidden=singleView;
  const tabButtons = {};
  const tablePanel = el('div', 'ops-results'); tablePanel.id = 'ops-results'; tablePanel.setAttribute('role', 'tabpanel');
  for (const [value, name] of [['quotes', '报价记录'], ['orders', '订单管理']]) {
    const tab = button(name, 'ops-tab'); tab.id = 'ops-tab-' + value;
    tab.setAttribute('role', 'tab'); tab.setAttribute('aria-controls', tablePanel.id);
    tab.onclick = () => { kind = value; page = 0; statusValue = 'all'; updateTabs(); updateStatusOptions(); render(); };
    tab.onkeydown = event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const next = event.key === 'Home' ? 'quotes' : event.key === 'End' ? 'orders' : kind === 'quotes' ? 'orders' : 'quotes';
      tabButtons[next].click(); tabButtons[next].focus();
    };
    tabButtons[value] = tab; tabs.append(tab);
  }
  const toolbar = el('div', 'ops-toolbar');
  const searchLabel = el('label', 'ops-search'); searchLabel.append(el('span', 'sr-only', '搜索买家、影片、影院、座位或记录编号'));
  const search = el('input'); search.type = 'search'; search.placeholder = '搜索买家、影片、影院或订单号';
  search.maxLength = 200; searchLabel.append(search);
  const filterLabel = el('label', 'ops-filter'); filterLabel.append(el('span', 'sr-only', '记录状态'));
  const filter = el('select'); filterLabel.append(filter);
  const reload = button('刷新'); const updated = el('span', 'ops-updated', '尚未读取');
  toolbar.append(searchLabel, filterLabel, updated, reload);
  const message = el('div', 'ops-message'); message.setAttribute('role', 'status'); message.hidden = true;
  const viewport = el('div', 'ops-table-scroll'); viewport.tabIndex = 0;
  viewport.setAttribute('aria-label', '记录列表，窄屏可左右滚动');
  const table = el('table', 'ops-table');
  const caption = el('caption', 'sr-only', '当前店铺的报价与订单记录');
  const head = el('thead'); const body = el('tbody'); table.append(caption, head, body); viewport.append(table);
  const pager = el('div', 'ops-pager'); const count = el('span'); const previous = button('上一页'); const next = button('下一页');
  const pages = el('div'); pages.append(previous, next); pager.append(count, pages);
  tablePanel.append(toolbar, message, viewport, pager); panel.append(tabs, tablePanel);
  root.replaceChildren(heading, stats, panel);
  const drawer = el('dialog', 'ops-drawer'); drawer.setAttribute('aria-labelledby', 'ops-detail-title');
  const drawerHeading = el('div', 'ops-drawer-heading'); const drawerTitle = el('h2', '', '记录详情'); drawerTitle.id = 'ops-detail-title';
  const close = button('关闭', 'ops-button'); close.setAttribute('aria-label', '关闭记录详情');
  drawerHeading.append(drawerTitle, close); const drawerBody = el('div', 'ops-drawer-body');
  drawer.append(drawerHeading, drawerBody); document.body.append(drawer);
  close.onclick = () => drawer.close();
  drawer.addEventListener('click', event => { if (event.target === drawer) drawer.close(); });
  const costDialog = el('dialog', 'ops-drawer ops-cost-dialog'); costDialog.setAttribute('aria-labelledby', 'ops-cost-title');
  const costHeading = el('div', 'ops-drawer-heading'); const costTitle = el('h2', '', '维护订单成本'); costTitle.id = 'ops-cost-title';
  const costClose = button('关闭'); costClose.setAttribute('aria-label', '关闭成本编辑'); costHeading.append(costTitle, costClose);
  const costForm = el('form', 'ops-cost-form');
  const costOrderLabel = el('p', 'ops-cost-order');
  const costModeLabel = el('label', 'ops-cost-label', '成本方式'); costModeLabel.htmlFor = 'ops-cost-mode';
  const costMode = el('select'); costMode.id = 'ops-cost-mode';
  for (const [value, text] of [['auto', '自动：实际扣款 × 0.785'], ['manual', '手填总成本（含券出）']]) {
    const option = el('option', '', text); option.value = value; costMode.append(option);
  }
  const costNote = el('p', 'ops-cost-note', '0.785 系数即 7.85 折。自动成本使用出票系统的真实扣款总额；没有扣款时不估算。');
  const deduction = el('p', 'ops-cost-deduction');
  const costInputWrap = el('div', 'ops-cost-input-wrap');
  const costInputLabel = el('label', 'ops-cost-label', '整单总成本（元）'); costInputLabel.htmlFor = 'ops-cost-value';
  const costInput = el('input'); costInput.id = 'ops-cost-value'; costInput.type = 'text'; costInput.inputMode = 'decimal';
  costInput.autocomplete = 'off'; costInput.maxLength = 50; costInput.placeholder = '例如 77.48';
  costInputWrap.append(costInputLabel, costInput);
  const costError = el('p', 'ops-cost-error'); costError.setAttribute('role', 'alert'); costError.hidden = true;
  const costActions = el('div', 'ops-cost-actions'); const costCancel = button('取消'); const costSave = button('保存成本', 'ops-button ops-save-cost'); costSave.type = 'submit';
  costActions.append(costCancel, costSave); costForm.append(costOrderLabel, costModeLabel, costMode, costNote, deduction, costInputWrap, costError, costActions);
  costDialog.append(costHeading, costForm); document.body.append(costDialog);
  const closeCost = () => { if (!costSaving) costDialog.close(); };
  costClose.onclick = closeCost; costCancel.onclick = closeCost;
  costDialog.addEventListener('cancel', event => { if (costSaving) event.preventDefault(); });
  costDialog.addEventListener('click', event => { if (event.target === costDialog) closeCost(); });
  costMode.onchange = () => { costInputWrap.hidden = costMode.value !== 'manual'; costError.hidden = true; if (!costInputWrap.hidden) costInput.focus(); };
  costForm.onsubmit = event => { event.preventDefault(); saveCost(); };
  search.oninput = () => { searchValue = search.value.trim().toLocaleLowerCase(); page = 0; render(); };
  filter.onchange = () => { statusValue = filter.value; page = 0; render(); };
  reload.onclick = () => load(); previous.onclick = () => { page--; render(); }; next.onclick = () => { page++; render(); };

  function updateTabs() {
    for (const [value, tab] of Object.entries(tabButtons)) {
      tab.setAttribute('aria-selected', String(kind === value)); tab.tabIndex = kind === value ? 0 : -1;
    }
    tablePanel.setAttribute('aria-labelledby', tabButtons[kind].id);
  }
  function updateStatusOptions() {
    filter.replaceChildren();
    const options = kind === 'orders' ? [['all', '全部订单'], ['attention', '需要核对'],
      ['unpaid', '待付款'], ['paid', '已核实付款'], ['reprice', '改价处理中']]
      : [['all', '全部报价'], ['available', '已送达且有效'], ['pending', '待发送 / 未发送'], ['expired', '已过期']];
    for (const [value, name] of options) { const option = el('option', '', name); option.value = value; filter.append(option); }
    filter.value = statusValue;
  }
  function matches(row) {
    const text = [row.buyer_name, row.buyer_id, row.movie, row.cinema, row.show,
      row.quote_id, row.source_offer_id, row.platform_order_id, row.order_id, ...(row.seats || []), code(row, kind)].join(' ').toLocaleLowerCase();
    if (searchValue && !text.includes(searchValue)) return false;
    if (statusValue === 'all') return true;
    if (kind === 'orders') {
      return {attention: uncertain(row), unpaid: row.payment_state === 'UNPAID', paid: row.payment_state === 'CONFIRMED',
        reprice: ['PENDING', 'CLAIMED', 'SENDING', 'SENT'].includes(row.reprice_status)}[statusValue];
    }
    return {available: available(row), pending: /待发送|未发送/.test(row.status_label || ''),
      expired: Number.isFinite(Date.parse(row.expires_at)) && Date.parse(row.expires_at) <= Date.now() || row.status === 'EXPIRED'}[statusValue];
  }
  async function copy(value) {
    if (!value) return;
    try { await navigator.clipboard.writeText(String(value)); toast('已复制完整编号'); }
    catch { toast('复制未成功，请在详情中选中完整编号复制'); }
  }
  function buyer(row) {
    const box = el('div', 'ops-buyer'); const name = row.buyer_name || row.buyer_nickname;
    const avatar = el('span', 'ops-avatar', name ? [...String(name)][0] : '买');
    const imageUrl = row.buyer_avatar_url || row.buyer_avatar || row.avatar_url;
    try {
      const url = new URL(imageUrl);
      if (url.protocol === 'https:' || url.protocol === 'http:' && url.hostname === '127.0.0.1') {
        const image = el('img'); image.src = url.href; image.alt = ''; image.loading = 'lazy';
        image.referrerPolicy = 'no-referrer'; image.onerror = () => image.remove(); avatar.append(image);
      }
    } catch { /* Missing or invalid avatar uses the buyer initial. */ }
    const content = el('div', 'ops-buyer-copy'); content.append(el('strong', 'ops-buyer-name', name || ('买家 ' + String(row.buyer_id || '资料同步中'))));
    const id = button(code(row, kind), 'ops-code'); id.title = '复制完整编号：' + (fullId(row, kind) || '');
    id.setAttribute('aria-label', '复制' + (kind === 'orders' ? '完整平台订单号' : '完整报价编号')); id.onclick = () => copy(fullId(row, kind));
    content.append(id, el('span', 'ops-created', time(row.created_at))); box.append(avatar, content); return box;
  }
  function recordRow(row) {
    const tr = el('tr');
    const cells = Array.from({length: kind === 'orders' ? 7 : 6}, () => el('td')); tr.append(...cells);
    cells[0].append(buyer(row));
    const movie = el('strong', 'ops-film', row.movie || '影片待核对'); movie.title = row.movie || '';
    const cinema = el('span', 'ops-cinema', row.cinema || '影院待核对'); cinema.title = row.cinema || '';
    cells[1].append(movie, cinema, el('span', 'ops-show', row.show || '场次待核对'));
    const seats = el('span', 'ops-seats', row.seats?.length ? row.seats.join('、') : '座位待核对');
    cells[2].append(seats, el('span', 'ops-secondary', Number.isInteger(row.ticket_count) && row.ticket_count > 0 ? row.ticket_count + ' 张 · ' + (providers[row.provider] || '供应商待核对') : '张数待核对'));
    cells[3].append(el('strong', 'ops-money', money(kind === 'orders' ? row.amount_yuan : row.total_sell_yuan)),
      el('span', 'ops-secondary', kind === 'orders'
        ? row.platform_paid_yuan == null ? '实付金额待核对' : '平台实付 ' + money(row.platform_paid_yuan)
        : typeof row.unit_sell_yuan === 'number' ? money(row.unit_sell_yuan) + ' / 张' : '按总价结算'));
    if (kind === 'orders') {
      cells[4].append(costSummary(row));
      const edit = button('编辑成本', 'ops-edit-cost'); edit.disabled = loading || costSaving || costUncertain || !row.order_id;
      edit.setAttribute('aria-label', '编辑' + code(row, kind) + '的成本'); edit.onclick = () => openCost(row); cells[4].append(edit);
    }
    const statusCell = cells[kind === 'orders' ? 5 : 4];
    if (kind === 'orders') {
      statusCell.append(badge(row.payment_label || row.state_label || '付款状态待核对', uncertain(row) ? 'amber' : row.payment_state === 'CONFIRMED' ? 'green' : 'neutral'));
      if (row.state_label && row.state_label !== row.payment_label) statusCell.append(el('span', 'ops-secondary', row.state_label));
      for (const receipt of row.receipt_summary || []) statusCell.append(el('span', 'ops-secondary', receipt));
      if (row.reprice_status) statusCell.append(badge(repriceLabels[row.reprice_status] || row.reprice_status, ['UNKNOWN', 'FAILED', 'GATE_REJECTED'].includes(row.reprice_status) ? 'amber' : 'neutral'));
    } else statusCell.append(badge(row.status_label || row.status || '状态待核对', available(row) ? 'green' : 'neutral'));
    if (kind === 'quotes' && quotePricingWarning(row)) statusCell.append(badge(quotePricingWarning(row), 'amber'));
    if (row.read_only) statusCell.append(el('span', 'ops-readonly', '新客服 · 业务只读'));
    const detail = button('详情', 'ops-detail-button'); detail.setAttribute('aria-label', '查看' + code(row, kind) + '详情');
    detail.onclick = () => openDetail(row); cells.at(-1).append(detail); return tr;
  }
  function costSummary(row) {
    const cost = row.cost || {}, box = el('div', 'ops-cost-summary');
    box.append(el('span', 'ops-cost-total', (cost.estimated ? '预估成本 ' : '成本 ') + (Number.isSafeInteger(cost.cost_cents) ? centsMoney(cost.cost_cents)
      : cost.mode !== 'manual' && !Number.isSafeInteger(cost.deduction_cents) ? '待获取扣款' : '待核算')));
    box.append(el('strong', 'ops-profit' + (cost.profit_cents > 0 ? ' positive' : cost.profit_cents < 0 ? ' negative' : ''),
      Number.isSafeInteger(cost.profit_cents) ? (cost.profit_estimated ? '预估利润 ' : '利润 ') + centsMoney(cost.profit_cents) : '利润待核算'));
    box.append(el('span', 'ops-secondary', cost.mode === 'manual' ? '手填总成本' : row.provider === 'LIANGPIAO' ? cost.estimated ? (row.state_label === '已出票' ? '已出票，成本待核实' : '良票成本待核实') : '良票实际成交成本' : '自动 · 7.85折')); return box;
  }
  function render() {
    const quotes = data?.quotes || [], orders = data?.orders || [];
    const values = [orders.filter(uncertain).length, orders.filter(r => r.payment_state === 'UNPAID').length,
      orders.filter(r => r.payment_state === 'CONFIRMED' && !r.shipped && !r.platform_shipped_observed).length, quotes.filter(available).length];
    statNodes.forEach((node, i) => { node.textContent = data ? String(values[i]) : '—'; });
    table.dataset.kind = kind; head.replaceChildren(); const headerRow = el('tr');
    const columns = ['买家 / 记录', '影片与场次', '座位', '金额', ...(kind === 'orders' ? ['成本 / 利润'] : []), '状态与回执', ''];
    for (const text of columns) {
      const cell = el('th', '', text); cell.scope = 'col'; if (!text) cell.append(el('span', 'sr-only', '查看详情')); headerRow.append(cell);
    }
    head.append(headerRow);
    const rows = (data?.[kind] || []).filter(matches); const maxPage = Math.max(0, Math.ceil(rows.length / pageSize) - 1);
    page = Math.max(0, Math.min(page, maxPage)); body.replaceChildren();
    for (const row of rows.slice(page * pageSize, (page + 1) * pageSize)) body.append(recordRow(row));
    if (!rows.length) {
      const tr = el('tr'); const cell = el('td', 'ops-empty'); cell.colSpan = columns.length;
      cell.append(el('strong', '', loading ? '正在读取记录…' : data ? '没有符合条件的记录' : '等待连接记录源'),
        el('span', '', data ? '可以调整搜索词或状态筛选。' : '这里只展示服务端真实记录，不生成示例交易。'));
      tr.append(cell); body.append(tr);
    }
    count.textContent = rows.length ? `共 ${rows.length} 条 · 第 ${page + 1} / ${maxPage + 1} 页` : '0 条记录';
    previous.disabled = loading || page === 0; next.disabled = loading || page >= maxPage;
  }
  function detailValue(host, label, value, copyable = false) {
    const block = el('div', 'ops-detail-field'); block.append(el('dt', '', label));
    const content = el('dd', '', value == null || value === '' ? '—' : value);
    if (copyable && value) { const control = button('复制', 'ops-inline-button'); control.onclick = () => copy(value); content.append(control); }
    block.append(content); host.append(block);
  }
  function evidence(title, value) {
    const section = el('section', 'ops-evidence'); section.append(el('h3', '', title));
    section.append(el('pre', '', value && Object.keys(value).length ? JSON.stringify(value, null, 2) : '服务端未返回该项证据。'));
    return section;
  }
  function openDetail(row) {
    drawerTitle.textContent = kind === 'orders' ? '订单详情' : '报价详情'; drawerBody.replaceChildren();
    drawerBody.append(badge('业务记录只读，不发起改价、采购或出票', 'neutral'));
    if (kind === 'quotes' && quotePricingWarning(row)) drawerBody.append(badge(quotePricingWarning(row), 'amber'));
    const info = el('dl', 'ops-detail-fields');
    for (const [label, value, copyable] of [['平台订单号', row.platform_order_id, true], ['内部记录号', row.order_id, true],
      ['报价编号', row.quote_id, true], ['原始方案号', row.source_offer_id, true], ['买家', row.buyer_name || row.buyer_nickname],
      ['买家 ID', row.buyer_id, true], ['店铺 / 租户', [row.shop_id, row.tenant_id].filter(Boolean).join(' / ')],
      ['供应商', providers[row.provider] || row.provider], ['影片', row.movie], ['影院', row.cinema], ['场次', row.show],
      ['座位', row.seats?.join('、')], ['张数', row.ticket_count], ['整单金额', money(row.amount_yuan ?? row.total_sell_yuan)],
      ['平台实付', money(row.platform_paid_yuan)], ['创建时间', time(row.created_at)], ['最近查询', time(row.updated_at)],
      ['报价截止', time(row.expires_at)], ['报价规则', row.pricing_rule_id], ['规则版本', row.pricing_rule_revision]]) {
      if (kind === 'quotes' && ['平台订单号', '内部记录号', '平台实付', '最近查询'].includes(label)) continue;
      detailValue(info, label, value, copyable);
    }
    drawerBody.append(info);
    if (kind === 'orders') {
      const costSection = el('section', 'ops-detail-cost'); costSection.append(el('h3', '', '成本与利润'), costSummary(row));
      const edit = button('编辑成本'); edit.disabled = loading || costSaving || costUncertain || !row.order_id; edit.onclick = () => openCost(row);
      costSection.append(edit); drawerBody.append(costSection);
    }
    drawerBody.append(evidence('平台事实', actualFacts(row)), evidence('执行回执', receiptFacts(row)));
    if (!drawer.open) drawer.showModal(); close.focus();
  }
  function openCost(row) {
    if (costSaving || costUncertain || loading || !visible || !data?.orders.includes(row) || !row.order_id) return;
    editingOrder = row; costMode.value = row.cost?.mode === 'manual' ? 'manual' : 'auto';
    costMode.options[0].textContent = row.provider === 'LIANGPIAO' ? '自动：良票实际成交成本' : '自动：实际扣款 × 0.785';
    costNote.textContent = row.provider === 'LIANGPIAO' ? '良票成本不打折；接口缺少可确认的最终成本时，显示预估成本与预估利润，不代表良票尚未扣款或结算。' : '0.785 系数即 7.85 折。自动成本使用出票系统的真实扣款总额；没有扣款时不估算。';
    costOrderLabel.textContent = '平台订单号 ' + (row.platform_order_id || row.order_id);
    deduction.textContent = (row.provider === 'LIANGPIAO' ? '良票实际成交成本：' : '出票系统实际扣款：') + (Number.isSafeInteger(row.cost?.deduction_cents) ? centsMoney(row.cost.deduction_cents) : '待获取扣款');
    costInput.value = Number.isSafeInteger(row.cost?.cost_cents) ? (row.cost.cost_cents / 100).toFixed(2) : '';
    costInputWrap.hidden = costMode.value !== 'manual'; costError.hidden = true;
    costSave.disabled = false;
    if (drawer.open) drawer.close(); costDialog.showModal();
    (costMode.value === 'manual' ? costInput : costMode).focus();
  }
  async function saveCost() {
    if (costSaving || costUncertain || !editingOrder || !visible || !data?.orders.some(row => row.order_id === editingOrder.order_id)) return;
    const payload = {order_id: editingOrder.order_id, mode: costMode.value};
    if (!['auto', 'manual'].includes(payload.mode)) return;
    let scope;
    try { scope = costRequestScope(editingOrder); if (payload.mode === 'manual') payload.cost_cents = parseCostCents(costInput.value); }
    catch (error) { costError.textContent = error.message; costError.hidden = false; costInput.focus(); return; }
    costSaving = true; costError.hidden = true;
    requestVersion++; controller?.abort(); loading = false; controller = null;
    for (const item of [costSave, costCancel, costClose, costMode, costInput, reload]) item.disabled = true;
    costSave.textContent = '保存中…'; render();
    const writeController = new AbortController(), timeout = setTimeout(() => writeController.abort(), 20000);
    try {
      let response;
      try { response = await apiFetch('api/records/cost', {method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(payload), signal: writeController.signal}, scope); }
      catch { costUncertain = true; throw Error('保存结果尚未确认，请关闭窗口后刷新记录核对，再继续修改。'); }
      if (!response.ok) {
        if (response.status >= 500) costUncertain = true;
        if ([401, 403].includes(response.status)) { data = null; costDialog.close(); }
        throw Error(costUncertain ? '保存结果尚未确认，请关闭窗口后刷新记录核对，再继续修改。'
          : [401, 403].includes(response.status) ? '请从鱼麦多插件入口重新打开后维护成本。'
          : '成本未保存（HTTP ' + response.status + '），请核对后重试。');
      }
      costDialog.close(); editingOrder = null; toast('成本已保存，正在读取最新利润');
    } catch (error) {
      costError.textContent = error.message; costError.hidden = false;
      if (!costDialog.open) toast(error.message);
    } finally {
      clearTimeout(timeout); costSaving = false;
      for (const item of [costCancel, costClose, costMode, costInput, reload]) item.disabled = false;
      costSave.disabled = costUncertain; costSave.textContent = '保存成本';
      reload.textContent = '刷新';
      root.setAttribute('aria-busy', 'false'); render();
    }
    if (!editingOrder && visible) await load();
  }
  async function load() {
    if (loading || costSaving || !visible) return;
    const version = ++requestVersion; loading = true; controller = new AbortController();
    const activeController = controller;
    const timeout = setTimeout(() => activeController.abort(), 20000);
    reload.disabled = true; reload.textContent = '读取中…'; root.setAttribute('aria-busy', 'true');
    render();
    try {
      const response = await apiFetch('api/records', {signal: controller.signal});
      if ([401, 403].includes(response.status)) data = null;
      if (!response.ok) throw Error([401, 403].includes(response.status)
        ? '请从鱼麦多插件入口打开，以读取当前店铺的真实记录。' : '记录读取失败（HTTP ' + response.status + '），请稍后重试。');
      const result = await response.json();
      const invalid = row => !row || typeof row !== 'object' || Array.isArray(row)
        || row.seats != null && (!Array.isArray(row.seats) || row.seats.some(s => typeof s !== 'string'))
        || row.status_label != null && typeof row.status_label !== 'string';
      if (!result || !Array.isArray(result.quotes) || !Array.isArray(result.orders)
        || result.quotes.some(invalid) || result.orders.some(invalid)) throw Error('服务端返回的记录格式不完整，请刷新重试。');
      if (version !== requestVersion || !visible) return;
      data = result; costUncertain = false; lastRead = Date.now(); message.hidden = true;
      const scope = result.scope || {};
      scopeLabel.textContent = (scope.shop_name || (scope.shop_id ? '店铺 ' + scope.shop_id : '当前授权店铺')) + ' · 真实记录，成本可维护';
      updated.textContent = '更新于 ' + time(result.updated_at || new Date().toISOString());
    } catch (error) {
      if (version !== requestVersion) return;
      message.textContent = error.name === 'AbortError' ? '记录读取超时，请刷新重试。' : error.message || '记录读取失败，请刷新重试。'; message.hidden = false;
      message.setAttribute('role', 'alert');
      if (data) updated.textContent = '刷新失败 · 以下为上次读取记录';
      else scopeLabel.textContent = '记录暂不可读取';
    } finally {
      clearTimeout(timeout);
      if (version === requestVersion) {
        loading = false; controller = null; reload.disabled = false; reload.textContent = '刷新';
        root.setAttribute('aria-busy', 'false'); render();
      }
    }
  }
  function setVisible(value) {
    visible = value;
    if (visible) { if (!data || Date.now() - lastRead >= 15000) load(); }
    else {
      requestVersion++; controller?.abort(); controller = null; loading = false;
      reload.disabled = false; reload.textContent = '刷新'; root.setAttribute('aria-busy', 'false');
      if (drawer.open) drawer.close();
      if (costDialog.open && !costSaving) costDialog.close();
    }
  }
  const timer = setInterval(() => { if (visible && !document.hidden) load(); }, 15000);
  const visibilityChanged = () => { if (!document.hidden && visible && Date.now() - lastRead >= 15000) load(); };
  document.addEventListener('visibilitychange', visibilityChanged);
  updateTabs(); updateStatusOptions(); render();
  return {setVisible, refresh: load, destroy() {
    setVisible(false); clearInterval(timer); drawer.remove(); costDialog.remove(); document.removeEventListener('visibilitychange', visibilityChanged);
  }};
}
