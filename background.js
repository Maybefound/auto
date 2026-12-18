/* 斗鱼荧光棒一键赠送 - MV3 service worker */
const BASE = 'https://www.douyu.com';
const FOLLOW_PAGE = BASE + '/directory/myFollow';
const FOLLOW_API = '/wgapi/livenc/liveweb/follow/list';
// 斗鱼 2026 年把背包查询切到 v5，v1 旧接口仍可访问但常返回空 list；按顺序探测，命中即用
const BACKPACK_APIS = ['/japi/prop/backpack/web/v5', '/japi/prop/backpack/web/v1'];
const BACKPACK_API = BACKPACK_APIS[0];
const DONATE_API = '/japi/prop/donate/mainsite/v1';
const BADGE_API = '/member/cp/getFansBadgeList';
const PROP_ID = 268;
const ALARM = 'dy-ygb-auto';
const ALARM_RETRY = 'dy-ygb-auto-retry';
const ALARM_UPDATE = 'dy-ygb-update-check';
const RETRY_MIN = 30;      // 额度未到账时的自动重试间隔（分钟）
// 更新检测：直接读 GitHub 仓库 main 分支的 manifest.json 作为版本源，无需额外版本文件
const UPDATE_RAW = 'https://raw.githubusercontent.com/Maybefound/auto/main/manifest.json';
const UPDATE_API = 'https://api.github.com/repos/Maybefound/auto/contents/manifest.json';
const UPDATE_ZIP = 'https://github.com/Maybefound/auto/archive/refs/heads/main.zip';
const UPDATE_REPO = 'https://github.com/Maybefound/auto';
const UPDATE_INTERVAL_H = 12; // 每 12 小时自动检查一次

const DEFAULT_CFG = {
  autoEnabled: false,
  autoTime: '09:00',
  autoOnPageOpen: false,
  autoOnStartup: true,
  autoRetryEnabled: true, // 额度未到账时每 30 分钟自动重试，直到送出为止（不再限制每天一次）
  runWhenNoGlow: true,  // 自动检测时即使无荧光棒也执行一次完整流程，输出与手动相同的逐条结果与汇总
  intervalMs: 1200,
  retry: 1,
  onlyWithBadge: true,
  closeTabAfter: true,
  refreshBeforeDonate: true, // 赠送前把查额度的响应同步进背包礼物缓存
  enterRoomBeforeRefresh: true, // 查询额度/刷新背包前先进入有粉丝牌的直播间触发当日发放
  refreshBadgeLevel: true,   // 赠送成功后刷新粉丝牌等级
  uiScale: 0,               // 0 = 按屏幕分辨率自动；否则 0.8~1.4 手动缩放
  defaultCount: 1,
  notifyEnabled: true,      // 系统通知总开关
  notifyFailOnly: true,     // 有失败时单独发一条通知（成功不再逐条弹）
  notifySummary: true,      // 任务结束发汇总通知（含成功明细）
  notifyDouble: false,      // 检测到双倍亲密度活动时额外发一条通知（每天最多一次）
  autoCheckUpdate: true,    // 定时比对 GitHub 上的版本号，发现新版发通知并在插件内提示
  selected: {}, // rid -> 数量（'all' 全部荧光棒；'rest' 剩余全部荧光棒，强制最后送）
  locked: {},   // rid -> true，锁定后数量不受全选/清空影响
  pinned: {},   // rid -> 置顶序号（越小越靠前，同时决定赠送优先顺序）
  groups: [],       // 分组名列表
  hostGroups: {},   // rid -> 分组名
  notes: {}         // rid -> 备注文本
};

const sleep = ms => new Promise(r => setTimeout(r, ms));
function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function jsonParse(t) { try { return JSON.parse(t); } catch (e) { return null; } }
function isOk(j) {
  if (!j || typeof j !== 'object') return false;
  if (j.error !== undefined) return +j.error === 0;
  if (j.code !== undefined) return +j.code === 0;
  if (j.status !== undefined) return +j.status === 0;
  return true;
}
function msgOf(j) { return (j && (j.msg || j.message)) || ''; }
function broadcast(m) { chrome.runtime.sendMessage(m).catch(() => {}); }

