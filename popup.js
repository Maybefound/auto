const $ = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));
const send = (type, extra = {}) => chrome.runtime.sendMessage(Object.assign({ type }, extra));
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ridNum = rid => Number(String(rid || '').replace(/\D/g, '')) || 0;

/* ---------- 界面自适应（按屏幕分辨率等比缩放） ---------- */
function autoScale() {
  const sw = (window.screen && screen.width) || 1920;
  const sh = (window.screen && screen.height) || 1080;
  return Math.max(0.9, Math.min(1.15, Math.min(sw / 1920, sh / 1080)));
}
function applyScale(manual) {
  const s = manual > 0 ? Math.max(0.8, Math.min(1.4, manual)) : autoScale();
  document.documentElement.style.setProperty('--s', String(+s.toFixed(3)));
}
applyScale(0);
/* 版本号直接取 manifest，升级后无需手改 HTML */
try { $('#appVersion').textContent = 'v' + chrome.runtime.getManifest().version; } catch (e) {}

let state = { cfg: null, hosts: [], logs: [], progress: null, lastAutoDate: null, lastAutoCheck: null, login: undefined, hostUpdated: null, backpacks: {}, updateInfo: null };
let activeTab = 'hosts';
let renderTimer = null;
let groupFilter = '__all__';   // '__all__' | '__none__' | 分组名
let editingRid = '';

/* ---------- 分组 / 备注 ---------- */
const groupOf = rid => (state.cfg.hostGroups || {})[rid] || '';
const noteOf = rid => (state.cfg.notes || {})[rid] || '';
function sortedHosts() {
  const pinned = state.cfg.pinned || {};
  const rank = rid => (pinned[rid] == null ? 1e9 : +pinned[rid]);
  const order = new Map(state.hosts.map((h, i) => [h.rid, i]));
  return state.hosts.slice().sort((a, b) =>
    (rank(a.rid) - rank(b.rid)) || (ridNum(a.rid) - ridNum(b.rid)) || (order.get(a.rid) - order.get(b.rid)));
}
function visibleHosts() {
  const q = ($('#search').value || '').trim().toLowerCase();
  return sortedHosts().filter(h => {
    const g = groupOf(h.rid);
    if (groupFilter === '__none__' ? !!g : (groupFilter !== '__all__' && g !== groupFilter)) return false;
    if (!q) return true;
    return h.nickname.toLowerCase().includes(q) || h.rid.includes(q) || noteOf(h.rid).toLowerCase().includes(q);
  });
}
function renderGroupFilter() {
  const sel = $('#groupFilter');
  const groups = state.cfg.groups || [];
  const counts = {};
  let grouped = 0;
  for (const h of state.hosts) {
    const g = groupOf(h.rid);
    if (g) { counts[g] = (counts[g] || 0) + 1; grouped++; }
  }
  const html = [
    `<option value="__all__">全部分组 (${state.hosts.length})</option>`,
    `<option value="__none__">未分组 (${state.hosts.length - grouped})</option>`
  ].concat(groups.map(g => `<option value="${esc(g)}">${esc(g)} (${counts[g] || 0})</option>`)).join('');
  if (sel.innerHTML !== html) sel.innerHTML = html;
  if (groupFilter !== '__all__' && groupFilter !== '__none__' && !groups.includes(groupFilter)) groupFilter = '__all__';
  sel.value = groupFilter;
}
function groupCountText() {
  const n = (state.cfg.groups || []).length;
  if (!n) return '未创建分组';
  return `已建 ${n} 个分组 · ${Object.keys(state.cfg.hostGroups || {}).length} 位主播已分组`;
}

/* ---------- 配置 ---------- */
async function patchCfg(patch) {
  Object.assign(state.cfg, patch);
  await send('SAVE_CFG', { patch });
  renderSummary();
  renderMode();
  renderHint();
}

