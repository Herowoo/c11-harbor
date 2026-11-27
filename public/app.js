import { calendarDays, chinaMonth, chinaToday, recentSevenDays, shiftMonth } from './mileage-view.js';

let csrf = null;
let mileageMonth = chinaMonth();
let mileageView = 'calendar';
let mileageSelection = null;
let chargeStatsMonth = null;
const $ = id => document.getElementById(id);
const date = value => value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '--';
const fmt = (value, unit = '') => value === null || value === undefined ? '--' : `${value}${unit}`;
const remaining = minutes => minutes === null || minutes === undefined ? '车辆未上报'
  : minutes < 60 ? `约 ${minutes} 分钟` : `约 ${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分钟`;
const renewal = event => !event ? '尚未发生'
  : `${date(event.at)} · ${({ 'gateway-refresh': '网关续期', 'legacy-refresh': '旧会话续期',
    'gateway-exchange': '网关交换' })[event.stage] || (event.kind === 'gateway' ? '网关' : '旧会话')} · ${event.ok ? '成功' : `失败（${event.code || 'ERROR'}${event.businessCode ? ` / 业务码 ${event.businessCode}` : ''}）`}`;
async function api(path, method = 'GET', payload) {
  const response = await fetch(path, { method, credentials: 'same-origin', headers: {
    ...(payload ? { 'Content-Type': 'application/json' } : {}), ...(method !== 'GET' ? { 'x-harbor-csrf': csrf } : {}) },
    ...(payload ? { body: JSON.stringify(payload) } : {}) });
  const value = await response.json();
  if (!response.ok) throw new Error(value.error || '请求失败');
  return value;
}
const message = (id, content) => { $(id).textContent = content || ''; };
const mileageDetail = row => row ? `${row.day}${row.provisional ? '（进行中）' : ''} · 当日 ${fmt(row.distanceKm, ' km')} · 日末总里程 ${fmt(row.odometerEndKm, ' km')}${row.odometerQuality === 'inferred' ? '（按前日推断）' : ''}` : '';
const chargeClock = value => new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
const chargeDetail = event => {
  const duration = Math.max(0, Math.round((event.endedAt - event.startedAt) / 60000));
  return `${event.type || '充电'} · ${chargeClock(event.startedAt)}—${event.ongoing ? '仍在充电（最近观测 ' : ''}${chargeClock(event.endedAt)}${event.ongoing ? '）' : ''} · 观测时长约 ${Math.floor(duration / 60)} 小时 ${duration % 60} 分钟 · ${event.energyKwh === null ? '充电度数无法可靠估算' : `观测区间约 ${event.energyKwh} 度`}${event.startSoc !== null && event.endSoc !== null ? ` · 电量 ${event.startSoc}%→${event.endSoc}%` : ''}`;
};
function renderMileage(monthRows, recentRows, chargeEvents = []) {
  const calendar = mileageView === 'calendar';
  $('calendarView').hidden = !calendar; $('chartView').hidden = calendar;
  $('calendarTab').setAttribute('aria-pressed', String(calendar));
  $('chartTab').setAttribute('aria-pressed', String(!calendar));
  $('monthLabel').textContent = `${mileageMonth.slice(0, 4)} 年 ${Number(mileageMonth.slice(5))} 月`;
  $('monthNext').disabled = mileageMonth >= chinaMonth();
  const monthTotal = Math.round(monthRows.reduce((sum, row) => sum + row.distanceKm, 0) * 10) / 10;
  $('monthSummary').textContent = monthRows.length ? `已记录 ${monthRows.length} 天 · 合计 ${monthTotal} km` : '本月暂无里程记录';
  const cells = calendarDays(mileageMonth, monthRows);
  const eventsFor = day => chargeEvents.filter(event => event.day === day);
  if (!mileageSelection || !cells.some(cell => cell?.day === mileageSelection && (cell.row || eventsFor(cell.day).length))) {
    mileageSelection = cells.find(cell => cell?.isToday && (cell.row || eventsFor(cell.day).length))?.day || [...cells].reverse().find(cell => cell?.row || eventsFor(cell?.day).length)?.day || null;
  }
  $('calendarGrid').replaceChildren(...cells.map(cell => {
    if (!cell) { const gap = document.createElement('span'); gap.className = 'calendar-gap'; return gap; }
    const button = document.createElement('button'); button.type = 'button'; button.className = 'calendar-cell';
    button.classList.toggle('has-data', Boolean(cell.row)); button.classList.toggle('today', cell.isToday);
    const events = eventsFor(cell.day);
    button.setAttribute('aria-label', `${cell.row ? mileageDetail(cell.row) : `${cell.day} · ${cell.isFuture ? '尚未到来' : '无里程记录'}`}${events.length ? ` · ${events.length} 次充电` : ''}`);
    button.setAttribute('aria-pressed', String(cell.day === mileageSelection));
    const number = document.createElement('span'); number.textContent = String(cell.number);
    const distance = document.createElement('b'); distance.textContent = cell.row ? `${cell.row.distanceKm} km` : cell.isFuture ? '' : '—';
    button.append(number, distance);
    if (events.length) { const bolt = document.createElement('span'); bolt.className = 'charge-bolt'; bolt.textContent = events.length > 1 ? `⚡${events.length}` : '⚡'; button.append(bolt); }
    if (cell.row || events.length) button.addEventListener('click', () => { mileageSelection = cell.day; renderMileage(monthRows, recentRows, chargeEvents); });
    else button.disabled = true;
    return button;
  }));
  const detail = $('mileageDetail'); detail.replaceChildren();
  const mileageLine = document.createElement('div');
  mileageLine.textContent = mileageSelection ? mileageDetail(monthRows.find(row => row.day === mileageSelection)) || `${mileageSelection} · 无里程记录`
    : '本月尚无记录；NAS 只可回填官方提供的近 7 日，充电事件从本次更新后开始记录。';
  detail.append(mileageLine);
  if (mileageSelection) for (const event of eventsFor(mileageSelection)) {
    const line = document.createElement('div'); line.className = 'charge-detail'; line.textContent = `⚡ ${chargeDetail(event)}`; detail.append(line);
  }
  const seven = recentSevenDays(recentRows);
  $('sevenDayChart').setAttribute('aria-label', seven.map(item => `${item.day} ${item.row ? `${item.row.distanceKm} km` : '无记录'}`).join('；'));
  const max = Math.max(1, ...seven.map(day => day.row?.distanceKm || 0));
  $('sevenDayChart').replaceChildren(...seven.map(item => {
    const column = document.createElement('div'); column.className = 'chart-column';
    const value = document.createElement('b'); value.textContent = item.row ? `${item.row.distanceKm}${item.row.provisional ? '*' : ''}` : '—';
    const track = document.createElement('div'); track.className = 'chart-track';
    const bar = document.createElement('span'); bar.className = 'chart-bar';
    bar.classList.toggle('missing', !item.row);
    bar.style.height = item.row ? `${Math.max(4, item.row.distanceKm / max * 100)}%` : '0';
    track.append(bar);
    const label = document.createElement('small'); label.textContent = item.day.slice(5).replace('-', '/');
    column.title = item.row ? mileageDetail(item.row) : `${item.day} · 无记录`;
    column.append(value, track, label); return column;
  }));
  const known = seven.filter(item => item.row);
  const total = Math.round(known.reduce((sum, item) => sum + item.row.distanceKm, 0) * 10) / 10;
  $('chartSummary').textContent = known.length ? `近 7 日已记录 ${known.length} 天 · 合计 ${total} km${known.some(item => item.row.provisional) ? '；* 今天进行中' : ''}${known.length < 7 ? '；缺失日期未按 0 km 计算' : ''}` : '近 7 日暂无记录';
}
async function loadMileage() {
  const requestedMonth = mileageMonth;
  const [recent, month, charges] = await Promise.all([
    api('/api/daily-mileage'), api(`/api/daily-mileage?month=${encodeURIComponent(requestedMonth)}`),
    api(`/api/charge-events?month=${encodeURIComponent(requestedMonth)}`)
  ]);
  if (requestedMonth !== mileageMonth) return;
  $('mileageSync').textContent = recent.error ? `同步需检查：${recent.error} · 上次成功 ${date(recent.lastSuccessAt)}`
    : recent.syncing ? '正在同步官方里程…' : `最近同步成功 ${date(recent.lastSuccessAt)}`;
  renderMileage(month.days, recent.days, charges.events);
  await loadChargeStats(requestedMonth);
}
async function loadChargeStats(month) {
  try {
    const stats = await api(`/api/charge-stats?month=${encodeURIComponent(month)}`);
    if (month !== mileageMonth) return;
    if (chargeStatsMonth !== month || !stats.sites.length) {
      $('chargeMap').hidden = true;
      $('chargeMap').removeAttribute('src');
    }
    chargeStatsMonth = month;
    $('chargeStatsMonth').textContent = month;
    const { points, sites, factor } = stats;
    $('chargeStatsSummary').textContent = points.length
      ? `${points.length} 个充电区间 · kWh/100 km（估算）· 容量保留系数 ${factor}`
      : '暂无可计算区间，需要两次相邻的完整充电记录和结束里程。';
    const canvas = $('chargeTrend');
    canvas.hidden = $('chargePoints').hidden = points.length === 0;
    $('chargePointList').replaceChildren(...points.map(point => {
      const li = document.createElement('li');
      li.textContent = `${point.day} · ${point.km} km · ${point.rate} kWh/100 km`;
      return li;
    }));
    if (points.length) drawChargeTrend(canvas, points);
    $('chargeMapLoad').hidden = !sites.length || !stats.mapAvailable;
    $('chargeMapInfo').textContent = !sites.length ? '本月暂无带定位的充电记录。' : !stats.mapAvailable
      ? '配置高德 Web 服务 Key 后可加载地图。' : `加载时会向高德发送站点坐标。${sites.length > 10 ? '地图标出前 10 个站点。' : ''}`;
    $('chargeSiteList').replaceChildren(...sites.map(site => {
      const li = document.createElement('li');
      li.textContent = `${site.coordinate} · ${site.count} 次 · ${site.energyKwh === null ? '电量缺失' : `已记录 ${site.measuredCount} 次，约 ${site.energyKwh} kWh`}`;
      return li;
    }));
  } catch {
    if (month !== mileageMonth) return;
    $('chargeStatsSummary').textContent = '充电统计暂不可用。';
    $('chargeTrend').hidden = $('chargePoints').hidden = $('chargeMapLoad').hidden = $('chargeMap').hidden = true;
    $('chargeSiteList').replaceChildren();
  }
}
function drawChargeTrend(canvas, points) {
  const ctx = canvas.getContext('2d');
  const { width, height } = canvas;
  const left = 50, top = 20, right = width - 50, bottom = height - 38;
  const max = Math.max(5, Math.ceil(Math.max(...points.map(p => p.rate)) / 5) * 5);
  const chartPoints = points.map((point, i) => ({
    x: points.length === 1 ? (left + right) / 2 : left + (right - left) * i / (points.length - 1),
    y: bottom - (bottom - top) * point.rate / max
  }));
  ctx.clearRect(0, 0, width, height);
  ctx.font = '17px system-ui';
  ctx.fillStyle = '#b4dfff'; ctx.strokeStyle = '#45647c'; ctx.lineWidth = 1; ctx.textAlign = 'right';
  for (const step of [0, 0.5, 1]) {
    const y = bottom - (bottom - top) * step;
    ctx.fillText(String(max * step), left - 8, y + 5);
    ctx.beginPath(); ctx.moveTo(left, y); ctx.lineTo(right, y); ctx.stroke();
  }
  ctx.strokeStyle = '#66baff'; ctx.lineWidth = 3;
  ctx.beginPath();
  chartPoints.forEach(({ x, y }, i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y));
  ctx.stroke();
  ctx.fillStyle = '#66baff';
  for (const { x, y } of chartPoints) { ctx.beginPath(); ctx.arc(x, y, 5, 0, 2 * Math.PI); ctx.fill(); }
  ctx.textAlign = 'center';
  ctx.fillText(points[0].day.slice(5), chartPoints[0].x, height - 10);
  if (points.length > 1) ctx.fillText(points.at(-1).day.slice(5), chartPoints.at(-1).x, height - 10);
}
async function load() {
  try {
    if (!csrf) csrf = (await api('/api/session')).csrf;
    $('loginPanel').hidden = true; $('dashboard').hidden = false; $('logout').hidden = false;
    const state = await api('/api/state');
    const s = state.status;
    $('connection').textContent = state.connected ? '车辆已接入' : '等待车辆接入';
    $('vehicle').textContent = state.vehicle || '零跑 C11';
    $('soc').textContent = fmt(s?.soc);
    $('range').textContent = fmt(s?.range, ' km');
    $('mileage').textContent = fmt(s?.mileage, ' km');
    $('lock').textContent = s?.locked === null || s?.locked === undefined ? '未知' : s.locked ? '已锁车' : '未锁车';
    $('ac').textContent = s?.ac === null || s?.ac === undefined ? '未知' : s.ac ? '已开启' : '已关闭';
    $('drive').textContent = s ? s.driving ? '车辆行驶中' : '车辆未行驶' : '行驶状态 --';
    $('interiorTemperature').textContent = fmt(s?.interiorTemperature, ' ℃');
    const charge = s?.charging;
    $('chargeStatus').textContent = charge?.label || '暂无充电数据';
    $('chargeStatus').classList.toggle('warning', charge?.state === 3);
    $('chargeType').textContent = charge?.type || '充电类型未上报';
    $('chargePower').textContent = charge?.powerKw === null || charge?.powerKw === undefined ? '-- kW' : `${charge.powerKw.toFixed(1)} kW`;
    $('chargeRemaining').textContent = charge?.state === 2 ? '充电完成' : charge?.isCharging ? remaining(charge.remainingMinutes) : '--';
    $('chargeFinishAt').textContent = charge?.estimatedFinishAt ? new Date(charge.estimatedFinishAt).toLocaleString('zh-CN', {
      month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }) : '--';
    $('tires').replaceChildren(...(s?.tires?.length ? s.tires : ['左前', '右前', '左后', '右后'].map(label => ({ label }))).map(tire => {
      const cell = document.createElement('div'); cell.className = 'tire';
      cell.classList.toggle('warning', tire.warning === true);
      const label = document.createElement('span'); label.textContent = tire.label;
      const pressure = document.createElement('b'); pressure.textContent = fmt(tire.pressureKpa);
      const state = document.createElement('small'); state.textContent = tire.warning === true ? '车端异常提示'
        : tire.pressureKpa === null || tire.pressureKpa === undefined ? '未上报' : 'kPa';
      cell.append(label, pressure, state); return cell;
    }));
    const health = state.authHealth || {};
    $('appVersion').textContent = `v${state.version || '--'}${state.revision ? ` · ${state.revision.slice(0, 7)}` : ''}`;
    $('lastSuccessfulPoll').textContent = date(health.lastSuccessfulPollAt);
    $('lastRenewal').textContent = renewal(health.lastRenewal);
    $('lastGatewayAttempt').textContent = renewal(health.lastGatewayAttempt);
    $('lastLegacyAttempt').textContent = renewal(health.lastLegacyAttempt);
    $('refreshTokenPresence').textContent = `网关 ${health.gatewayRefreshTokenPresent ? '有' : '无'} · 旧会话 ${health.legacyRefreshTokenPresent ? '有' : '无'}`;
    $('lastSuccessfulRenewal').textContent = renewal(health.lastSuccessfulRenewal);
    $('gatewayExpiry').textContent = date(health.gatewayExpiresAt);
    $('renewalCounts').textContent = `网关 ${health.gatewayRenewals || 0} 次 · 旧会话 ${health.legacyRenewals || 0} 次`;
    const diagnostic = health.lastReadDiagnostics;
    const diagnosticLabels = { soc: '电量', range: '续航', mileage: '里程', speed: '速度', gear: '挡位',
      driving: '行驶状态', locked: '锁车状态', ac: '空调状态', interiorTemperature: '车内温度',
      tires: '胎压', charging: '充电信息', position: '位置' };
    const saveReasons = { saved: '已保存新采样', snapshot_refreshed: '已更新快照：车端时间戳相同，不新增历史采样', same_timestamp: '未保存：车端时间戳相同',
      older_timestamp: '未保存：车端时间戳更早', not_saved: '未保存：需检查' };
    $('diagQuery').textContent = diagnostic ? date(diagnostic.queriedAt) : '等待新版首次读取';
    $('diagReported').textContent = diagnostic ? diagnostic.timestampMissing ? '时间缺失或无效（不能认定为新上报）' : date(diagnostic.reportedAt) : '--';
    $('diagPrevious').textContent = date(diagnostic?.previousReportedAt);
    $('diagSaved').textContent = diagnostic ? `${saveReasons[diagnostic.reason] || '未知'}${diagnostic.timestampMissing ? '；当前归一化时间使用接收时间' : ''}` : '--';
    $('diagChanges').textContent = diagnostic ? diagnostic.previousReportedAt === null ? '首次采样，无对比基准'
      : diagnostic.changedFields.length ? diagnostic.changedFields.map(field => diagnosticLabels[field] || '未知字段').join('、') : '无变化' : '--';
    $('diagTimes').textContent = diagnostic ? diagnostic.timestampCandidates.map(item => `${item.field}.sts：${date(item.time)}`).join('；') : '--';
    $('position').textContent = s?.position ? `坐标 ${s.position.latitude.toFixed(5)}, ${s.position.longitude.toFixed(5)}` : '暂无可用坐标';
    if (s?.position) {
      const locationTime = s.sourceTime;
      api('/api/address').then(value => {
        if (value.address && value.sourceTime === locationTime) $('position').textContent = value.address;
      }).catch(() => {});
    }
    const age = s ? Math.round((Date.now() - s.sourceTime) / 60000) : null;
    $('freshness').textContent = age === null ? '暂无车况' : s.stale || age > 10 ? age > 10 ? `旧数据 · ${age} 分钟前` : '车端时间待核对' : '车况已更新';
    $('updated').textContent = s ? `车辆上报 ${date(s.sourceTime)} · 收到于 ${date(s.receivedAt)}` : '尚未取得车况';
    $('controlState').textContent = state.lastCommand ? `${state.lastCommand.status} · ${state.lastCommand.message}` : state.controlEnabled ? '操作需要四位车辆操作密码' : '控制功能默认关闭，完成只读验证后可在 NAS 上开启。';
    $('climateButton').disabled = !state.controlEnabled || !state.connected;
    $('setup').hidden = state.connected; $('disconnect').hidden = !state.connected;
    $('pairSetup').hidden = state.connected;
    if (state.lastError) $('connection').textContent = `需检查 · ${state.lastError}`;
    await loadMileage();
  } catch (error) {
    if (error.message.includes('请登录')) { csrf = null; $('loginPanel').hidden = false; $('dashboard').hidden = true; $('logout').hidden = true; }
    else message('setupMessage', error.message);
  }
}
async function submit(id, callback, output = 'setupMessage') {
  $(id).addEventListener('submit', async event => { event.preventDefault(); message(output, '正在处理…');
    try { await callback(); message(output, '已完成'); await load(); }
    catch (error) { message(output, error.message); }
  });
}
submit('loginForm', async () => {
  const value = await api('/api/login', 'POST', { password: $('password').value });
  csrf = value.csrf; $('password').value = '';
}, 'loginError');
submit('smsForm', async () => api('/api/vehicle/sms', 'POST', { phone: $('phone').value }));
submit('vehicleLoginForm', async () => api('/api/vehicle/login', 'POST', { phone: $('phone').value,
  smsCode: $('smsCode').value, smDeviceId: $('smId').value }));