/* ---------- 系统通知 ---------- */
// kind: 'summary' 任务汇总（含成功明细）/ 'fail' 单个失败 / 'notice' 其它一次性提示
async function sysNotify(kind, title, message, fixedId) {
  try {
    const cfg = await getCfg();
    if (cfg.notifyEnabled === false) return;
    if (kind === 'summary' && cfg.notifySummary === false) return;
    if (kind === 'fail' && cfg.notifyFailOnly === false) return;
    const id = fixedId || `dy-ygb-${kind}-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    await chrome.notifications.create(id, {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/128.png'),
      title: '斗鱼荧光棒 · ' + title,
      message: String(message == null ? '' : message).slice(0, kind === 'summary' ? 320 : 200),
      priority: kind === 'summary' ? 1 : 0
    });
  } catch (e) { /* 系统/浏览器未授予通知权限时不影响赠送流程 */ }
}

async function getCfg() {
  const r = await chrome.storage.local.get('cfg');
  return Object.assign({}, DEFAULT_CFG, r.cfg || {});
}
async function saveCfg(patch) {
  const cfg = await getCfg();
  Object.assign(cfg, patch);
  await chrome.storage.local.set({ cfg });
  return cfg;
}
async function getHosts() { return (await chrome.storage.local.get('hosts')).hosts || []; }
// 直播间号数值（rid 为数字字符串）；非数字兜底 0
const ridNum = rid => Number(String(rid || '').replace(/\D/g, '')) || 0;
// 按置顶序号排序：已置顶的优先，其余按直播间号从小到大
function pinSort(cfg, ids) {
  const p = cfg.pinned || {};
  const rank = id => (p[id] == null ? 1e9 : +p[id]);
  const idx = new Map(ids.map((id, i) => [id, i]));
  return ids.slice().sort((a, b) => (rank(a) - rank(b)) || (ridNum(a) - ridNum(b)) || (idx.get(a) - idx.get(b)));
}
async function setHosts(hosts) {
  await chrome.storage.local.set({ hosts, hostUpdated: Date.now() });
  broadcast({ type: 'HOSTS', hosts });
}
async function addLog(level, msg) {
  const r = await chrome.storage.local.get('logs');
  const entry = { t: Date.now(), level, msg };
  const logs = [entry].concat(r.logs || []).slice(0, 200);
  await chrome.storage.local.set({ logs });
  broadcast({ type: 'LOG', entry });
}
async function setProgress(p) {
  await chrome.storage.local.set({ progress: p });
  broadcast({ type: 'PROGRESS', progress: p });
}
async function isAborted() { return !!(await chrome.storage.local.get('abort')).abort; }

/* ---------- 页面标签与请求桥 ---------- */
let activeTab = null; // {tabId, created}

async function ensureTab(force) {
  if (!force && activeTab) {
    try { await chrome.tabs.get(activeTab.tabId); return activeTab; } catch (e) { activeTab = null; }
  }
  const tabs = await chrome.tabs.query({ url: 'https://www.douyu.com/*' });
  let tab = tabs.find(t => t.url && t.url.indexOf('/directory/myFollow') >= 0) || tabs[0];
  let created = false;
  if (!tab) {
    tab = await chrome.tabs.create({ url: FOLLOW_PAGE, active: false });
    created = true;
    for (let i = 0; i < 40; i++) {
      await sleep(300);
      try { if ((await chrome.tabs.get(tab.id)).status === 'complete') break; } catch (e) { break; }
    }
    await sleep(1200);
  }
  // 确保 content script 已注入（非 myFollow 标签需手动注入）
  let ok = false, bridge = false;
  try { const r = await chrome.tabs.sendMessage(tab.id, { type: 'DY_PING' }); ok = !!(r && r.ok); bridge = !!(r && r.bridge); } catch (e) {}
  if (!ok) {
    try { await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] }); } catch (e) {}
    await sleep(900);
    bridge = false;
  }
  if (!bridge) {
    // 兜底：直接注入 MAIN world，绕过页面 CSP 限制
    try { await chrome.scripting.executeScript({ target: { tabId: tab.id }, world: 'MAIN', files: ['page.js'] }); } catch (e) {}
    await sleep(500);
    try { const r = await chrome.tabs.sendMessage(tab.id, { type: 'DY_PING' }); bridge = !!(r && r.bridge); } catch (e) {}
  }
  activeTab = { tabId: tab.id, created, bridge };
  return activeTab;
}

async function request(path, method, body, referrer) {
  const url = path.indexOf('http') === 0 ? path : BASE + path;
  for (let attempt = 0; attempt < 2; attempt++) {
    const ref = await ensureTab(attempt > 0);
    try {
      const res = await chrome.tabs.sendMessage(ref.tabId, {
        type: 'DY_REQUEST', payload: { path: url, method: method || 'GET', body: body || null, referrer: referrer || null }
      });
      if (!res || !res.ok) throw new Error(res && res.error || '页面桥接无响应');
      return res;
    } catch (e) {
      activeTab = null;
      if (attempt === 1) throw new Error('无法与斗鱼页面通信：' + (e.message || e));
    }
  }
}

/* ---------- 数据解析 ---------- */
function parseFollow(text) {
  const j = jsonParse(text);
  if (!j) return null;
  if (!isOk(j)) throw new Error(msgOf(j) || '用户未登录或登录已过期');
  let d = j.data;
  if (typeof d === 'string') d = jsonParse(d);
  if (!d || !Array.isArray(d.list)) return null;
  return {
    list: d.list,
    pageCount: Math.max(1, +(d.pageCount || d.page_count || 1)),
    nowPage: +(d.nowPage || d.now_page || 1)
  };
}
/* ---------- 粉丝牌等级 ---------- */
// 从任意对象里找粉丝牌等级（只认明确含 fans/badge/medal 的键，避免误取账号等级）
function pickBadgeLevel(obj, depth) {
  const d = depth || 0;
  if (!obj || typeof obj !== 'object' || d > 2) return undefined;
  const keys = ['fansLevel', 'fans_level', 'badgeLevel', 'badge_level', 'fansBadgeLevel',
    'fans_badge_level', 'fanLevel', 'fan_level', 'badgeLv', 'fansLv', 'medalLevel', 'bl'];
  for (const k of keys) {
    const v = obj[k];
    if (v == null) continue;
    if (typeof v === 'object') { const n = pickBadgeLevel(v, d + 1); if (n != null) return n; continue; }
    const n = +String(v).replace(/[^\d]/g, '');
    if (Number.isFinite(n) && n > 0 && n <= 1000) return n;
  }
  // 常见嵌套容器
  for (const k of ['badge', 'fans', 'fansBadge', 'fans_badge', 'medal', 'fansMedal', 'data', 'info']) {
    if (obj[k] && typeof obj[k] === 'object') {
      const n = pickBadgeLevel(obj[k], d + 1);
      if (n != null) return n;
    }
  }
  return undefined;
}
// 从粉丝牌列表页的 <tr> 块里找等级
function pickBadgeAttr(block) {
  const patterns = [
    /data-fans-(?:level|lv)=["']?(\d{1,3})/i,
    /data-(?:badge|medal)?[-_]?(?:level|lv)=["']?(\d{1,3})/i,
    /(?:fans|badge|medal)[-_]?(?:level|lv)["'=:\s]{1,8}(\d{1,3})/i,
    /\bLv\.?\s*(\d{1,3})\b/i,
    /(\d{1,3})\s*级/
  ];
  for (const re of patterns) {
    const m = re.exec(block);
    if (m) { const n = +m[1]; if (n > 0 && n <= 1000) return n; }
  }
  return null;
}
function parseBadgeHtml(text) {
  const src = String(text || '');
  const out = { map: {}, found: src.indexOf('data-fans-room') >= 0, snippet: src.slice(0, 1500) };
  if (!out.found) return out;
  const re = /<tr\b([^>]*)>([\s\S]*?)<\/tr>/gi;
  let m;
  while ((m = re.exec(src))) {
    const rm = /data-fans-room=["']?(\d+)/i.exec(m[1]);
    if (!rm) continue;
    const lv = pickBadgeAttr(m[1] + m[2]);
    if (lv != null) out.map[rm[1]] = lv;
  }
  return out;
}
async function updateBadgeLevels(map) {
  const hosts = await getHosts();
  let changed = false;
  for (const h of hosts) {
    const lv = map[h.rid];
    if (lv != null && h.badgeLevel !== lv) { h.badgeLevel = lv; changed = true; }
  }
  if (changed) { await setHosts(hosts); broadcast({ type: 'HOSTS', hosts }); }
  return changed;
}
async function refreshBadges(quiet) {
  const r = await request(BADGE_API, 'GET', null, `${BASE}/member/cp/getFansBadgeList`);
  const p = parseBadgeHtml(r.text);
  const n = Object.keys(p.map).length;
  if (n) {
    await updateBadgeLevels(p.map);
    if (!quiet) await addLog('ok', `粉丝牌等级已刷新，共 ${n} 个房间`);
  } else if (!quiet) {
    await addLog('warn', '未解析到粉丝牌等级，可在设置页点「粉丝牌诊断」查看原始页面');
  }
  return p;
}

/* 斗鱼没有公开「当前是否双倍亲密度」的统一接口：全站活动、主播开双倍卡、钻粉自带、
   特定礼物加成都是服务端结算时计算。可观测信号是主播开卡时普遍把活动写进直播间标题
   （关注列表 room_name 字段），例如「双倍亲密度」「双倍亲密」「双倍上限」。零额外请求。 */
const DOUBLE_RE = /双倍\s*亲密|亲密(?:度)?\s*双倍|(?:双倍|2倍|两倍)\s*上限|双倍卡|双倍\s*buff/i;
function doubleIntimacy(roomName) { return DOUBLE_RE.test(String(roomName || '')); }

function normalizeHost(it) {
  const rid = String(it.room_id || it.rid || it.id || '');
  if (!/^\d+$/.test(rid)) return null;
  return {
    rid,
    nickname: it.nickname || it.owner || it.name || ('房间 ' + rid),
    avatar: it.avatar_small || it.room_src || '',
    roomName: it.room_name || '',
    double: doubleIntimacy(it.room_name),
    live: +(it.show_status !== undefined ? it.show_status : it.live_status) === 1,
    badgeLevel: pickBadgeLevel(it)
  };
}
// 在响应对象里找礼物数组（兼容 data.list / props / giftList / 直接数组等结构）
function findPropList(o, depth) {
  if (!o || typeof o !== 'object' || depth > 3) return null;
  if (Array.isArray(o)) return o;
  for (const k of ['list', 'props', 'propList', 'giftList', 'gifts', 'pkg', 'data']) {
    if (Array.isArray(o[k])) return o[k];
  }
  for (const k of Object.keys(o)) {
    const r = findPropList(o[k], depth + 1);
    if (r) return r;
  }
  return null;
}
function parseBackpack(text) {
  const j = jsonParse(text);
  if (!j || !isOk(j)) return { login: false, glow: 0, glowId: PROP_ID, items: [], msg: (j && msgOf(j)) || '接口响应异常（可能非 JSON）' };
  let d = j.data || {};
  if (typeof d === 'string') d = jsonParse(d) || {};
  const list = findPropList(d, 0) || findPropList(j, 0) || [];
  const items = list.map(x => {
    if (!x || typeof x !== 'object') return null;
    const id = String(x.id !== undefined ? x.id : (x.propId !== undefined ? x.propId : (x.gfid !== undefined ? x.gfid : x.prop_id || '')));
    const count = Math.max(0, +(x.count !== undefined ? x.count : (x.num !== undefined ? x.num : (x.prop_count !== undefined ? x.prop_count : x.giftCount))) || 0);
    const name = x.name || x.propName || x.prop_name || x.giftName || ('礼物 ' + id);
    return {
      id,
      name,
      count,
      img: x.img || x.pic || x.icon || x.prop_img || x.giftPic || '',
      // 兼容 id=268（旧 propId）与按名称识别（v5 可能改用新编号）
      glow: +id === PROP_ID || /荧光棒/.test(String(name))
    };
  }).filter(x => x && x.id);
  const glow = items.find(x => x.glow);
  return { login: true, glow: glow ? glow.count : 0, glowId: glow ? glow.id : String(PROP_ID), items };
}

async function mergeHosts(list, replace) {
  const old = await getHosts();
  const glowMap = new Map(old.map(h => [h.rid, h.glow]));
  const map = new Map(replace ? [] : old.map(h => [h.rid, h]));
  for (const it of list) {
    const h = normalizeHost(it);
    if (!h) continue;
    const prev = map.get(h.rid);
    h.glow = glowMap.has(h.rid) ? glowMap.get(h.rid) : (prev ? prev.glow : undefined);
    // 关注列表接口不一定返回等级，未取到时保留已缓存的值
    if (h.badgeLevel == null && prev && prev.badgeLevel != null) h.badgeLevel = prev.badgeLevel;
    map.set(h.rid, Object.assign({}, prev, h));
  }
  const hosts = Array.from(map.values()).sort((a, b) => (ridNum(a.rid) - ridNum(b.rid)) || a.nickname.localeCompare(b.nickname, 'zh'));
  await setHosts(hosts);
  await chrome.storage.local.set({ login: true });
  return hosts;
}

async function refreshFollow() {
  let list = [];
  for (let page = 1; page <= 30; page++) {
    const r = await request(`${FOLLOW_API}?sort=0&cid1=0&page=${page}`);
    const p = parseFollow(r.text);
    if (!p) break;
    list = list.concat(p.list);
    if (page >= p.pageCount) break;
    await sleep(200);
  }
  const hosts = await mergeHosts(list, true);
  // 清理已取消关注主播的勾选 / 锁定 / 置顶
  const cfg = await getCfg();
  const exists = rid => hosts.some(h => h.rid === rid);
  const clean = o => Object.fromEntries(Object.entries(o || {}).filter(([rid]) => exists(rid)));
  const valid = clean(cfg.selected), locked = clean(cfg.locked), pinned = clean(cfg.pinned);
  const hostGroups = clean(cfg.hostGroups), notes = clean(cfg.notes);
  if (Object.keys(valid).length !== Object.keys(cfg.selected || {}).length ||
      Object.keys(locked).length !== Object.keys(cfg.locked || {}).length ||
      Object.keys(pinned).length !== Object.keys(cfg.pinned || {}).length ||
      Object.keys(hostGroups).length !== Object.keys(cfg.hostGroups || {}).length ||
      Object.keys(notes).length !== Object.keys(cfg.notes || {}).length) {
    await saveCfg({ selected: valid, locked, pinned, hostGroups, notes });
  }
  if ((await getCfg()).refreshBadgeLevel !== false) {
    try { await refreshBadges(true); } catch (e) { /* 等级刷新失败不影响关注列表 */ }
  }
  await addLog('info', `关注列表已刷新，共 ${hosts.length} 位主播`);
  return hosts;
}

async function updateGlow(rid, glow) {
  const hosts = await getHosts();
  const i = hosts.findIndex(h => h.rid === rid);
  if (i >= 0) { hosts[i].glow = glow; await setHosts(hosts); }
}
// 依次探测 v5 / v1：v5 命中额度即返回；v5 为空时再看 v1 是否有数据
async function queryGlow(rid) {
  const tries = [];
  let best = null;
  for (const api of BACKPACK_APIS) {
    let r;
    try { r = await request(`${api}?rid=${rid}`, 'GET', null, `${BASE}/${rid}`); }
    catch (e) { tries.push({ api, error: e.message || String(e) }); continue; }
    const b = parseBackpack(r.text);
    b.api = api;
    b.raw = (r.text || '').slice(0, 600);
    tries.push({ api, login: b.login, glow: b.glow, kinds: b.items.length, msg: b.msg || '' });
    if (!best || (b.login && b.glow > (best.glow || 0)) || (!best.login && b.login)) best = b;
    if (b.login && b.glow > 0) break;
    await sleep(150);
  }
  best = best || { login: false, glow: 0, glowId: String(PROP_ID), items: [], msg: '背包接口无响应' };
  best.tries = tries;
  return best;
}
async function refreshGlow(rids) {
  const hosts = await getHosts();
  const targets = (rids && rids.length ? rids : hosts.map(h => h.rid));
  let total = 0;
  for (const rid of targets) {
    try {
      const b = await queryGlow(rid);
      if (!b.login) {
        if (/未登录|登陆|过期|token/i.test(b.msg || '')) await chrome.storage.local.set({ login: false });
        throw new Error('背包接口：' + (b.msg || '登录态失效'));
      }
      total += b.glow;
      await updateGlow(rid, b.glow);
    } catch (e) { /* 单个失败继续 */ }
    await sleep(250);
  }
  await addLog('info', `已查询 ${targets.length} 位主播的荧光棒，合计可用 ${total} 根（每人独立额度）`);
  return getHosts();
}

/* ---------- 背包礼物 ---------- */
async function cacheBackpack(rid, b) {
  const data = { updated: Date.now(), items: b.items, glow: b.glow, glowId: b.glowId || String(PROP_ID), api: b.api || '' };
  const r = await chrome.storage.local.get('backpacks');
  const backpacks = r.backpacks || {};
  backpacks[rid] = data;
  await chrome.storage.local.set({ backpacks });
  broadcast({ type: 'BACKPACK', rid, data });
  return data;
}
async function refreshBackpack(rid, quiet) {
  const b = await queryGlow(rid);
  if (!b.login) {
    if (/未登录|登陆|过期|token/i.test(b.msg || '')) await chrome.storage.local.set({ login: false });
    throw new Error('背包接口：' + (b.msg || '登录态失效'));
  }
  const data = await cacheBackpack(rid, b);
  await updateGlow(rid, b.glow);
  if (!quiet) {
    const tip = b.items.length ? '' : '（接口正常，账号当前背包为空，荧光棒需当天发放/领取）';
    const probe = (b.tries || []).map(t => `${t.api.split('/').pop()}:${t.error ? '请求失败' : (t.login ? t.glow + '根/' + t.kinds + '种' : '登录态异常')}`).join(' ');
    await addLog(b.glow > 0 ? 'ok' : 'info',
      `房间 ${rid} 背包已刷新：${b.items.length} 种礼物，荧光棒 ${b.glow} 根${tip}｜探测 ${probe}` +
      (b.glow === 0 && b.raw ? `｜原始响应 ${String(b.raw).slice(0, 220).replace(/\s+/g, ' ')}` : ''));
  }
  return data;
}
async function refreshBackpacks(rids) {
  const hosts = await getHosts();
  const targets = (rids && rids.length ? rids : hosts.map(h => h.rid));
  let ok = 0;
  for (const rid of targets) {
    try { await refreshBackpack(rid, true); ok++; } catch (e) { /* 单个失败继续 */ }
    await sleep(250);
  }
  await addLog('info', `背包礼物批量刷新完成 ${ok}/${targets.length} 个房间`);
  return (await chrome.storage.local.get('backpacks')).backpacks || {};
}

/* ---------- 每日粉丝礼包领取 ----------
   斗鱼规则：0 点不会直接推送荧光棒，需当天「进入任意一个有粉丝牌的直播间」才发放礼包，
   且每日只发一次、按最高粉丝牌等级发放（斗鱼官方小助手 / 鱼吧萌新指南）。
   插件此前只在关注页 / 后台标签里查接口，从未真正进房，因此背包一直为空。 */
async function pickBadgeRoom() {
  const hosts = await getHosts();
  if (!hosts.length) return null;
  // 优先粉丝牌等级最高的房间（礼包按最高等级发放），等级未知时按房间号升序兜底
  return hosts.slice().sort((a, b) => (+(b.badgeLevel || 0) - +(a.badgeLevel || 0)) || (ridNum(a.rid) - ridNum(b.rid)))[0];
}
/* 纯进房动作：每次流程前都执行，打开后台标签 → 等页面进房逻辑上报 → 关标签。
   斗鱼礼包每日只发一次，重复进房不会重复领取；标签自动关闭，无额外消耗。 */
async function enterBadgeRoom() {
  const top = await pickBadgeRoom();
  if (!top) return { error: '关注列表为空，请先刷新关注' };
  const rid = top.rid;
  let tab = null;
  try {
    tab = await chrome.tabs.create({ url: `${BASE}/${rid}`, active: false });
    for (let i = 0; i < 40; i++) {
      await sleep(300);
      try { if ((await chrome.tabs.get(tab.id)).status === 'complete') break; } catch (e) { break; }
    }
    await sleep(4000); // 等页面进房逻辑上报、礼包发放到背包
    await chrome.storage.local.set({ lastClaimDate: today() });
    await addLog('ok', `[领取礼包] 已进入直播间 ${rid}（粉丝牌 ${top.badgeLevel || '?'} 级）触发发放`);
  } finally {
    if (tab) { try { await chrome.tabs.remove(tab.id); } catch (e) {} }
  }
  return { rid, entered: true, badgeLevel: top.badgeLevel };
}
/* 每次自动赠送 / 手动赠送 / 检测流程的统一前置：先进房领礼包，再查额度 */
async function prepareBeforeRefresh() {
  const cfg = await getCfg();
  if (cfg.enterRoomBeforeRefresh === false) return { skipped: '已关闭进房前置' };
  try { return await enterBadgeRoom(); }
  catch (e) { await addLog('warn', `[领取礼包] 进房失败（不影响后续流程）：${e.message || e}`); return { error: e.message || String(e) }; }
}
async function claimDailyGift() {
  const e = await enterBadgeRoom();
  if (e.error) return e;
  const rid = e.rid;
  const b = await queryGlow(rid);
  await updateGlow(rid, b.glow);
  const data = await cacheBackpack(rid, b);
  await addLog(b.glow > 0 ? 'ok' : 'warn', `[领取礼包] 进房后查询：荧光棒 ${b.glow} 根，${b.items.length} 种礼物${b.glow > 0 ? '，已到账' : '（未到账，可稍后再试）'}`);
  return { rid, glow: b.glow, kinds: b.items.length, badgeLevel: e.badgeLevel, data };
}

/* ---------- 赠送核心 ---------- */
let running = false;

async function runDonate(mode) {
  if (running) return { error: '已有赠送任务在执行中' };
  const cfg = await getCfg();
  const selected = pinSort(cfg, Object.keys(cfg.selected || {}))
    .map(rid => [rid, cfg.selected[rid]])
    .filter(([, n]) => n === 'all' || n === 'rest' || +n > 0)
    // 「剩余全部」主播强制排到最后：先扣完固定数量 / 全部，再把余下额度全给它
    .sort((a, b) => (a[1] === 'rest' ? 1 : 0) - (b[1] === 'rest' ? 1 : 0));
  if (!selected.length) {
    await addLog('warn', '未勾选任何主播');
    await sysNotify('notice', '赠送未开始', '未勾选任何主播，请先勾选并填写数量');
    return { error: '请先勾选主播并填写数量' };
  }
  running = true;
  await chrome.storage.local.set({ abort: false });
  const hosts = await getHosts();
  let done = 0, sent = 0, failed = 0, skipped = 0;
  const okList = [];   // 成功明细，合并进任务结束的汇总通知
  const total = selected.length;
  await setProgress({ running: true, mode, done: 0, total, sent: 0, failed: 0, skipped: 0, msg: '开始执行' });
  const restCount = selected.filter(([, n]) => n === 'rest').length;
  await addLog('info', `开始${mode === 'auto' ? '自动' : '手动'}赠送，共 ${total} 位主播${cfg.refreshBeforeDonate ? '（赠送前自动刷新背包礼物）' : ''}${restCount ? `（${restCount} 位设为「剩余全部」，排最后送）` : ''}`);
  const doubles = hosts.filter(h => h.double && selected.some(([rid]) => rid === h.rid));
  if (doubles.length) {
    const names = doubles.slice(0, 8).map(h => `${h.nickname}(${h.rid})`).join('、');
    await addLog('ok', `[双倍亲密度] ${doubles.length} 位主播房间标题标注双倍活动：${names}${doubles.length > 8 ? '…' : ''}`);
    if (cfg.notifyDouble) {
      const s = await chrome.storage.local.get('lastDoubleNotifyDate');
      if (s.lastDoubleNotifyDate !== today()) {
        await chrome.storage.local.set({ lastDoubleNotifyDate: today() });
        await sysNotify('notice', '双倍亲密度活动', `${doubles.length} 位关注主播已开启：${names}（依据直播间标题识别）`);
      }
    }
  }

  try {
    for (const [rid, wants] of selected) {
      if (await isAborted()) { await addLog('warn', '已手动停止'); break; }
      const host = hosts.find(h => h.rid === rid);
      const name = (host && host.nickname) || rid;
      await setProgress({ running: true, mode, done, total, sent, failed, skipped, msg: `处理 ${name}` });
      try {
        const b = await queryGlow(rid);
        if (!b.login) throw new Error('背包接口：' + (b.msg || '登录态失效'));
        await updateGlow(rid, b.glow);
        // 赠送前刷新背包礼物：复用上面查额度的响应，不额外发请求
        if (cfg.refreshBeforeDonate) await cacheBackpack(rid, b);
        if (cfg.onlyWithBadge && b.glow <= 0) {
          skipped++;
          await addLog('warn', `${name}(${rid})：无可用荧光棒/无粉丝牌，跳过`);
        } else {
          // 'rest' 与 'all' 都取当前查到的额度；因 rest 被排到最后，此时即为前面送完后的剩余额度
          const count = (wants === 'all' || wants === 'rest') ? b.glow : Math.min(+wants, b.glow);
          if (count <= 0) {
            skipped++;
            await addLog('warn', `${name}(${rid})：荧光棒不足，跳过`);
          } else {
            const body = {
              propId: String(b.glowId || PROP_ID),
              propCount: String(count),
              roomId: rid,
              bizExt: '{"yzxq":{}}'
            };
            let ok = false, last = '';
            for (let a = 0; a <= Math.max(0, +cfg.retry); a++) {
              const r = await request(DONATE_API, 'POST', body, `${BASE}/${rid}`);
              const j = jsonParse(r.text);
              last = msgOf(j) || (r.text || '').slice(0, 120);
              if (isOk(j) && !/失败|不足|非法|过期|错误|限制/i.test(last)) { ok = true; break; }
              if (a < +cfg.retry) await sleep(800);
            }
            if (ok) {
              sent += count;
              await updateGlow(rid, Math.max(0, b.glow - count));
              if (cfg.refreshBeforeDonate) {
                await cacheBackpack(rid, {
                  items: b.items.map(x => x.glow ? Object.assign({}, x, { count: Math.max(0, x.count - count) }) : x),
                  glow: Math.max(0, b.glow - count)
                });
              }
              okList.push(`${name} ${count}根`);
              await addLog('ok', `${name}(${rid})：成功赠送 ${count} 根荧光棒${wants === 'rest' ? '（剩余全部）' : ''}（propId ${b.glowId || PROP_ID}）`);
              // 每次赠送成功后刷新粉丝牌等级
              if (cfg.refreshBadgeLevel !== false) {
                try {
                  const p = await refreshBadges(true);
                  if (p.map[rid]) await addLog('info', `${name}(${rid})：粉丝牌等级 ${p.map[rid]} 级`);
                } catch (e) { /* 等级刷新失败不影响赠送结果 */ }
              }
            } else {
              failed++;
              await addLog('error', `${name}(${rid})：赠送失败 - ${last}`);
              await sysNotify('fail', `${name} 赠送失败`, `房间 ${rid}：${last}`);
            }
          }
        }
      } catch (e) {
        failed++;
        const why = e.message || String(e);
        await addLog('error', `${name}(${rid})：异常 - ${why}`);
        await sysNotify('fail', `${name} 赠送失败`, `房间 ${rid}：${why}`);
      }
      done++;
      await setProgress({ running: true, mode, done, total, sent, failed, skipped, msg: `${name} 完成` });
      await sleep(Math.max(300, +cfg.intervalMs || 1200));
    }
  } finally {
    const cfg2 = await getCfg();
    if (sent > 0) {
      if (mode === 'auto') await chrome.storage.local.set({ lastAutoDate: today(), lastAutoSentAt: Date.now() });
      // 手动 / 自动成功都算：回查背包，区分「额度已用完」与「还有余额」
      let rest = null;
      try {
        const b = await queryGlow(selected[0][0]);
        if (b.login) rest = b.glow;
      } catch (e) { /* 查询失败按未知处理，保守保留重试 */ }
      if (rest === 0) {
        await markSentStopRetry();
      } else {
        await addLog('info', `[重试控制] 已成功赠送，背包${rest == null ? '状态未知（查询失败）' : `仍有 ${rest} 根`}，保留 ${RETRY_MIN} 分钟重试继续送出`);
        if (cfg2.autoRetryEnabled !== false) await scheduleRetry();
      }
    } else if (mode === 'auto') {
      await addLog('warn', `未送出任何荧光棒，${RETRY_MIN} 分钟后自动重试（额度到账即送）`);
      if (cfg2.autoRetryEnabled !== false) await scheduleRetry();
    }
    await setProgress({ running: false, mode, done, total, sent, failed, skipped, msg: '执行完毕' });
    const summary = `执行完毕：成功 ${sent} 根，失败 ${failed} 位，跳过 ${skipped} 位`;
    await addLog('info', summary);
    const detail = okList.length ? `\n成功明细：${okList.join('、')}` : '';
    const dblCount = hosts.filter(h => h.double).length;
    const dblLine = dblCount ? `\n双倍亲密度：${dblCount} 位（标题识别）` : '';
    await sysNotify('summary', failed ? '执行完毕（有失败）' : '执行完毕', summary + detail + dblLine);
    if (activeTab && activeTab.created && cfg2.closeTabAfter) {
      try { await chrome.tabs.remove(activeTab.tabId); } catch (e) {}
      activeTab = null;
    }
    running = false;
  }
  return { done, sent, failed, skipped };
}

/* ---------- 版本更新检测 ----------
   解压加载的扩展无法自动替换自身文件，这里只做「检测 + 通知 + 引导」：
   读取 GitHub 仓库 main 分支的 manifest.json 比对版本号，发现新版发系统通知、
   在插件内显示提示，并提供最新 zip 下载链接，由用户解压覆盖后刷新扩展。 */
function cmpVer(a, b) {
  const x = String(a || '').split('.').map(n => parseInt(n, 10) || 0);
  const y = String(b || '').split('.').map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}
async function fetchLatestVersion() {
  // 两个源都试：Contents API 实时，raw 走 CDN 可能缓存旧版本；取版本号最高的那个，避免漏报
  const got = [], errs = [];
  const sources = [
    { name: 'api', kind: 'api', url: UPDATE_API },
    { name: 'raw', kind: 'raw', url: UPDATE_RAW + '?t=' + Date.now() } // 时间戳绕开 CDN 缓存
  ];
  for (const s of sources) {
    try {
      const r = await fetch(s.url, {
        cache: 'no-store',
        headers: s.kind === 'api' ? { Accept: 'application/vnd.github+json' } : {}
      });
      if (!r.ok) { errs.push(`${s.name} HTTP ${r.status}`); continue; }
      const j = await r.json();
      const m = s.kind === 'api'
        ? jsonParse(j && j.content ? atob(String(j.content).replace(/\s/g, '')) : '')
        : j;
      if (m && m.version) got.push({ version: String(m.version), from: s.name });
      else errs.push(`${s.name} 无 version 字段`);
    } catch (e) { errs.push(`${s.name} ${e.message || e}`); }
  }
  if (!got.length) throw new Error(errs.join('; ') || '未知错误');
  return got.reduce((a, b) => cmpVer(b.version, a.version) > 0 ? b : a);
}
async function checkUpdate(force) {
  const cfg = await getCfg();
  if (!force && cfg.autoCheckUpdate === false) return { skipped: '已关闭自动检查更新' };
  const s = await chrome.storage.local.get(['updateInfo', 'lastUpdateCheck']);
  if (!force && s.lastUpdateCheck && Date.now() - s.lastUpdateCheck < UPDATE_INTERVAL_H * 3600 * 1000) {
    return { skipped: `${UPDATE_INTERVAL_H} 小时内已检查`, info: s.updateInfo || null };
  }
  await chrome.storage.local.set({ lastUpdateCheck: Date.now() });
  const cur = chrome.runtime.getManifest().version;
  let got;
  try { got = await fetchLatestVersion(); }
  catch (e) {
    await addLog('warn', `[检查更新] 获取远端版本失败：${e.message || e}`);
    return { error: e.message || String(e) };
  }
  const info = {
    latest: got.version, current: cur, hasUpdate: cmpVer(got.version, cur) > 0,
    checkedAt: Date.now(), from: got.from, zip: UPDATE_ZIP, repo: UPDATE_REPO
  };
  await chrome.storage.local.set({ updateInfo: info });
  broadcast({ type: 'UPDATE_INFO', info });
  if (info.hasUpdate) {
    await addLog('ok', `[检查更新] 发现新版本 v${info.latest}（当前 v${cur}），来源 ${info.from}`);
    const n = await chrome.storage.local.get('updateNotified');
    if (n.updateNotified !== info.latest) {
      await sysNotify('notice', `发现新版本 v${info.latest}`,
        `当前 v${cur}。点本通知下载最新 zip，解压覆盖插件目录后在 chrome://extensions 点刷新。`, 'dy-ygb-update');
      await chrome.storage.local.set({ updateNotified: info.latest });
    }
  } else {
    await addLog('info', `[检查更新] 已是最新版本 v${cur}（远端 v${info.latest}）`);
  }
  return { info };
}
async function scheduleUpdateAlarm() {
  await chrome.alarms.clear(ALARM_UPDATE);
  const cfg = await getCfg();
  if (cfg.autoCheckUpdate === false) return;
  await chrome.alarms.create(ALARM_UPDATE, {
    when: Date.now() + 60000,
    periodInMinutes: 60 * UPDATE_INTERVAL_H
  });
}
chrome.notifications.onClicked.addListener(id => {
  if (id === 'dy-ygb-update') chrome.tabs.create({ url: UPDATE_ZIP });
});