/* ---------- 渲染 ---------- */
function renderBadge() {
  const b = $('#loginBadge');
  if (state.login === true) { b.textContent = '已登录'; b.className = 'badge on'; }
  else if (state.login === false) { b.textContent = '未登录 · 请登录斗鱼'; b.className = 'badge off'; }
  else { b.textContent = '待刷新'; b.className = 'badge'; }
}
function renderMode() {
  const auto = !!state.cfg.autoEnabled;
  const r = $$('input[name=mode]').find(x => x.value === (auto ? 'auto' : 'manual'));
  if (r) r.checked = true;
  $('#autoTimeInline').hidden = !auto;
  $('#autoTimeQuick').value = state.cfg.autoTime || '09:00';
  $('#sAutoEnabled').checked = auto;
}
function summaryData() {
  const sel = state.cfg.selected || {};
  const ids = Object.keys(sel);
  let expect = 0, unknown = 0;
  for (const rid of ids) {
    if (sel[rid] === 'all' || sel[rid] === 'rest') {
      if (sel[rid] === 'rest') { unknown++; continue; } // 剩余额度取决于前面主播送了多少
      const h = state.hosts.find(x => x.rid === rid);
      if (h && h.glow != null) expect += +h.glow; else unknown++;
    } else expect += +sel[rid] || 0;
  }
  return { count: ids.length, expect, unknown };
}
function renderSummary() {
  const s = summaryData();
  const p = Object.keys(state.cfg.pinned || {}).length;
  const dbl = state.hosts.filter(h => h.double).length;
  $('#summary').textContent = `已选 ${s.count} 位 · 预计 ${s.expect} 根${s.unknown ? '（含全部/剩余额度 ' + s.unknown + ' 位）' : ''}${p ? ' · 已置顶 ' + p + ' 位' : ''}${dbl ? ' · 双倍 ' + dbl + ' 位' : ''}`;
  const btn = $('#btnUnpinAll');
  btn.hidden = !p;
  btn.textContent = `取消全部置顶 (${p})`;
}
function renderHint() {
  const s = summaryData();
  const auto = state.cfg.autoEnabled;
  $('#autoHint').innerHTML = auto
    ? `每日 <b>${esc(state.cfg.autoTime)}</b> 起自动检测 · 额度到账即送 · 已选 ${s.count} 位`
    : `关注 ${state.hosts.length} 位 · 已选 ${s.count} 位 · 点「立即一键赠送」按勾选数量送出`;
}
function renderHosts() {
  renderGroupFilter();
  const sel = state.cfg.selected || {};
  const locked = state.cfg.locked || {};
  const pinned = state.cfg.pinned || {};
  const list = visibleHosts();
  const box = $('#hostList');
  if (!list.length) {
    box.innerHTML = state.hosts.length ? '<div class="empty">没有匹配的主播</div>' : '<div class="empty">点击「刷新关注」获取主播列表</div>';
    return;
  }
  box.innerHTML = list.map(h => {
    const on = sel[h.rid] !== undefined;
    const all = sel[h.rid] === 'all';
    const rest = sel[h.rid] === 'rest';
    const mode = all || rest;   // 数量改为模式值，输入框禁用
    const val = mode ? '' : (on ? sel[h.rid] : state.cfg.defaultCount || 1);
    const avatarInner = h.avatar
      ? `<img class="avatar" src="${esc(h.avatar)}" referrerpolicy="no-referrer">`
      : '<span class="avatar ph">?</span>';
    const avatar = `<a class="avatar-link" href="https://www.douyu.com/${esc(h.rid)}" target="_blank" rel="noopener" title="打开 ${esc(h.nickname)} 的直播间">${avatarInner}</a>`;
    const isPin = pinned[h.rid] != null;
    const g = groupOf(h.rid), note = noteOf(h.rid);
    return `<div class="host ${on ? 'checked' : ''} ${isPin ? 'pinned' : ''}" data-rid="${h.rid}">
      <input type="checkbox" class="hcheck" ${on ? 'checked' : ''}>
      ${avatar}
      <div class="hinfo">
        <div class="hname" title="${esc(h.nickname)}${note ? ' · ' + esc(note) : ''}"><span class="hname-txt">${esc(h.nickname)}</span>${h.double ? '<span class="dbl-tag" title="直播间标题标注双倍亲密度活动（刷新关注可更新）">双倍</span>' : ''}${h.badgeLevel != null ? `<span class="badge-lv" title="粉丝牌等级">牌${+h.badgeLevel}级</span>` : ''}${g ? `<span class="group-tag" title="分组：${esc(g)}">${esc(g)}</span>` : ''}${note ? `<span class="note-txt" title="备注：${esc(note)}">${esc(note)}</span>` : ''}</div>
        <div class="hmeta"><span class="hmeta-txt"><i class="dot ${h.live ? 'live' : ''}"></i>${h.live ? '直播中' : '未开播'} · ${h.rid}<span class="glow">${h.glow == null ? '' : '棒 ' + h.glow}</span></span><span class="mini-link bp-link" data-rid="${h.rid}">背包</span><span class="mini-link lock-link ${locked[h.rid] ? 'on' : ''}" data-rid="${h.rid}">${locked[h.rid] ? '已锁定' : '锁定'}</span><span class="mini-link pin-link ${isPin ? 'on' : ''}" data-rid="${h.rid}" title="${isPin ? '取消置顶' : '置顶到列表顶部（并优先赠送）'}">${isPin ? '取消顶' : '置顶'}</span><span class="mini-link edit-link" data-rid="${h.rid}" title="设置分组与备注">编辑</span></div>
      </div>
      <div class="hright">
        <input class="cnt" type="number" min="1" max="999" value="${val}" placeholder="全部" ${on && !mode ? '' : 'disabled'}>
        <button class="allbtn ${all ? 'on' : ''}" title="送出该主播全部荧光棒">全部</button>
        <button class="restbtn ${rest ? 'on' : ''}" title="赠送剩余全部荧光棒：前面主播送完后，把剩余额度全给该主播，且该主播排最后送">余量</button>
      </div>
    </div>`;
  }).join('');
  box.querySelectorAll('img.avatar').forEach(img => {
    img.addEventListener('error', () => { img.outerHTML = '<span class="avatar ph">?</span>'; });
  });
}
function scheduleHostsRender() {
  if (activeTab !== 'hosts') return;
  clearTimeout(renderTimer);
  renderTimer = setTimeout(() => { renderHosts(); renderHint(); }, 220);
}
function renderLogs() {
  const box = $('#logList');
  if (!state.logs.length) { box.innerHTML = '<div class="empty">暂无日志</div>'; return; }
  box.innerHTML = state.logs.map(l =>
    `<div class="log ${esc(l.level)}"><time>${new Date(l.t).toLocaleTimeString('zh-CN', { hour12: false })}</time>${esc(l.msg)}</div>`
  ).join('');
}
function renderProgress() {
  const p = state.progress;
  const wrap = $('#progressWrap');
  if (!p || !p.running) { wrap.hidden = true; $('#btnStop').hidden = true; return; }
  wrap.hidden = false;
  $('#btnStop').hidden = false;
  const pct = p.total ? Math.round(p.done / p.total * 100) : 0;
  $('#progressBar').style.width = pct + '%';
  $('#progressText').textContent = `${p.msg || ''} · ${p.done}/${p.total} · 已送 ${p.sent} 根 · 失败 ${p.failed}`;
}
function fillBpRooms() {
  const sel = $('#bpRoom'), cur = sel.value;
  const pinned = state.cfg.pinned || {};
  const rank = rid => (pinned[rid] == null ? 1e9 : +pinned[rid]);
  const hosts = state.hosts.slice().sort((a, b) => (rank(a.rid) - rank(b.rid)) || (ridNum(a.rid) - ridNum(b.rid)));
  sel.innerHTML = hosts.map(h => `<option value="${h.rid}">${esc(h.nickname)} (${h.rid})</option>`).join('')
    || '<option value="">暂无关注主播</option>';
  if (cur && Array.from(sel.options).some(o => o.value === cur)) sel.value = cur;
}
function renderBackpack() {
  fillBpRooms();
  const rid = $('#bpRoom').value;
  const d = (state.backpacks || {})[rid];
  const box = $('#bpList');
  if (!d) {
    $('#bpSummary').textContent = '该房间尚未刷新背包';
    box.innerHTML = '<div class="empty">点击「刷新背包礼物」查看该房间可送的背包礼物</div>';
    return;
  }
  $('#bpSummary').textContent = `${d.items.length} 种礼物 · 荧光棒 ${d.glow} 根 · 更新于 ${new Date(d.updated).toLocaleTimeString('zh-CN', { hour12: false })}`;
  if (!d.items.length) { box.innerHTML = '<div class="empty">该房间背包为空（可能无粉丝牌或背包礼物已用完）</div>'; return; }
  box.innerHTML = d.items.map(g => `<div class="gift ${g.glow ? 'is-glow' : ''}">
    ${g.img ? `<img class="gicon" src="${esc(g.img)}" referrerpolicy="no-referrer">` : '<span class="gicon ph">礼</span>'}
    <div class="gname">${esc(g.name)}${g.glow ? '<span class="tag-glow">荧光棒</span>' : ''}<small>ID ${esc(g.id)}</small></div>
    <div class="gcount ${g.count ? '' : 'zero'}">${g.count}</div>
  </div>`).join('');
  box.querySelectorAll('img.gicon').forEach(img => {
    img.addEventListener('error', () => { img.outerHTML = '<span class="gicon ph">礼</span>'; });
  });
}
function renderSettings() {
  const c = state.cfg;
  $('#sAutoEnabled').checked = !!c.autoEnabled;
  $('#sAutoTime').value = c.autoTime || '09:00';
  $('#sAutoOnPageOpen').checked = !!c.autoOnPageOpen;
  $('#sAutoOnStartup').checked = !!c.autoOnStartup;
  $('#sAutoRetry').checked = c.autoRetryEnabled !== false;
  $('#sRunWhenNoGlow').checked = c.runWhenNoGlow !== false;
  $('#sLastClaim').textContent = state.lastClaimDate || '无';
  $('#sLastCheck').textContent = state.lastAutoCheck ? new Date(state.lastAutoCheck).toLocaleString('zh-CN', { hour12: false }) : '无';
  $('#sInterval').value = c.intervalMs;
  $('#sRetry').value = c.retry;
  $('#sOnlyBadge').checked = !!c.onlyWithBadge;
  $('#sDefaultCount').value = c.defaultCount;
  $('#sCloseTab').checked = !!c.closeTabAfter;
  $('#sRefreshBeforeDonate').checked = !!c.refreshBeforeDonate;
  $('#sEnterRoomBeforeRefresh').checked = c.enterRoomBeforeRefresh !== false;
  $('#sRefreshBadge').checked = c.refreshBadgeLevel !== false;
  $('#sUiScale').value = c.uiScale || 0;
  $('#sUiScaleHint').textContent = `自动值 ${autoScale().toFixed(2)} · 0 = 自动，可手动 0.8～1.4`;
  $('#sNotifyEnabled').checked = c.notifyEnabled !== false;
  $('#sNotifyFailOnly').checked = c.notifyFailOnly !== false;
  $('#sNotifySummary').checked = c.notifySummary !== false;
  $('#sNotifyDouble').checked = !!c.notifyDouble;
  $('#sAutoCheckUpdate').checked = c.autoCheckUpdate !== false;
  $('#sGroupInfo').textContent = groupCountText();
  renderUpdateInfo();
}