submit('importForm', async () => api('/api/vehicle/import', 'POST', JSON.parse($('sessionJson').value)));
$('pairStart').addEventListener('click', async () => {
  try {
    const result = await api('/api/pair/start', 'POST');
    $('pairInfo').textContent = `在零跑智控「我的 → 配对 NAS」输入地址 ${result.url} 和配对码 ${result.code}。5 分钟内有效，仅可使用一次。`;
  } catch (error) { message('pairInfo', error.message); }
});
$('importFile').addEventListener('click', async () => {
  message('importFileInfo', '正在验证登录文件…');
  try {
    await api('/api/vehicle/import-file', 'POST');
    message('importFileInfo', '导入成功，请删除 import 文件夹中的明文登录文件。');
    await load();
  } catch (error) { message('importFileInfo', error.message); }
});
submit('climateForm', async () => {
  if (!confirm(`确认开启车辆空调，设为 ${$('temp').value}℃？`)) { message('controlState', '已取消'); return; }
  const result = await api('/api/climate', 'POST', { action: 'on', temperature: Number($('temp').value), pin: $('pin').value,
    confirm: '执行空调指令' });
  $('pin').value = '';
  for (let i = 0; i < 24; i++) {
    await new Promise(resolve => setTimeout(resolve, 1500));
    const state = await api(`/api/commands/${result.id}`);
    message('controlState', `${state.status} · ${state.message}`);
    if (state.status !== '处理中') break;
  }
  await load();
}, 'controlState');
$('refresh').addEventListener('click', async () => { message('updated', '正在刷新…'); try { await api('/api/refresh', 'POST'); await load(); } catch (e) { message('updated', e.message); } });
$('mileageRefresh').addEventListener('click', async () => { message('mileageSync', '正在同步…'); try { await api('/api/daily-mileage/refresh', 'POST'); await load(); } catch (e) { message('mileageSync', e.message); } });
$('calendarTab').addEventListener('click', () => { mileageView = 'calendar'; void loadMileage(); });
$('chartTab').addEventListener('click', () => { mileageView = 'chart'; void loadMileage(); });
$('monthPrev').addEventListener('click', () => { mileageMonth = shiftMonth(mileageMonth, -1); mileageSelection = null; void loadMileage(); });
$('monthNext').addEventListener('click', () => { if (mileageMonth >= chinaMonth()) return; mileageMonth = shiftMonth(mileageMonth, 1); mileageSelection = null; void loadMileage(); });
$('chargeMapLoad').addEventListener('click', () => {
  const map = $('chargeMap');
  map.hidden = false;
  map.src = `/api/charge-stats/map?month=${encodeURIComponent(chargeStatsMonth)}`;
});
$('chargeMap').addEventListener('error', () => {
  $('chargeMap').hidden = true;
  $('chargeMapInfo').textContent = '高德地图加载失败。';
});
$('disconnect').addEventListener('click', async () => { if (!confirm('断开车辆接入？历史日志会保留。')) return;
  try { await api('/api/vehicle/disconnect', 'POST'); await load(); } catch (e) { message('setupMessage', e.message); } });
$('logout').addEventListener('click', async () => { try { await api('/api/logout', 'POST'); } finally { csrf = null; await load(); } });
load(); setInterval(() => { if (csrf) void load(); }, 30_000);