/* ---------- 定时任务 ---------- */
async function scheduleAlarm() {
  await chrome.alarms.clear(ALARM);
  const cfg = await getCfg();
  if (!cfg.autoEnabled) { await stopRetry(); return; }
  const parts = (cfg.autoTime || '09:00').split(':');
  const d = new Date();
  d.setHours(+parts[0] || 0, +parts[1] || 0, 0, 0);
  if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1);
  await chrome.alarms.create(ALARM, { when: d.getTime(), periodInMinutes: 1440 });
  await scheduleRetry();
  await addLog('info', `自动赠送已开启，每日 ${cfg.autoTime} 执行，额度未到账时每 ${RETRY_MIN} 分钟重试`);
}
/* 额度未到账时的短周期重试：直到真正送出过且背包已空为止，不限制「一天只能送一次」 */
async function scheduleRetry() {
  await chrome.alarms.clear(ALARM_RETRY);
  const cfg = await getCfg();
  if (!cfg.autoEnabled || cfg.autoRetryEnabled === false) return;
  // 当日已成功赠送且背包已空：不再启动 30 分钟重复检测
  const s = await chrome.storage.local.get('lastSentDate');
  if (s.lastSentDate === today()) return;
  await chrome.alarms.create(ALARM_RETRY, {
    when: Date.now() + RETRY_MIN * 60000 + 10000,
    periodInMinutes: RETRY_MIN
  });
}
async function stopRetry() { await chrome.alarms.clear(ALARM_RETRY); }
/* 成功送出且背包已空：锁定当日状态并停止重复检测。
   额度再次到账时仍会由每日定时 / 打开关注页 / 启动检测触发自动赠送（autoCheck 不按天去重）。 */