/* ---------- 更新检测展示 ---------- */
function renderUpdateInfo() {
  const u = state.updateInfo;
  const el = $('#sUpdateInfo');
  if (el) {
    el.textContent = !u ? '未检查'
      : `${u.hasUpdate ? `发现新版本 v${u.latest}` : '已是最新'} · 上次检查 ${new Date(u.checkedAt).toLocaleString('zh-CN', { hour12: false })}`;
  }
  const flag = $('#updateFlag');
  if (flag) flag.hidden = !(u && u.hasUpdate);
  renderUpdateBanner();
}
function renderUpdateBanner() {
  const b = $('#updateBanner');
  if (!b) return;
  const u = state.updateInfo;
  if (!u || !u.hasUpdate) { b.hidden = true; b.innerHTML = ''; return; }
  b.hidden = false;
  b.innerHTML = `<span>有新版本 <b>v${esc(u.latest)}</b>（当前 v${esc(u.current)}）</span>` +
    `<a class="cl-link" href="${esc(u.zip || '')}" target="_blank" rel="noopener">下载最新 zip</a>` +
    `<a class="cl-link" href="${esc(u.repo || '')}" target="_blank" rel="noopener">查看仓库</a>`;
}

/* ---------- 事件 ---------- */
function switchTab(name) {
  activeTab = name;
  $$('.tabs button').forEach(x => x.classList.toggle('active', x.dataset.tab === name));
  $$('.tab').forEach(x => x.classList.toggle('active', x.id === 'tab-' + name));
  if (name === 'logs') renderLogs();
  if (name === 'hosts') renderHosts();
  if (name === 'backpack') renderBackpack();
}
$$('.tabs button').forEach(b => b.addEventListener('click', () => switchTab(b.dataset.tab)));

$('#search').addEventListener('input', renderHosts);
$('#groupFilter').addEventListener('change', () => { groupFilter = $('#groupFilter').value; renderHosts(); });

$('#hostList').addEventListener('click', async e => {
  const row = e.target.closest('.host');
  if (!row) return;
  const rid = row.dataset.rid;
  if (e.target.classList.contains('bp-link')) {
    switchTab('backpack'); $('#bpRoom').value = rid; renderBackpack(); return;
  }
  if (e.target.classList.contains('edit-link')) { openEditView(rid); return; }
  if (e.target.classList.contains('lock-link')) {
    const lk = Object.assign({}, state.cfg.locked || {});
    if (lk[rid]) delete lk[rid]; else lk[rid] = true;
    patchCfg({ locked: lk });
    e.target.classList.toggle('on', !!lk[rid]);
    e.target.textContent = lk[rid] ? '已锁定' : '锁定';
    return;
  }
  if (e.target.classList.contains('pin-link')) {
    const pin = Object.assign({}, state.cfg.pinned || {});
    if (pin[rid] != null) delete pin[rid];
    else pin[rid] = Math.max(0, ...Object.values(pin).map(Number).filter(n => isFinite(n))) + 1;
    await patchCfg({ pinned: pin });
    renderHosts();
    return;
  }
  const sel = Object.assign({}, state.cfg.selected || {});
  if (e.target.classList.contains('hcheck')) {
    if (e.target.checked) sel[rid] = +state.cfg.defaultCount || 1;
    else delete sel[rid];
    patchCfg({ selected: sel });
    row.classList.toggle('checked', e.target.checked);
    const inp = row.querySelector('.cnt');
    inp.disabled = !e.target.checked;
    if (e.target.checked) inp.value = sel[rid];
    row.querySelector('.allbtn').classList.remove('on');
    row.querySelector('.restbtn').classList.remove('on');
    renderSummary(); renderHint();
  } else if (e.target.classList.contains('allbtn') || e.target.classList.contains('restbtn')) {
    const isRest = e.target.classList.contains('restbtn');
    const key = isRest ? 'rest' : 'all';
    const btn = e.target, inp = row.querySelector('.cnt');
    const other = row.querySelector(isRest ? '.allbtn' : '.restbtn');
    if (sel[rid] === key) {
      sel[rid] = +state.cfg.defaultCount || 1;
      btn.classList.remove('on'); inp.disabled = false; inp.value = sel[rid];
    } else {
      sel[rid] = key;
      btn.classList.add('on'); other.classList.remove('on'); inp.disabled = true; inp.value = '';
      row.querySelector('.hcheck').checked = true;
      row.classList.add('checked');
    }
    patchCfg({ selected: sel });
    renderSummary(); renderHint();
  }
});
$('#hostList').addEventListener('change', e => {
  if (!e.target.classList.contains('cnt')) return;
  const rid = e.target.closest('.host').dataset.rid;
  const sel = Object.assign({}, state.cfg.selected || {});
  let n = parseInt(e.target.value, 10);
  if (!n || n < 1) { n = 1; e.target.value = 1; }
  sel[rid] = n;
  patchCfg({ selected: sel });
  renderSummary();
});

$('#btnSelAll').addEventListener('click', async () => {
  const sel = Object.assign({}, state.cfg.selected || {});
  visibleHosts().forEach(h => { if (sel[h.rid] === undefined) sel[h.rid] = +state.cfg.defaultCount || 1; });
  await patchCfg({ selected: sel });
  renderHosts();
});
$('#btnSelNone').addEventListener('click', async () => {
  const lk = state.cfg.locked || {}, sel = {};
  const vis = new Set(visibleHosts().map(h => h.rid));
  for (const [rid, n] of Object.entries(state.cfg.selected || {})) if (lk[rid] || !vis.has(rid)) sel[rid] = n;
  await patchCfg({ selected: sel });
  renderHosts();
});
$('#btnUnpinAll').addEventListener('click', async () => {
  await patchCfg({ pinned: {} });
  renderHosts();
});

