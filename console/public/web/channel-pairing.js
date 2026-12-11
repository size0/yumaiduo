(() => {
  const panel = document.getElementById('channel-pairing');
  if (!panel) return;
  const pairing = new URLSearchParams(location.search).get('pairing');
  const status = panel.querySelector('[data-status]');
  const approve = panel.querySelector('[data-approve]');
  if (!pairing || !/^pair1_[a-f0-9]{32}$/.test(pairing)) return;
  panel.querySelector('[data-request]').hidden = false;
  panel.scrollIntoView({block: 'center'});
  const base = window.__DSH_BASE__ || '/';
  const endpoint = base + 'api/channel-pairings/' + pairing;
  const read = async () => {
    try {
      const response = await fetch(endpoint);
      if (!response.ok) throw new Error();
      const data = await response.json();
      const label = data.account.platform === 'taobao' ? '淘宝' : '拼多多';
      status.textContent = `${label}：${data.account.display_name}\n登录电脑：${data.account.device_name}\n请确认这是你自己的店铺和电脑。关联后自动回复默认关闭，可在店铺列表开启。`;
      approve.hidden = data.state !== 'PENDING';
    } catch {
      status.textContent = '请先登录控制台管理员账号，再从连接助手打开关联申请；申请超过 5 分钟需重新发起。';
      approve.hidden = true;
    }
  };
  approve.onclick = async () => {
    approve.disabled = true;
    try {
      const response = await fetch(endpoint + '/approve', {method: 'POST',
        headers: {'Content-Type': 'application/json'}, body: '{}'});
      if (!response.ok) throw new Error();
      approve.hidden = true;
      status.textContent = '已批准此设备关联，等待连接器领取凭据并核验账号。尚不代表消息已接通。';
      window.setTimeout(() => window.dispatchEvent(new Event('ticket-account-approved')), 4000);
    } catch {
      status.textContent = '未确认批准成功。请刷新核实申请状态，不要重复提交。';
    }
  };
  read();
})();