async function markSentStopRetry() {
  await chrome.storage.local.set({ lastSentDate: today(), lastSentAt: Date.now() });
  await stopRetry();
  await addLog('info', `[重试控制] 今日已成功赠送且背包无荧光棒，停止 ${RETRY_MIN} 分钟重复检测；额度再次到账仍会在定时/页面检测时自动送出`);
}
/* ---------- 自动检测（每天打开 Chrome / 打开关注页 / 每日定时） ---------- */
async function canAutoCheck() {
  const r = await chrome.storage.local.get('lastAutoCheck');
  if (r.lastAutoCheck && Date.now() - r.lastAutoCheck < 30 * 60 * 1000) return false;
  await chrome.storage.local.set({ lastAutoCheck: Date.now() });
  return true;
}
async function closeTempTab() {
  if (activeTab && activeTab.created) {
    try { await chrome.tabs.remove(activeTab.tabId); } catch (e) {}
    activeTab = null;
  }
}
async function autoCheck(source, force, quiet) {
  // 每次自动检测前先进入有粉丝牌的直播间领取当日礼包，再查额度
  await prepareBeforeRefresh();
  // 用户设定的定时点与重试点必须执行，不能被通用 30 分钟节流静默跳过
  const scheduled = source === '每日定时' || source === '额度重试';
  if (!force && !scheduled && !(await canAutoCheck())) {
    await addLog('info', `[${source}] 30 分钟内已检测，跳过`);
    return { skipped: '检测过于频繁（30 分钟内已检测）' };
  }
  if (scheduled) await chrome.storage.local.set({ lastAutoCheck: Date.now() });
  const cfg = await getCfg();
  const ids = pinSort(cfg, Object.keys(cfg.selected || {}).filter(rid => cfg.selected[rid] === 'all' || cfg.selected[rid] === 'rest' || +cfg.selected[rid] > 0));
  if (!ids.length) { await addLog('warn', `[${source}] 未勾选主播，跳过自动检测`); return { skipped: '未勾选主播' }; }
  // 不再按「今日已赠送」去重：额度到账随时可以再自动送一次
  if (quiet) {
    let available = 0;
    for (const rid of ids) {
      try {
        const b = await queryGlow(rid);
        if (!b.login) { await addLog('warn', `[${source}] 背包接口异常：${b.msg || '登录态失效'}`); break; }
        available += b.glow;
        await updateGlow(rid, b.glow);
        if (cfg.refreshBeforeDonate) await cacheBackpack(rid, b);
      } catch (e) { /* 单个失败继续 */ }
      await sleep(250);
    }
    if (available <= 0) {
      await addLog('info', `[${source}] 暂无荧光棒额度，${RETRY_MIN} 分钟后继续自动检测`);
      await closeTempTab();
      return { available: 0 };
    }
    await addLog('ok', `[${source}] 检测到 ${available} 根可用荧光棒，开始自动赠送`);
    return { available, res: await runDonate('auto') };
  }
  // 开关开启：不在「无额度」时提前短路，直接走一次完整赠送流程。
  // runDonate 会逐位查额度、写跳过/成功日志、更新进度，并在结束时输出
  // 「执行完毕：成功 X 根，失败 X 位，跳过 X 位」，与手动一键的结果一致。
  // 无额度时 count 为 0，不会发出任何送礼请求，只产生查询与日志。
  if (cfg.runWhenNoGlow !== false) {
    await addLog('info', `[${source}] 开始自动检测：执行一次完整赠送流程（无荧光棒也会执行并输出逐条结果）`);
    const res = await runDonate('auto');
    return { ran: true, res };
  }
  let available = 0;
  for (const rid of ids) {
    try {
      const b = await queryGlow(rid);
      if (!b.login) {
        if (/未登录|登陆|过期|token/i.test(b.msg || '')) await chrome.storage.local.set({ login: false });
        await addLog('warn', `[${source}] 背包接口异常：${b.msg || '登录态失效'}`);
        break;
      }
      available += b.glow;
      await updateGlow(rid, b.glow);
    } catch (e) { /* 单个失败继续 */ }
    await sleep(250);
  }
  if (available <= 0) {
    await addLog('info', `[${source}] 检测完成：勾选主播暂无可用荧光棒，不赠送`);
    await closeTempTab();
    return { available: 0 };
  }
  await addLog('info', `[${source}] 检测到 ${available} 根可用荧光棒，按各主播设定数量分别赠送`);
  return { available, res: await runDonate('auto') };
}