async function busy(btn, text, fn) {
  const old = btn.textContent;
  btn.disabled = true; btn.textContent = text;
  try { const r = await fn(); if (r && r.error) alert(r.error); }
  catch (e) { alert(String(e.message || e)); }
  finally { btn.disabled = false; btn.textContent = old; }
}
$('#btnRefresh').addEventListener('click', e => busy(e.target, '刷新中…', async () => {
  const r = await send('REFRESH_FOLLOW');
  if (r.error) { state.login = false; renderBadge(); return r; }
  state.login = true; state.hosts = r.hosts;
  renderBadge(); renderHosts(); renderHint();
  return r;
}));
$('#btnGlow').addEventListener('click', e => busy(e.target, '查询中…', async () => {
  if (!state.hosts.length) return { error: '关注列表为空，请先点「刷新关注」' };
  const ids = Object.keys(state.cfg.selected || {});
  if (!ids.length) return { error: '请先勾选要查询的主播；或到「背包」tab 选单个房间点「刷新背包礼物」' };
  const r = await send('REFRESH_GLOW', { rids: ids });
  if (r.hosts) { state.hosts = r.hosts; renderHosts(); renderSummary(); }
  return r;
}));

$$('input[name=mode]').forEach(r => r.addEventListener('change', async () => {
  await patchCfg({ autoEnabled: r.value === 'auto' });
  renderMode(); renderHint();
}));
/* ---------- 自定义时间选择器：深色主题、逐行平滑滚动、可手动输入 ---------- */
const pad2 = n => String(n).padStart(2, '0');
function normalizeTime(v) {
  const m = String(v || '').match(/^(\d{1,2})\s*[:：]\s*(\d{1,2})$/);
  if (!m) return null;
  return `${pad2(Math.min(23, +m[1]))}:${pad2(Math.min(59, +m[2]))}`;
}
let tpPop = null, tpEl = null;
function closeTimePicker() {
  if (tpPop) { tpPop.remove(); tpPop = null; }
  document.removeEventListener('click', onTpDocClick);
  document.removeEventListener('keydown', onTpKey);
  tpEl = null;
}
function onTpDocClick(e) { if (tpPop && !tpPop.contains(e.target) && e.target !== tpEl) closeTimePicker(); }
function onTpKey(e) { if (e.key === 'Escape') closeTimePicker(); }