chrome.alarms.onAlarm.addListener(async a => {
  const cfg = await getCfg();
  if (a.name === ALARM_UPDATE) { await checkUpdate(false); return; }
  if (a.name === ALARM) {
    if (cfg.autoEnabled) {
      await addLog('info', '[每日定时] 定时到点，开始自动检测');
      await scheduleRetry();
      await autoCheck('每日定时');
    }
    return;
  }
  if (a.name === ALARM_RETRY) {
    if (!cfg.autoEnabled || cfg.autoRetryEnabled === false) { await stopRetry(); return; }
    // 当日已成功送出且背包已空，残留 alarm 直接停掉，不再重复检测
    const s = await chrome.storage.local.get('lastSentDate');
    if (s.lastSentDate === today()) { await stopRetry(); return; }
    await autoCheck('额度重试', false, true);
  }
});
chrome.runtime.onInstalled.addListener(async () => {
  await scheduleAlarm();
  await scheduleUpdateAlarm();
});
chrome.runtime.onStartup.addListener(async () => {
  await scheduleAlarm();
  await scheduleUpdateAlarm();
  await sleep(6000); // 等登录态与页面环境就绪
  const cfg = await getCfg();
  if (cfg.autoOnStartup) await autoCheck('浏览器启动');
});

chrome.tabs.onUpdated.addListener(async (tabId, info, tab) => {
  if (info.status !== 'complete' || !tab.url || tab.url.indexOf('/directory/myFollow') < 0) return;
  const cfg = await getCfg();
  if (!cfg.autoEnabled || !cfg.autoOnPageOpen) return;
  await autoCheck('打开关注页');
});