function makeTimeCol(count) {
  const col = document.createElement('div');
  col.className = 'tp-col';
  col.appendChild(Object.assign(document.createElement('div'), { className: 'tp-pad' }));
  // 三份相同列表：中间一份为基准，上下各一份用于循环过渡
  const COPIES = 3, BASE = count;
  for (let c = 0; c < COPIES; c++) {
    for (let i = 0; i < count; i++) {
      const it = document.createElement('div');
      it.className = 'tp-item'; it.textContent = pad2(i); it.dataset.j = c * count + i;
      col.appendChild(it);
    }
  }
  col.appendChild(Object.assign(document.createElement('div'), { className: 'tp-pad' }));
  const items = col.querySelectorAll('.tp-item');
  // 浮点行高：缩放后常有小数，用 offsetHeight 会在大索引处累积偏移导致两列不对齐
  const row = () => items[0].getBoundingClientRect().height || 32;
  const clampJ = j => Math.max(0, Math.min(COPIES * count - 1, j));
  const clampV = v => Math.max(0, Math.min(count - 1, v));
  const valOf = j => ((j % count) + count) % count;
  const pos = () => Math.round(col.scrollTop / (row() || 1));
  const idx = () => valOf(pos());
  let last = -1;
  const sync = () => {
    const j = pos();
    if (j === last) return;
    last = j;
    items.forEach((it, k) => it.classList.toggle('on', k === j));
  };
  // 动画结束后瞬间跳回基准份的同值位置；三份内容相同，视觉无跳变
  const normalize = () => {
    const target = (BASE + idx()) * row();
    if (Math.abs(col.scrollTop - target) > 0.5) {
      col.scrollTop = target;
      last = -1; sync();
    }
  };
  // 自写缓动：同一帧内更新滚动位置与高亮，两者零延迟同步
  let raf = 0, from = 0, to = 0, start = 0;
  const DUR = 190;
  const stop = () => { if (raf) cancelAnimationFrame(raf); raf = 0; };
  const frame = ts => {
    if (!start) start = ts;
    const p = Math.min(1, (ts - start) / DUR);
    const e = 1 - Math.pow(1 - p, 3);
    col.scrollTop = from + (to - from) * e;
    sync();
    if (p < 1) raf = requestAnimationFrame(frame);
    else { raf = 0; col.scrollTop = to; sync(); normalize(); }
  };
  const animateTo = (j, step) => {
    stop();
    if (j < 1 || j > COPIES * count - 2) { normalize(); j = BASE + idx() + (step || 0); }
    from = col.scrollTop;
    to = clampJ(j) * row();
    start = 0;
    raf = requestAnimationFrame(frame);
  };
  col._idx = idx;
  col._set = i => { stop(); last = -1; col.scrollTop = (BASE + clampV(i)) * row(); sync(); };
  col.addEventListener('wheel', e => {
    e.preventDefault();
    // 动画未结束时以目标行累加，连续滚轮不丢步、不重启顿挫
    const step = e.deltaY > 0 ? 1 : -1;
    const base = raf ? Math.round(to / (row() || 1)) : pos();
    animateTo(base + step, step);
  }, { passive: false });
  col.addEventListener('scroll', sync);
  col.addEventListener('click', e => {
    const it = e.target.closest('.tp-item');
    if (it) animateTo(+it.dataset.j, 0);
  });
  return col;
}
function openTimePicker(el) {
  closeTimePicker();
  tpEl = el;
  const [h, m] = (normalizeTime(el.value) || '09:00').split(':').map(Number);
  const pop = document.createElement('div'); pop.className = 'tp-pop';
  const cols = document.createElement('div'); cols.className = 'tp-cols';
  const hc = makeTimeCol(24), mc = makeTimeCol(60);
  cols.appendChild(hc); cols.appendChild(mc);
  const bar = document.createElement('div'); bar.className = 'tp-bar';
  const bNow = document.createElement('button'); bNow.textContent = '现在';
  const bOk = document.createElement('button'); bOk.textContent = '确定'; bOk.className = 'ok';
  bar.appendChild(bNow); bar.appendChild(bOk);
  pop.appendChild(cols); pop.appendChild(bar);
  document.body.appendChild(pop);
  tpPop = pop;
  hc._set(h); mc._set(m);
  const r = el.getBoundingClientRect();
  const s = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--s')) || 1;
  let left = r.left, top = r.bottom + 4 * s;
  if (top + pop.offsetHeight > window.innerHeight - 4) top = Math.max(4, r.top - pop.offsetHeight - 4);
  if (left + pop.offsetWidth > window.innerWidth - 4) left = window.innerWidth - pop.offsetWidth - 4;
  pop.style.left = left + 'px'; pop.style.top = top + 'px';
  bNow.addEventListener('click', () => { const d = new Date(); hc._set(d.getHours()); mc._set(d.getMinutes()); });
  bOk.addEventListener('click', () => {
    el.value = `${pad2(hc._idx())}:${pad2(mc._idx())}`;
    closeTimePicker();
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
  pop.addEventListener('click', e => e.stopPropagation());
  document.addEventListener('click', onTpDocClick);
  document.addEventListener('keydown', onTpKey);
}
function bindTimePicker(id) {
  const el = $(id);
  if (!el) return;
  el.addEventListener('click', e => { e.stopPropagation(); openTimePicker(el); });
  el.addEventListener('change', () => { el.value = normalizeTime(el.value) || '09:00'; });
}
bindTimePicker('#autoTimeQuick');
bindTimePicker('#sAutoTime');

$('#autoTimeQuick').addEventListener('change', async () => {
  await patchCfg({ autoTime: $('#autoTimeQuick').value || '09:00' });
  $('#sAutoTime').value = state.cfg.autoTime; renderHint();
});

$('#btnRun').addEventListener('click', async () => {
  const s = summaryData();
  if (!s.count) { alert('请先勾选要赠送的主播'); return; }
  if (!confirm(`将向 ${s.count} 位主播赠送荧光棒（预计 ${s.expect} 根），确认继续？`)) return;
  send('RUN', { mode: 'manual' }).then(r => { if (r && r.error) alert(r.error); }).catch(() => {});
});
$('#btnStop').addEventListener('click', () => send('STOP'));

const settingMap = {
  sAutoEnabled: ['autoEnabled', 'checked'], sAutoTime: ['autoTime', 'value'],
  sAutoOnPageOpen: ['autoOnPageOpen', 'checked'], sAutoOnStartup: ['autoOnStartup', 'checked'],
  sAutoRetry: ['autoRetryEnabled', 'checked'],
  sRunWhenNoGlow: ['runWhenNoGlow', 'checked'],
  sInterval: ['intervalMs', 'value', Number],
  sRetry: ['retry', 'value', Number], sOnlyBadge: ['onlyWithBadge', 'checked'],
  sDefaultCount: ['defaultCount', 'value', Number], sCloseTab: ['closeTabAfter', 'checked'],
  sRefreshBeforeDonate: ['refreshBeforeDonate', 'checked'],
  sEnterRoomBeforeRefresh: ['enterRoomBeforeRefresh', 'checked'],
  sRefreshBadge: ['refreshBadgeLevel', 'checked'],
  sNotifyEnabled: ['notifyEnabled', 'checked'],
  sNotifyFailOnly: ['notifyFailOnly', 'checked'],
  sNotifySummary: ['notifySummary', 'checked'],
  sNotifyDouble: ['notifyDouble', 'checked'],
  sAutoCheckUpdate: ['autoCheckUpdate', 'checked'],
  sUiScale: ['uiScale', 'value', Number]
};
Object.entries(settingMap).forEach(([id, [key, prop, cast]]) => {
  $('#' + id).addEventListener('change', async () => {
    let v = $('#' + id)[prop];
    if (cast) v = cast(v);
    if (cast && (!isFinite(v) || v < 0)) return;
    await patchCfg({ [key]: v });
    if (id === 'sUiScale') applyScale(v);
    renderMode(); renderHint();
  });
});
$('#btnCheckUpdate').addEventListener('click', e => busy(e.target, '检查中…', async () => {
  const r = await send('CHECK_UPDATE');
  if (r && r.info) { state.updateInfo = r.info; renderUpdateInfo(); }
  if (r && r.info && r.info.hasUpdate) alert(`发现新版本 v${r.info.latest}（当前 v${r.info.current}）\n可在版本更新日志页下载最新 zip。`);
  else if (r && !r.error && !r.skipped) alert(`已是最新版本 v${chrome.runtime.getManifest().version}`);
  return r;
}));
$('#bpRoom').addEventListener('change', renderBackpack);
$('#btnRefreshBackpack').addEventListener('click', e => busy(e.target, '进房并刷新…', async () => {
  const rid = $('#bpRoom').value;
  if (!rid) return { error: '请先刷新关注列表' };
  const r = await send('REFRESH_BACKPACK', { rid });
  if (r.data) { state.backpacks[rid] = r.data; renderBackpack(); renderHosts(); }
  return r;
}));
$('#btnRefreshBackpacks').addEventListener('click', e => busy(e.target, '进房并刷新…', async () => {
  if (!state.hosts.length) return { error: '关注列表为空，请先点「刷新关注」' };
  const ids = Object.keys(state.cfg.selected || {});
  const r = await send('REFRESH_BACKPACKS', { rids: ids.length ? ids : undefined });
  if (r.backpacks) { state.backpacks = r.backpacks; renderBackpack(); renderHosts(); }
  return r;
}));

$('#btnClaimGift').addEventListener('click', e => busy(e.target, '领取中…', async () => {
  const r = await send('CLAIM_DAILY_GIFT');
  if (r && r.error) alert('领取失败：' + r.error);
  else if (r && r.rid) {
    alert(`已进入直播间 ${r.rid}（粉丝牌 ${r.badgeLevel == null ? '?' : r.badgeLevel} 级）触发每日礼包发放\n领取后背包：荧光棒 ${r.glow} 根 / ${r.kinds} 种礼物` +
      (r.glow > 0 ? '\n荧光棒已到账，可以正常赠送了' : '\n仍为空：请确认该账号有粉丝牌，或稍后再试'));
    if (r.data) { state.backpacks[r.rid] = r.data; renderBackpack(); renderHosts(); }
  }
  return r;
}));
$('#btnTestStartup').addEventListener('click', e => busy(e.target, '检测中…', async () => {
  const r = await send('TEST_STARTUP');
  if (r && r.res) {
    const x = r.res;
    if (x.error) alert(x.error);
    else if (x.skipped === true) alert('今日已自动赠送，跳过');
    else alert(`执行完毕：成功 ${x.sent} 根，失败 ${x.failed} 位，跳过 ${x.skipped} 位\n（逐条结果见「日志」）`);
  } else if (r && r.available !== undefined) {
    alert(r.available > 0 ? `检测到 ${r.available} 根可用荧光棒，已按各主播设定数量分别赠送` : '勾选主播暂无可用荧光棒，不赠送');
  } else if (r && r.skipped) alert('跳过：' + r.skipped);
  renderSettings();
  return r;
}));
$('#btnDiagnoseBackpack').addEventListener('click', e => busy(e.target, '诊断中…', async () => {
  const rid = $('#bpRoom').value;
  if (!rid) return { error: '请先刷新关注列表' };
  const r = await send('DIAGNOSE_BACKPACK', { rid });
  if (r && r.ok) {
    const txt = (r.apis || []).map(a => {
      if (a.error) return a.api + '\n请求失败：' + a.error;
      const p = a.parsed;
      const head = p
        ? `登录态 ${p.login} · 荧光棒 ${p.glow} 根（ID ${p.glowId}）· ${p.kinds} 种礼物${p.msg ? ' · ' + p.msg : ''}`
        : '解析失败 ' + (a.err || '');
      const names = p && p.items && p.items.length ? '\n礼物：' + p.items.map(x => `${x.id}:${x.name}×${x.count}`).join('、') : '';
      const st = a.stat ? `\n容量：totalNum ${a.stat.totalNum} / validNum ${a.stat.validNum} / unlockLevel ${a.stat.unlockLevel}` : '';
      return a.api + '\n' + head + names + st + '\n原始响应：\n' + (a.raw || '');
    }).join('\n\n────────\n\n');
    const ck = r.cookie;
    const ckTxt = ck ? `\n登录 cookie 自检：acf_uid ${ck.uid ? '有' : '未可见'} · 鉴权字段 ${ck.auth ? '有' : '未可见'} · XSRF-TOKEN ${ck.xsrf ? '有' : '未可见'}（httpOnly 字段不可见，不代表请求未携带）` : '';
    alert('房间 ' + rid + ' 背包诊断（v5 为斗鱼当前接口）：\n\n' + txt +
      '\n\n说明：totalNum / validNum 是背包容量格数，unlockLevel 是解锁等级，不是荧光棒数量；list 为空即斗鱼返回「背包无礼物」。' + ckTxt +
      '\n请打开该直播间，点右下角「背包」肉眼核对：网页能看到荧光棒但这里为空，把浏览器 Network 里 v5 请求的完整请求头发来。');
  } else if (r && r.error) alert('请求失败：' + r.error);
  return r;
}));
$('#btnProbeDonate').addEventListener('click', e => busy(e.target, '探测中…', async () => {
  const rid = $('#bpRoom').value;
  if (!rid) return { error: '请先刷新关注列表' };
  if (!confirm(`会向房间 ${rid} 真实尝试赠送 1 根荧光棒（propId 268），用返回码判断账号额度状态。\n若背包确实为空，接口只返回「数量不足」，不会产生任何消耗。\n\n继续？`)) return { skipped: true };
  const r = await send('PROBE_DONATE', { rid });
  if (r && r.ok) {
    alert(`额度探针（${r.api}）\nerror: ${r.error} · msg: ${r.msg || '无'}\n\n原始响应：\n${r.raw}`);
    const b = await send('REFRESH_BACKPACK', { rid });
    if (b.data) { state.backpacks[rid] = b.data; renderBackpack(); }
  } else if (r && r.error) alert('探针请求失败：' + r.error);
  return r;
}));
$('#btnRefreshBadges').addEventListener('click', e => busy(e.target, '刷新中…', async () => {
  const r = await send('REFRESH_BADGES');
  const n = r && r.map ? Object.keys(r.map).length : 0;
  alert(n ? `已刷新 ${n} 个房间的粉丝牌等级` : '未解析到粉丝牌等级，可点「诊断」查看原始页面');
  return r;
}));
$('#btnDiagnoseBadge').addEventListener('click', e => busy(e.target, '诊断中…', async () => {
  const r = await send('DIAGNOSE_BADGE');
  if (r && r.ok) {
    alert('粉丝牌页面 ' + r.size + ' 字符 · 房间标识 ' + (r.found ? '已找到' : '未找到') +
      '\n解析到等级 ' + Object.keys(r.levels || {}).length + ' 个：' + JSON.stringify(r.levels || {}) +
      '\n\n原始片段：\n' + (r.snippet || '').slice(0, 900));
  }
  return r;
}));
$('#btnDiagnose').addEventListener('click', e => busy(e.target, '诊断中…', async () => {
  const r = await send('DIAGNOSE');
  if (r && r.ok) {
    alert('接口返回：' + (r.parsed ? `正常，${r.parsed.count} 位主播，共 ${r.parsed.pageCount} 页` : ('异常 - ' + (r.err || '数据格式不符'))) + '\n\n原始响应：\n' + r.raw);
  } else if (r && r.error) alert('请求失败：' + r.error + '\n\n常见原因：未登录斗鱼、页面桥接失败、斗鱼接口变更');
  return r;
}));
$('#btnOpenFollow').addEventListener('click', () => send('OPEN_FOLLOW_PAGE'));
$('#btnClearLogs').addEventListener('click', async () => { await send('CLEAR_LOGS'); state.logs = []; renderLogs(); });

/* 赞赏：作者名即入口，popup 内二级页面，不新开标签页 */
const rewardView = $('#rewardView');
$('#rewardLink').addEventListener('click', e => { e.preventDefault(); showSubView(rewardView); });

/* ---------- 版本更新日志 ----------
   每次发版在数组最前面追加一条即可，版本号链接会自动打开本页。 */
const CHANGELOG = [
  { v: '0.8.17', d: '2026-12-18', items: [
    '新增自动检查更新：每 12 小时比对 GitHub 仓库 main 分支的 manifest.json 版本号（Contents API + raw 双源，取较高版本，规避 raw CDN 缓存旧版导致漏报）',
    '发现新版本时发一条系统通知（每个版本只提醒一次），版本号旁显示「有新版本」标记，版本日志页顶部出现下载横幅',
    '设置页新增「更新检测」分组：自动检查开关、当前状态（上次检查时间）与「立即检查」按钮；点通知或横幅可下载最新 zip',
    '说明：解压加载的扩展无法自动替换自身文件，需下载 zip 解压覆盖原目录后到 chrome://extensions 点刷新；不写本地文件、不需要任何凭据'
  ] },
  { v: '0.8.16', d: '2026-12-18', items: [
    '区分「额度已用完」与「额度未到账」：成功赠送（手动或自动）后回查背包，若已无荧光棒则停止当日 30 分钟重复检测',
    '仅从未送出 / 额度未到账时继续重试；背包仍有余额时保留重试继续送完，避免刷屏式重复进房与检测',
    '额度再次到账仍会由每日定时 / 打开关注页 / 启动检测触发自动赠送，不恢复「一天只能自动赠送一次」',
    '版本更新日志页移除「版本规则」说明，界面不再展示该标注'
  ] },
  { v: '0.8.15', d: '2026-12-18', items: [
    '新增双倍亲密度活动检测：按关注列表返回的直播间标题（room_name）识别「双倍亲密度 / 双倍亲密 / 双倍上限 / 双倍卡」等关键词，零额外请求',
    '命中的主播在主播行显示「双倍」标记，汇总行显示双倍位数，执行日志列出房间号，任务汇总通知附带双倍位数',
    '设置页新增「检测到双倍亲密度活动时通知」开关（默认关，开启后每天最多提醒一次）；标题变化需点「刷新关注」更新',
    '说明：斗鱼无统一的活动查询接口，全站活动 / 钻粉自带 / 特定礼物加成不一定写进标题，可能漏检'
  ] },
  { v: '0.8.14', d: '2026-12-18', items: [
    '数量新增「余量」选项：前面主播按设定数量送完后，把背包剩余全部荧光棒送给该主播',
    '设为「余量」的主播强制排到赠送顺序最后，不受置顶影响；多个「余量」按原相对顺序，第一个拿到剩余额度',
    '开始日志标注余量位数，成功日志标注「剩余全部」；预计数量把余量计为不定，汇总行显示「含全部/剩余额度 N 位」'
  ] },
  { v: '0.8.13', d: '2026-12-18', items: [
    '系统通知合并：取消每位主播的「赠送成功」逐条弹窗，成功明细统一写进任务结束的那条汇总通知',
    '有失败时仍单独发一条通知（含房间号与失败原因），可在设置页用「有失败时单独通知」关闭',
    '汇总通知补充「成功明细：主播名 ×根、…」；通知测试文案与本地问卷同步更新'
  ] },
  { v: '0.8.12', d: '2026-12-18', items: [
    '取消 00:05 独立定时领取与启动补领，改为「每次流程前领取」：自动赠送、手动一键赠送、各类检测流程前都先进房领礼包',
    '进房不再按天去重 / 冷却 / 每日次数上限，每次流程都真正进房一次（斗鱼礼包每日只发一次，重复进房不会重复领取）',
    '「每次检测/赠送前进房领礼包」开关保留，可整体关闭该前置；设置页仅显示「上次进房领取」日期'
  ] },
  { v: '0.8.11', d: '2026-12-18', items: [
    '新增每天 00:05 自动领取粉丝礼包：独立定时唤醒，无需打开插件或自动赠送开关；关机错过则启动 Chrome 时补领',
    '斗鱼没有 HTTP 领取接口，礼包由服务端在进房（WebSocket 登录）时发放，插件用后台标签页完成这一动作后自动关标签',
    '领取闭环：未到账时随 30 分钟自动重试再次进房领取（冷却 30 分钟、每日最多 3 次），查到额度即当天锁定不再进房',
    '设置页新增「每天 00:05 自动领取粉丝礼包」开关与「上次领取」日期'
  ] },
  { v: '0.8.10', d: '2026-12-18', items: [
    '把「进入有粉丝牌的直播间领礼包」并入刷新流程：刷新背包礼物 / 刷新全部 / 查荧光棒 / 一键赠送 / 自动检测前统一先进房再查询',
    '自动流程按日期去重（每天只进房一次），手动刷新则立即进房；设置页新增开关可关闭该前置',
    '不再需要手动点「领礼包」；该按钮保留为强制进房入口，进房标签自动关闭'
  ] },
  { v: '0.8.9', d: '2026-12-18', items: [
    '新增「领礼包」：自动进入粉丝牌等级最高的直播间，触发斗鱼每日粉丝礼包发放（0 点不会直接推送）',
    '自动检测前也会每天触发一次领取；领取后立即回查背包并更新荧光棒数量',
    '修复一直刷不出荧光棒的根本原因：此前只在关注页查接口，从未真正进房领取'
  ] },
  { v: '0.8.8', d: '2026-12-18', items: [
    '新增「额度探针」：不依赖背包列表，直接向送礼接口尝试送 1 根，用返回码判断账号真实额度状态',
    '探针有二次确认，成功后自动刷新该房间背包；结果写入日志并展示完整原始响应'
  ] },
  { v: '0.8.7', d: '2026-12-18', items: [
    '请求桥补齐斗鱼页面 AJAX 请求头（X-Requested-With / Accept / 禁缓存），避免接口只回统计字段、礼物列表为空',
    '诊断增加登录 cookie 字段自检、背包容量字段说明与网页背包核对指引'
  ] },
  { v: '0.8.6', d: '2026-12-18', items: [
    '背包查询改用斗鱼当前 v5 接口，并保留 v1 兜底探测，修复一直刷不出荧光棒',
    '荧光棒识别兼容新编号与字段结构，赠送时使用接口实际返回的道具 ID',
    '背包刷新日志写入接口探测结果与空背包原始响应；诊断同时输出 v5 / v1 原始响应'
  ] },
  { v: '0.8.5', d: '2026-12-18', items: [
    '修复定时到点不执行：每日定时与重试不再被 30 分钟通用节流静默跳过，到点即写日志并执行',
    '节流跳过时也会写一条可见日志；空背包刷新日志补充「接口正常，账号当前背包为空」提示',
    '背包诊断原始响应从 500 字扩到 1200 字，便于定位字段变化'
  ] },
  { v: '0.8.4', d: '2026-12-18', items: [
    '取消「每天最多一次」限制：额度未到账时每 30 分钟自动重试，到账即送，送出后才停止重试',
    '设置页新增「额度未到账时自动重试」开关，重试检测走轻量模式，不再刷屏日志'
  ] },
  { v: '0.8.3', d: '2026-12-17', items: [
    '点击主播头像即可在新标签页打开对应直播间，悬停有橙色高亮描边'
  ] },
  { v: '0.8.2', d: '2026-12-17', items: [
    '版本更新日志页加入项目 GitHub 地址，点击可在浏览器打开仓库'
  ] },
  { v: '0.8.1', d: '2026-12-17', items: [
    '线上与内置问卷精简为 5 题，仅 2 题必答，勾选项大幅合并',
    '版本号增加第三位「小小版本」：小改动只递增小小版本，不推进小版本'
  ] },
  { v: '0.8.0', d: '2026-12-17', items: [
    '新增分组与备注：分组筛选、按分组全选/清空、编辑与分组管理二级页',
    '新增系统通知：逐条成功/失败提示与任务汇总，可分别开关并测试',
    '版本号改为可点击的更新日志；赞赏入口并入制作人名称，均无下划线',
    '修复分组编辑页下拉被拉高、中间留白过多；移除昵称后的「顶」小图标',
    '版本号体系改为大版本从 0 开始，每 12 个小版本进一个大版本'
  ] },
  { v: '0.7.0', d: '2026-12-17', items: [
    '赞赏改为 popup 内二级页面，二维码裁成小图，不再新开标签页',
    '线上「使用体验调查」问卷发布，设置页反馈建议直连问卷'
  ] },
  { v: '0.6.0', d: '2026-12-17', items: [
    '新增反馈建议入口与赞赏入口，内置离线反馈问卷页'
  ] },
  { v: '0.5.0', d: '2026-12-17', items: [
    '「没有荧光棒也执行一次」默认开启，自动检测与手动一样输出逐条结果与汇总'
  ] },
  { v: '0.4.0', d: '2026-12-17', items: [
    '主播昵称后显示粉丝牌等级，赠送成功后自动刷新',
    '主播按直播间号从小到大排序，置顶仍最优先',
    '时间选择器改为 0~23 / 0~59 循环，滚动丝滑化并对齐两列'
  ] },
  { v: '0.3.0', d: '2026-12-16', items: [
    '设置页加入版本号、制作人「寂剧」与免责声明',
    '界面按屏幕分辨率自适应缩放，支持手动缩放系数',
    '自绘深色时间选择器，可点击选择也可手动输入时间'
  ] },
  { v: '0.2.0', d: '2026-12-16', items: [
    '赠送前自动刷新背包礼物，复用查额度响应不额外发请求',
    '新增主播置顶、数量锁定、刷新背包礼物、执行日志与进度',
    'Chrome 启动 / 每日定时 / 打开关注页自动检测并分别赠送',
    '修复页面桥接 CSP 报错与背包接口 Referer 导致的 403'
  ] },
  { v: '0.1.0', d: '2026-12-16', items: [
    '初版：勾选关注主播、自定义每人赠送数量、手动一键或自动赠送粉丝荧光棒'
  ] }
];
function renderChangelog() {
  $('#changelogList').innerHTML = CHANGELOG.map(c =>
    `<div class="cl-item"><div class="cl-head"><span class="cl-v">v${esc(c.v)}</span><span class="cl-d">${esc(c.d)}</span>${c.v === chrome.runtime.getManifest().version ? '<span class="cl-now">当前版本</span>' : ''}</div><ul class="cl-ul">${c.items.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>`
  ).join('');
}
$('#appVersion').addEventListener('click', e => { e.preventDefault(); renderChangelog(); showSubView($('#changelogView')); });

/* ---------- 分组与备注 / 分组管理：popup 内二级页面 ---------- */
const editView = $('#editView'), groupView = $('#groupView'), changelogView = $('#changelogView');
function showSubView(v) { [rewardView, editView, groupView, changelogView].forEach(x => { x.hidden = x !== v; }); }
function hideSubViews() { [rewardView, editView, groupView, changelogView].forEach(x => { x.hidden = true; }); }
$('#rewardBack').addEventListener('click', hideSubViews);
$$('.back-btn[data-close]').forEach(b => b.addEventListener('click', hideSubViews));
document.addEventListener('keydown', e => { if (e.key === 'Escape') hideSubViews(); });

function fillEditGroups(cur) {
  const groups = state.cfg.groups || [];
  $('#editGroup').innerHTML = '<option value="">未分组</option>' +
    groups.map(g => `<option value="${esc(g)}">${esc(g)}</option>`).join('');
  $('#editGroup').value = groups.includes(cur) ? cur : '';
}
function openEditView(rid) {
  editingRid = rid;
  const h = state.hosts.find(x => x.rid === rid) || {};
  $('#editName').textContent = h.nickname || ('房间 ' + rid);
  $('#editRid').textContent = '房间号 ' + rid + (h.badgeLevel != null ? ' · 牌 ' + h.badgeLevel + ' 级' : '');
  fillEditGroups(groupOf(rid));
  $('#editNote').value = noteOf(rid);
  $('#editNewGroup').value = '';
  showSubView(editView);
}
async function addGroupAndSelect(name) {
  const g = String(name || '').trim().slice(0, 12);
  if (!g) { alert('请输入分组名'); return false; }
  const groups = (state.cfg.groups || []).slice();
  if (!groups.includes(g)) { groups.push(g); await patchCfg({ groups }); }
  fillEditGroups(g);
  return true;
}
$('#btnAddGroup').addEventListener('click', async () => {
  if (await addGroupAndSelect($('#editNewGroup').value)) $('#editNewGroup').value = '';
});
$('#btnEditSave').addEventListener('click', async () => {
  const hostGroups = Object.assign({}, state.cfg.hostGroups || {});
  const notes = Object.assign({}, state.cfg.notes || {});
  const g = $('#editGroup').value, n = $('#editNote').value.trim().slice(0, 60);
  if (g) hostGroups[editingRid] = g; else delete hostGroups[editingRid];
  if (n) notes[editingRid] = n; else delete notes[editingRid];
  await patchCfg({ hostGroups, notes });
  hideSubViews(); renderHosts(); renderSettings();
});
$('#btnEditClear').addEventListener('click', async () => {
  const hostGroups = Object.assign({}, state.cfg.hostGroups || {});
  const notes = Object.assign({}, state.cfg.notes || {});
  delete hostGroups[editingRid]; delete notes[editingRid];
  await patchCfg({ hostGroups, notes });
  hideSubViews(); renderHosts(); renderSettings();
});

function renderGroupView() {
  const groups = state.cfg.groups || [];
  $('#gvCount').textContent = groups.length + ' 个';
  const counts = {};
  for (const g of Object.values(state.cfg.hostGroups || {})) if (g) counts[g] = (counts[g] || 0) + 1;
  $('#gvList').innerHTML = groups.length
    ? groups.map(g => `<div class="gv-item"><b>${esc(g)}</b><span>${counts[g] || 0} 位</span><button class="gv-del" data-g="${esc(g)}">删除</button></div>`).join('')
    : '<div class="empty">暂无分组，在上面输入名称新增</div>';
  $('#sGroupInfo').textContent = groupCountText();
}
$('#btnManageGroups').addEventListener('click', () => { renderGroupView(); showSubView(groupView); });
$('#btnGvAdd').addEventListener('click', async () => {
  const g = $('#gvNew').value.trim().slice(0, 12);
  if (!g) { alert('请输入分组名'); return; }
  const groups = (state.cfg.groups || []).slice();
  if (groups.includes(g)) { alert('该分组已存在'); return; }
  groups.push(g);
  await patchCfg({ groups });
  $('#gvNew').value = '';
  renderGroupView(); renderGroupFilter();
});
$('#gvList').addEventListener('click', async e => {
  if (!e.target.classList.contains('gv-del')) return;
  const g = e.target.dataset.g;
  if (!confirm(`删除分组「${g}」？组内主播变为未分组，勾选与备注不受影响。`)) return;
  const groups = (state.cfg.groups || []).filter(x => x !== g);
  const hostGroups = Object.assign({}, state.cfg.hostGroups || {});
  for (const rid of Object.keys(hostGroups)) if (hostGroups[rid] === g) delete hostGroups[rid];
  if (groupFilter === g) groupFilter = '__all__';
  await patchCfg({ groups, hostGroups });
  renderGroupView(); renderHosts();
});
$('#btnTestNotify').addEventListener('click', async () => {
  const r = await send('TEST_NOTIFY');
  if (r && r.error) alert('通知发送失败：' + r.error + '\n请检查扩展与系统通知权限');
  else if (r && !r.enabled) alert('已发出测试通知，但系统通知总开关当前是关闭的。\n请勾选「赠送成功 / 失败发系统通知」后再执行赠送。');
});

chrome.runtime.onMessage.addListener(m => {
  if (m.type === 'PROGRESS') { state.progress = m.progress; renderProgress(); }
  else if (m.type === 'LOG') { state.logs = [m.entry].concat(state.logs).slice(0, 200); if (activeTab === 'logs') renderLogs(); }
  else if (m.type === 'HOSTS') { state.hosts = m.hosts; scheduleHostsRender(); }
  else if (m.type === 'BACKPACK') { state.backpacks[m.rid] = m.data; if (activeTab === 'backpack') renderBackpack(); }
  else if (m.type === 'UPDATE_INFO') { state.updateInfo = m.info; renderUpdateInfo(); }
});

(async () => {
  const r = await send('GET_STATE');
  state = Object.assign(state, r);
  applyScale(+state.cfg.uiScale || 0);
  renderBadge(); renderMode(); renderSummary(); renderHint(); renderHosts(); renderSettings(); renderProgress();
})();