/* ---------- 消息路由 ---------- */
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    switch (msg && msg.type) {
      case 'GET_STATE': {
        const r = await chrome.storage.local.get(['cfg', 'hosts', 'logs', 'progress', 'lastAutoDate', 'lastAutoCheck', 'lastClaimDate', 'login', 'hostUpdated', 'backpacks', 'updateInfo']);
        return { cfg: Object.assign({}, DEFAULT_CFG, r.cfg || {}), hosts: r.hosts || [], logs: r.logs || [], progress: r.progress || null, lastAutoDate: r.lastAutoDate, lastAutoCheck: r.lastAutoCheck, lastClaimDate: r.lastClaimDate, login: r.login, hostUpdated: r.hostUpdated, backpacks: r.backpacks || {}, updateInfo: r.updateInfo || null };
      }
      case 'SAVE_CFG': {
        const cfg = await saveCfg(msg.patch || {});
        if ('autoEnabled' in (msg.patch || {}) || 'autoTime' in (msg.patch || {}) || 'autoRetryEnabled' in (msg.patch || {})) await scheduleAlarm();
        if ('autoCheckUpdate' in (msg.patch || {})) await scheduleUpdateAlarm();
        return { cfg };
      }
      case 'REFRESH_FOLLOW': return { hosts: await refreshFollow() };
      case 'REFRESH_GLOW': {
        if (!(await getHosts()).length) return { error: '关注列表为空，请先点「刷新关注」' };
        const p = await prepareBeforeRefresh();
        return { entered: p, hosts: await refreshGlow(msg.rids) };
      }
      case 'CLAIM_DAILY_GIFT': return await claimDailyGift();
      case 'REFRESH_BACKPACK': {
        const p = await prepareBeforeRefresh();
        return { entered: p, data: await refreshBackpack(String(msg.rid || '')) };
      }
      case 'REFRESH_BACKPACKS': {
        const p = await prepareBeforeRefresh();
        return { entered: p, backpacks: await refreshBackpacks(msg.rids) };
      }
      case 'REFRESH_BADGES': return await refreshBadges(false);
      case 'DIAGNOSE_BADGE': {
        try {
          const r = await request(BADGE_API, 'GET', null, `${BASE}/member/cp/getFansBadgeList`);
          const p = parseBadgeHtml(r.text);
          return { ok: true, size: (r.text || '').length, levels: p.map, found: p.found, snippet: p.snippet };
        } catch (e) { return { ok: false, error: e.message || String(e) }; }
      }
      case 'TEST_STARTUP': return await autoCheck('手动测试', true);
      case 'DIAGNOSE_BACKPACK': {
        const rid = String(msg.rid || '');
        if (!rid) return { error: '请先选择房间' };
        const apis = [];
        let cookie = null;
        for (const api of BACKPACK_APIS) {
          try {
            const r = await request(`${api}?rid=${rid}`, 'GET', null, `${BASE}/${rid}`);
            if (r.cookie) cookie = r.cookie;
            let parsed = null, err = null;
            try { parsed = parseBackpack(r.text); } catch (e) { err = e.message; }
            const j = jsonParse(r.text) || {};
            const d = (j.data && typeof j.data === 'object') ? j.data : {};
            apis.push({
              api,
              raw: (r.text || '').slice(0, 1200),
              parsed: parsed ? {
                login: parsed.login, glow: parsed.glow, glowId: parsed.glowId,
                kinds: parsed.items.length, items: parsed.items.slice(0, 12), msg: parsed.msg || null
              } : null,
              stat: { totalNum: d.totalNum, validNum: d.validNum, unlockLevel: d.unlockLevel },
              err
            });
          } catch (e) { apis.push({ api, error: e.message || String(e) }); }
          await sleep(150);
        }
        return { ok: true, apis, cookie };
      }
      case 'DIAGNOSE': {
        try {
          const r = await request(`${FOLLOW_API}?sort=0&cid1=0&page=1`);
          let parsed = null, err = null;
          try { parsed = parseFollow(r.text); } catch (e) { err = e.message; }
          return { ok: true, raw: (r.text || '').slice(0, 400), parsed: parsed ? { count: parsed.list.length, pageCount: parsed.pageCount } : null, err };
        } catch (e) { return { ok: false, error: e.message || String(e) }; }
      }
      // 额度探针：不依赖背包 list，直接向送礼接口尝试送 1 根，用返回码判断账号真实额度状态
      case 'PROBE_DONATE': {
        const rid = String(msg.rid || '');
        if (!rid) return { error: '请先选择房间' };
        try {
          const body = { propId: String(PROP_ID), propCount: '1', roomId: rid, bizExt: '{"yzxq":{}}' };
          const r = await request(DONATE_API, 'POST', body, `${BASE}/${rid}`);
          const j = jsonParse(r.text);
          const raw = (r.text || '').slice(0, 1200);
          await addLog('info', `[额度探针] 房间 ${rid} 尝试赠送 1 根：${msgOf(j) || raw.slice(0, 160)}`);
          return { ok: true, api: DONATE_API, status: r.status, raw, error: j && (j.error !== undefined ? j.error : j.code), msg: msgOf(j) || null };
        } catch (e) { return { ok: false, error: e.message || String(e) }; }
      }
      case 'RUN': {
        // 手动一键赠送：先领礼包，再走赠送流程（自动检测链由 autoCheck 负责前置，避免重复进房）
        const p = await prepareBeforeRefresh();
        const res = await runDonate(msg.mode || 'manual');
        return res && res.error ? { error: res.error } : { entered: p, res };
      }
      case 'STOP': await chrome.storage.local.set({ abort: true }); await addLog('warn', '已请求停止'); return { ok: true };
      case 'CLEAR_LOGS': await chrome.storage.local.set({ logs: [] }); return { ok: true };
      case 'TEST_NOTIFY': {
        const cfg = await getCfg();
        try {
          await chrome.notifications.create('dy-ygb-test-' + Date.now(), {
            type: 'basic',
            iconUrl: chrome.runtime.getURL('icons/128.png'),
            title: '斗鱼荧光棒 · 通知测试',
            message: cfg.notifyEnabled === false
              ? '系统通知总开关当前是关闭的，请在设置里开启'
              : '系统通知已开启：任务结束发一条汇总（含成功明细），有失败再单独提示',
            priority: 0
          });
          return { ok: true, enabled: cfg.notifyEnabled !== false };
        } catch (e) { return { error: e.message || String(e) }; }
      }
      case 'PAGE_FOLLOW_DATA': {
        const p = parseFollow(msg.text);
        if (p && p.list.length) { await mergeHosts(p.list); return { ok: true, count: p.list.length }; }
        return { ok: false };
      }
      case 'OPEN_FOLLOW_PAGE': await chrome.tabs.create({ url: FOLLOW_PAGE }); return { ok: true };
      case 'CHECK_UPDATE': return await checkUpdate(true);
      default: return { ok: true };
    }
  })().then(r => sendResponse(r)).catch(e => sendResponse({ error: e.message || String(e) }));
  return true;
});
