'use strict';
/* ===== Storage ===== */
const KEY = 'tozeret-hours-v1';
const DEFAULT_TYPES = [
  { id: 'group',   name: 'מפגש קבוצתי',  color: '#2f7dd1', target: null },
  { id: 'social',  name: 'עשייה חברתית', color: '#1f9d6b', target: null },
  { id: 'seminar', name: 'סמינר',         color: '#8a5cd6', target: null },
  { id: 'trip',    name: 'טיול',          color: '#e08a1e', target: null },
  { id: 'other',   name: 'אחר',           color: '#7b8580', target: null },
];
const DEFAULT_START = '2026-10-11', DEFAULT_END = '2027-08-02';
function defaultState() {
  // Default scholarship period (Tozeret HaAretz 2026–27)
  return {
    settings: { start: DEFAULT_START, end: DEFAULT_END, target: 240 },
    types: DEFAULT_TYPES.map(t => ({ ...t })),
    entries: [],
  };
}
function normalize(s) {
  const d = defaultState();
  if (!s || typeof s !== 'object') return d;
  // Users still on the old automatic default period move to the official one
  if (s.settings && s.settings.start === '2026-10-01' && (s.settings.end === '2027-09-30' || s.settings.end === '2027-08-02')) {
    s.settings.start = DEFAULT_START; s.settings.end = DEFAULT_END;
  }
  return {
    settings: { ...d.settings, ...(s.settings || {}), target: Number(s.settings?.target) > 0 ? Number(s.settings.target) : 240 },
    types: Array.isArray(s.types) && s.types.length ? s.types : d.types,
    entries: Array.isArray(s.entries) ? s.entries : [],
  };
}
let state = defaultState();

/* ===== Auth + cloud sync ===== */
const AUTH_KEY = 'tozeret-auth';
let auth = (() => { try { return JSON.parse(localStorage.getItem(AUTH_KEY)) || null; } catch { return null; } })();
const cacheKey = () => `${KEY}:u:${auth.user.username.toLowerCase()}`;
const dirtyKey = () => `${cacheKey()}:dirty`;

async function api(path, opts = {}) {
  const headers = { 'content-type': 'application/json' };
  if (auth?.token) headers.authorization = `Bearer ${auth.token}`;
  const r = await fetch('/api' + path, { method: opts.method || 'GET', headers, body: opts.body ? JSON.stringify(opts.body) : undefined });
  let data = {}; try { data = await r.json(); } catch {}
  if (r.status === 401 && auth?.token && path !== '/login' && path !== '/password') { logoutLocal(); throw new Error(data.error || 'צריך להתחבר מחדש'); }
  if (!r.ok) throw new Error(data.error || `שגיאה (${r.status})`);
  return data;
}
function setSync(st) {
  const p = $('syncPill');
  p.classList.toggle('err', st === 'err');
  p.textContent = st === 'ok' ? '☁️✓' : st === 'saving' ? '☁️…' : '⚠️ לא מסונכרן';
  p.title = st === 'ok' ? 'שמור בענן' : st === 'saving' ? 'שומר…' : 'לא נשמר בענן – ינסה שוב אוטומטית';
}
let syncTimer = null, syncing = false;
function save() {
  if (!auth) return;
  try { localStorage.setItem(cacheKey(), JSON.stringify(state)); localStorage.setItem(dirtyKey(), '1'); } catch (e) {}
  setSync('saving');
  clearTimeout(syncTimer);
  syncTimer = setTimeout(pushNow, 500);
}
async function pushNow() {
  if (!auth || syncing) { if (syncing) syncTimer = setTimeout(pushNow, 800); return; }
  syncing = true;
  try {
    await api('/data', { method: 'PUT', body: { data: state } });
    localStorage.removeItem(dirtyKey());
    setSync('ok');
  } catch (e) {
    if (auth) { setSync('err'); clearTimeout(syncTimer); syncTimer = setTimeout(pushNow, 15000); }
  } finally { syncing = false; }
}
window.addEventListener('online', () => { if (auth && localStorage.getItem(dirtyKey())) pushNow(); });

async function loadUserData() {
  // Show cached copy immediately (fast + offline), then fetch from server
  try { const c = localStorage.getItem(cacheKey()); if (c) state = normalize(JSON.parse(c)); } catch {}
  viewMonth = null; renderAll();
  try {
    const { data } = await api('/data');
    if (localStorage.getItem(dirtyKey())) { pushNow(); return; } // local changes not yet uploaded win
    if (data) { state = normalize(data); setSync('ok'); }
    else {
      // New account: offer to import data from the earlier single-user version on this device
      let legacy = null; try { legacy = JSON.parse(localStorage.getItem(KEY)); } catch {}
      if (legacy?.entries?.length && confirm(`נמצאו במכשיר ${legacy.entries.length} רישומים מגרסה קודמת. לייבא אותם לחשבון שלך?`)) {
        state = normalize(legacy); localStorage.removeItem(KEY);
      } else state = defaultState();
      save();
    }
    try { localStorage.setItem(cacheKey(), JSON.stringify(state)); } catch {}
    viewMonth = null; renderAll();
    if (currentView === 'set') renderSettings();
  } catch (e) {
    if (auth) { setSync('err'); toast('אין חיבור – מוצגים הנתונים השמורים במכשיר'); }
  }
}
function applyAdmin() {
  const on = !!auth?.user?.isAdmin;
  $('admTab').classList.toggle('hidden', !on);
  if (!on && currentView === 'adm') document.querySelector('nav.tabs button[data-view=cal]').click();
}
async function refreshMe() {
  try { const { user } = await api('/me'); auth.user = user; localStorage.setItem(AUTH_KEY, JSON.stringify(auth)); applyAdmin(); } catch {}
}
function showAuth(show) { $('authScreen').classList.toggle('hidden', !show); }
function logoutLocal() {
  auth = null; localStorage.removeItem(AUTH_KEY); applyAdmin();
  state = defaultState(); clearTimeout(syncTimer);
  showAuth(true);
}
let authMode = 'login';
function setAuthMode(m) {
  authMode = m;
  $('tabLogin').classList.toggle('on', m === 'login'); $('tabRegister').classList.toggle('on', m === 'register');
  $('nameWrap').classList.toggle('hidden', m === 'login'); $('pass2Wrap').classList.toggle('hidden', m === 'login');
  $('aPass').autocomplete = m === 'login' ? 'current-password' : 'new-password';
  $('authSubmit').textContent = m === 'login' ? 'התחברות' : 'יצירת חשבון';
  $('authErr').textContent = '';
}
async function submitAuth(e) {
  e.preventDefault();
  const username = $('aUser').value.trim(), password = $('aPass').value;
  $('authErr').textContent = '';
  if (authMode === 'register' && password !== $('aPass2').value) { $('authErr').textContent = 'הסיסמאות לא תואמות'; return; }
  $('authSubmit').disabled = true;
  try {
    const res = await api(authMode === 'login' ? '/login' : '/register', { method: 'POST', body: { username, password, displayName: $('aName').value.trim() } });
    auth = { token: res.token, user: res.user };
    localStorage.setItem(AUTH_KEY, JSON.stringify(auth));
    applyAdmin();
    $('aPass').value = ''; $('aPass2').value = '';
    showAuth(false);
    await loadUserData();
    toast(`שלום ${auth.user.displayName} 👋`);
  } catch (err) { $('authErr').textContent = err.message === 'Failed to fetch' ? 'אין חיבור לאינטרנט' : err.message; }
  finally { $('authSubmit').disabled = false; }
}

/* ===== Helpers ===== */
const $ = id => document.getElementById(id);
const pad = n => String(n).padStart(2, '0');
const iso = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseIso = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const todayIso = () => iso(new Date());
const MONTHS = ['ינואר','פברואר','מרץ','אפריל','מאי','יוני','יולי','אוגוסט','ספטמבר','אוקטובר','נובמבר','דצמבר'];
const DOW = ['א׳','ב׳','ג׳','ד׳','ה׳','ו׳','ש׳'];
const DOW_LONG = ['ראשון','שני','שלישי','רביעי','חמישי','שישי','שבת'];
const fmtH = h => { const r = Math.round(h * 100) / 100; return (Number.isInteger(r) ? r : r.toFixed(2).replace(/0$/, '')) ; };
const fmtDateLong = s => { const d = parseIso(s); return `יום ${DOW_LONG[d.getDay()]}, ${d.getDate()} ב${MONTHS[d.getMonth()]} ${d.getFullYear()}`; };
const fmtDateShort = s => { const d = parseIso(s); return `${d.getDate()}.${d.getMonth() + 1}.${String(d.getFullYear()).slice(2)}`; };
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const typeById = id => state.types.find(t => t.id === id) || { id, name: 'לא ידוע', color: '#999' };
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const inRange = s => s >= state.settings.start && s <= state.settings.end;
const sum = arr => arr.reduce((a, e) => a + (Number(e.hours) || 0), 0);
function toast(msg) { const t = $('toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), 2200); }
function entriesOn(date) { return state.entries.filter(e => e.date === date); }
function rangeEntries() { return state.entries.filter(e => inRange(e.date)); }

/* ===== View state ===== */
let viewMonth; // Date at first of month
let calMode = 'month';
function clampViewMonth() {
  const s = parseIso(state.settings.start), e = parseIso(state.settings.end);
  const first = new Date(s.getFullYear(), s.getMonth(), 1), last = new Date(e.getFullYear(), e.getMonth(), 1);
  if (!viewMonth) {
    const t = new Date(); const tm = new Date(t.getFullYear(), t.getMonth(), 1);
    viewMonth = tm < first ? first : tm > last ? last : tm;
  }
  if (viewMonth < first) viewMonth = first;
  if (viewMonth > last) viewMonth = last;
  return { first, last };
}

/* ===== Progress card ===== */
function renderProgress() {
  const ents = rangeEntries();
  const total = sum(ents);
  $('hdrTotal').textContent = `${fmtH(total)} ש׳`;
  const target = Number(state.settings.target) || 0;
  const startD = parseIso(state.settings.start), endD = parseIso(state.settings.end);
  const today = parseIso(todayIso());
  const daysTotal = Math.round((endD - startD) / 864e5) + 1;
  const daysLeft = Math.max(0, Math.round((endD - today) / 864e5) + (today <= endD ? 1 : 0));
  const weeksLeft = daysLeft / 7;

  let segs = '';
  const denom = Math.max(target, total) || 1;
  state.types.forEach(t => {
    const h = sum(ents.filter(e => e.type === t.id));
    if (h > 0) segs += `<span style="width:${(h / denom) * 100}%;background:${t.color}" title="${esc(t.name)}"></span>`;
  });

  let html = `<div class="row" style="align-items:baseline"><span class="big">${fmtH(total)}</span><span class="muted">${target ? `מתוך ${fmtH(target)} שעות` : 'שעות'}</span>`;
  if (target) html += `<span class="grow"></span><b style="color:var(--brand)">${Math.min(100, Math.round(total / target * 100))}%</b>`;
  html += `</div>`;
  if (target) {
    const left = Math.max(0, target - total);
    const perWeek = weeksLeft > 0 ? left / weeksLeft : left;
    // ---- Pace vs. time ----
    const elapsed = today < startD ? 0 : today > endD ? daysTotal : Math.round((today - startD) / 864e5) + 1;
    const expected = target * elapsed / daysTotal;            // where you "should" be today
    const expPct = Math.min(100, expected / target * 100);
    html += `<div class="progress-wrap"><div class="progress" style="margin-top:8px">${segs}</div>
      ${elapsed > 0 && elapsed < daysTotal ? `<i class="marker" style="right:${expPct}%" title="איפה צריך להיות היום"></i>` : ''}</div>`;
    html += `<div class="stats">
      <div class="stat"><b>${fmtH(left)}</b><small>נשאר להשלים</small></div>
      <div class="stat"><b>${daysLeft}</b><small>ימים לסיום</small></div>
      <div class="stat"><b>${left > 0 ? fmtH(Math.round(perWeek * 10) / 10) : '✓'}</b><small>${left > 0 ? 'שעות בשבוע נדרשות מעכשיו' : 'הושלם!'}</small></div>
    </div>`;
    html += pacePanel({ total, target, left, elapsed, daysTotal, daysLeft, expected, today, endD });
  } else {
    html += `<div class="muted" style="font-size:13px;margin-top:6px">💡 אפשר להגדיר יעד שעות בלשונית <b>הגדרות</b> כדי לראות כמה נשאר.</div>`;
  }
  html += `<div class="muted" style="font-size:12px;margin-top:8px">תקופת המלגה: ${fmtDateShort(state.settings.start)} – ${fmtDateShort(state.settings.end)} (${daysTotal} ימים)</div>`;
  $('progressCard').innerHTML = html;
}

function pacePanel({ total, target, left, elapsed, daysTotal, daysLeft, expected, today, endD }) {
  if (elapsed === 0) return `<div class="pace neutral"><span class="pt">⏳ שנת המלגה עוד לא התחילה</span><div>כדי לעמוד ב-${fmtH(target)} שעות צריך בממוצע ${fmtH(Math.round(target / (daysTotal / 7) * 10) / 10)} שעות בשבוע.</div></div>`;
  if (left <= 0) return `<div class="pace good"><span class="pt">🎉 עמדת ביעד!</span><div>צברת ${fmtH(total)} שעות מתוך ${fmtH(target)}.</div></div>`;
  if (daysLeft === 0) return `<div class="pace bad"><span class="pt">תקופת המלגה הסתיימה</span><div>חסרו ${fmtH(left)} שעות להשלמת היעד.</div></div>`;

  const perDayTarget = target / daysTotal;
  const diff = total - expected;                       // + ahead, − behind
  const diffDays = Math.round(Math.abs(diff) / perDayTarget);
  const tol = Math.max(2, target * 0.02);
  const status = diff > tol ? 'good' : diff < -tol ? 'bad' : 'ok';
  const curWeek = total / elapsed * 7;                 // your average so far
  const needWeek = left / (daysLeft / 7);              // needed from now on
  const months = d => { const m = d / 30.44; return m < 1 ? `${Math.round(d)} ימים` : `${fmtH(Math.round(m * 10) / 10)} חודשים`; };

  let title, line;
  if (status === 'good') { title = `🚀 אתה מקדים את הקצב ב-${fmtH(Math.round(diff * 10) / 10)} שעות`; line = `זה בערך ${diffDays} ימים לפני הלוח.`; }
  else if (status === 'bad') { title = `⚠️ אתה בפיגור של ${fmtH(Math.round(-diff * 10) / 10)} שעות`; line = `זה בערך ${diffDays} ימים אחרי הלוח.`; }
  else { title = '✅ אתה בדיוק בקצב'; line = ''; }

  let proj = '';
  if (total > 0) {
    const daysNeeded = left / (total / elapsed);
    const finish = new Date(today.getTime() + daysNeeded * 864e5);
    const gap = Math.round((endD - finish) / 864e5);
    proj = `<div>📅 בקצב הנוכחי תסיים ב-<b>${fmtDateShort(iso(finish))}</b> – ${gap >= 0 ? `${months(gap)} לפני הסוף` : `<b>${months(-gap)} אחרי הסוף</b>`}.</div>`;
  } else {
    proj = `<div>עוד לא נרשמו שעות.</div>`;
  }
  return `<div class="pace ${status}">
    <span class="pt">${title}</span>
    <div>עברו ${elapsed} מתוך ${daysTotal} ימים (${Math.round(elapsed / daysTotal * 100)}%). לפי הלוח היית צריך להיות על ~${fmtH(Math.round(expected))} שעות, ויש לך ${fmtH(total)}. ${line}</div>
    ${proj}
    <div>⏱️ הקצב שלך עד עכשיו: <b>${fmtH(Math.round(curWeek * 10) / 10)}</b> ש׳/שבוע · נדרש מעכשיו: <b>${fmtH(Math.round(needWeek * 10) / 10)}</b> ש׳/שבוע${status === 'bad' ? ` (עוד ${fmtH(Math.round((needWeek - curWeek) * 10) / 10)} בשבוע)` : ''}.</div>
  </div>`;
}

/* ===== Month view ===== */
function renderMonth() {
  const { first, last } = clampViewMonth();
  const y = viewMonth.getFullYear(), m = viewMonth.getMonth();
  $('monthTitle').textContent = `${MONTHS[m]} ${y}`;
  $('prevM').disabled = viewMonth <= first;
  $('nextM').disabled = viewMonth >= last;
  $('dowRow').innerHTML = DOW.map(d => `<div class="dow">${d}</div>`).join('');
  const startDow = new Date(y, m, 1).getDay();
  const days = new Date(y, m + 1, 0).getDate();
  const t = todayIso();
  let html = '';
  for (let i = 0; i < startDow; i++) html += `<div class="day empty"></div>`;
  let monthTotal = 0;
  for (let d = 1; d <= days; d++) {
    const ds = `${y}-${pad(m + 1)}-${pad(d)}`;
    const ents = entriesOn(ds);
    const h = sum(ents);
    if (inRange(ds)) monthTotal += h;
    const typesHere = [...new Set(ents.map(e => e.type))];
    const cls = ['day', inRange(ds) ? '' : 'out', ds === t ? 'today' : '', ents.length ? 'has' : ''].join(' ');
    html += `<button class="${cls}" data-date="${ds}">
      <span>${d}</span>
      <span class="dots">${typesHere.map(id => `<i style="background:${typeById(id).color}"></i>`).join('')}</span>
      ${h ? `<span class="hrs">${fmtH(h)}ש׳</span>` : '<span></span>'}
    </button>`;
  }
  $('monthGrid').innerHTML = html;
  const n = state.entries.filter(e => e.date.startsWith(`${y}-${pad(m + 1)}`) && inRange(e.date)).length;
  $('monthSum').textContent = `סה״כ ב${MONTHS[m]}: ${fmtH(monthTotal)} שעות · ${n} רישומים`;
}

/* ===== Year view ===== */
function renderYear() {
  const { first, last } = clampViewMonth();
  const t = todayIso();
  let html = '';
  for (let cur = new Date(first); cur <= last; cur = new Date(cur.getFullYear(), cur.getMonth() + 1, 1)) {
    const y = cur.getFullYear(), m = cur.getMonth();
    const days = new Date(y, m + 1, 0).getDate();
    const startDow = new Date(y, m, 1).getDay();
    let cells = '';
    for (let i = 0; i < startDow; i++) cells += `<span></span>`;
    let mt = 0;
    for (let d = 1; d <= days; d++) {
      const ds = `${y}-${pad(m + 1)}-${pad(d)}`;
      const h = sum(entriesOn(ds));
      if (inRange(ds)) mt += h;
      const lvl = h <= 0 ? '' : h < 2 ? 'l1' : h < 4 ? 'l2' : h < 7 ? 'l3' : 'l4';
      cells += `<button class="md ${lvl} ${inRange(ds) ? '' : 'out'} ${ds === t ? 'today' : ''}" data-date="${ds}" title="${h ? fmtH(h) + ' ש׳' : ''}">${d}</button>`;
    }
    html += `<div class="mini"><h3><a href="#" data-month="${y}-${m}" style="color:inherit;text-decoration:none">${MONTHS[m]} ${y}</a><span class="muted">${fmtH(mt)} ש׳</span></h3><div class="grid7">${cells}</div></div>`;
  }
  $('yearGrid').innerHTML = html;
}

function renderCal() {
  renderProgress();
  if (calMode === 'month') renderMonth(); else renderYear();
}

/* ===== Summary ===== */
let filterType = 'all';
function renderSummary() {
  const ents = rangeEntries();
  const total = sum(ents);
  const target = Number(state.settings.target) || 0;
  const distinctDays = new Set(ents.map(e => e.date)).size;
  $('sumTotals').innerHTML = `<h2>סיכום שנת המלגה</h2>
    <div class="stats">
      <div class="stat"><b>${fmtH(total)}</b><small>סה״כ שעות</small></div>
      <div class="stat"><b>${ents.length}</b><small>רישומים</small></div>
      <div class="stat"><b>${distinctDays}</b><small>ימי פעילות</small></div>
    </div>
    ${target ? `<div class="progress" style="margin-top:10px"><span style="width:${Math.min(100, total / target * 100)}%;background:var(--brand)"></span></div>
    <div class="muted" style="font-size:13px;margin-top:4px">${fmtH(total)} / ${fmtH(target)} (${Math.round(total / target * 100)}%)</div>` : ''}`;

  // by type
  const max = Math.max(1, ...state.types.map(t => sum(ents.filter(e => e.type === t.id))));
  const known = new Set(state.types.map(t => t.id));
  const orphan = ents.filter(e => !known.has(e.type));
  let bt = state.types.map(t => {
    const h = sum(ents.filter(e => e.type === t.id));
    return `<div class="bar-row"><span class="name"><span class="badge" style="background:${t.color}">${esc(t.name)}</span></span>
      <span class="bar"><span style="width:${(h / max) * 100}%;background:${t.color}"></span></span>
      <span class="val">${fmtH(h)}</span></div>`;
  }).join('');
  if (orphan.length) bt += `<div class="muted" style="font-size:13px">ללא סוג (סוג שנמחק): ${fmtH(sum(orphan))} ש׳</div>`;
  $('sumByType').innerHTML = bt;

  // by month
  const s = parseIso(state.settings.start), e = parseIso(state.settings.end);
  const months = [];
  for (let cur = new Date(s.getFullYear(), s.getMonth(), 1); cur <= e; cur = new Date(cur.getFullYear(), cur.getMonth() + 1, 1)) {
    const key = `${cur.getFullYear()}-${pad(cur.getMonth() + 1)}`;
    months.push({ label: MONTHS[cur.getMonth()].slice(0, 3), h: sum(ents.filter(x => x.date.startsWith(key))) });
  }
  const mm = Math.max(1, ...months.map(x => x.h));
  $('sumByMonth').innerHTML = months.map(x => `<div class="mb"><b>${x.h ? fmtH(x.h) : ''}</b><span class="col" style="height:${(x.h / mm) * 100}%"></span>${x.label}</div>`).join('');

  // filter chips
  $('filterChips').innerHTML = `<button class="chip ${filterType === 'all' ? 'on' : ''}" data-ft="all" style="${filterType === 'all' ? 'background:var(--brand)' : ''}">הכל</button>` +
    state.types.map(t => `<button class="chip ${filterType === t.id ? 'on' : ''}" data-ft="${t.id}" style="${filterType === t.id ? `background:${t.color}` : ''}">${esc(t.name)}</button>`).join('');
  renderList();
}
function filteredEntries() {
  const q = $('search').value.trim().toLowerCase();
  const from = $('fFrom').value, to = $('fTo').value;
  return state.entries.filter(e =>
    (filterType === 'all' || e.type === filterType) &&
    (!from || e.date >= from) && (!to || e.date <= to) &&
    (!q || (e.name || '').toLowerCase().includes(q) || (e.note || '').toLowerCase().includes(q))
  ).sort((a, b) => b.date.localeCompare(a.date) || (b.from || '').localeCompare(a.from || ''));
}
function entryHtml(e, showDate, actions = true) {
  const t = typeById(e.type);
  return `<div class="entry">
    <div class="h" style="color:${t.color}">${fmtH(e.hours)}<div class="muted" style="font-size:11px;font-weight:400">שעות</div></div>
    <div class="grow">
      <div class="t">${esc(e.name || t.name)}</div>
      <div class="meta"><span class="badge" style="background:${t.color}">${esc(t.name)}</span>
        ${showDate ? ` · ${fmtDateShort(e.date)}` : ''}${e.from && e.to ? ` · ${e.from}–${e.to}` : ''}</div>
      ${e.note ? `<div class="meta" style="margin-top:2px">${esc(e.note)}</div>` : ''}
    </div>
    ${actions ? `<button class="iconbtn" data-edit="${e.id}" aria-label="עריכה">✏️</button>
    <button class="iconbtn" data-del="${e.id}" aria-label="מחיקה">🗑️</button>` : ''}
  </div>`;
}
function renderList() {
  const list = filteredEntries();
  $('filterSum').textContent = `${list.length} רישומים · ${fmtH(sum(list))} שעות`;
  $('allList').innerHTML = list.length ? list.map(e => entryHtml(e, true)).join('') : `<div class="empty-state">אין רישומים עדיין</div>`;
}

/* ===== Sheet (day + form) ===== */
let sheetDate = null, editingId = null, pickedType = null;
// sheetMode: 'view' = read-only list of the day's entries; 'manage' = entries with edit/delete icons; 'form' = add/edit form open
let sheetMode = 'form';
function openSheet(date, editId, forceForm) {
  sheetDate = date || todayIso();
  editingId = null;
  resetForm(sheetDate);
  if (editId) startEdit(editId);
  sheetMode = (editId || forceForm || !entriesOn(sheetDate).length) ? 'form' : 'view';
  renderSheet();
  $('backdrop').classList.add('show');
  $('sheet').classList.add('show');
}
function closeSheet() { $('backdrop').classList.remove('show'); $('sheet').classList.remove('show'); editingId = null; }
function renderSheet() {
  $('sheetTitle').textContent = fmtDateLong(sheetDate);
  const ents = entriesOn(sheetDate);
  if (!ents.length) sheetMode = 'form';
  $('dayEntries').innerHTML = ents.length
    ? ents.map(e => entryHtml(e, false, sheetMode !== 'view')).join('') + `<div class="muted" style="font-size:14px;margin-top:6px">סה״כ ביום: <b>${fmtH(sum(ents))}</b> שעות</div>`
    : `<div class="muted" style="font-size:14px">אין פעילות רשומה ביום הזה.</div>`;
  if (!inRange(sheetDate)) $('dayEntries').innerHTML += `<div style="color:var(--danger);font-size:13px;margin-top:6px">⚠️ התאריך מחוץ לתקופת המלגה שהוגדרה – לא ייכלל בסיכום.</div>`;
  $('entryForm').classList.toggle('hidden', sheetMode !== 'form');
  $('viewActions').classList.toggle('hidden', sheetMode === 'form');
  $('btnEditDay').classList.toggle('hidden', sheetMode !== 'view');
}
function renderTypePick() {
  $('typePick').innerHTML = state.types.map(t =>
    `<button data-type="${t.id}" class="${pickedType === t.id ? 'on' : ''}" style="${pickedType === t.id ? `background:${t.color};border-color:${t.color}` : `border-color:${t.color}55`}">${esc(t.name)}</button>`).join('');
}
function resetForm(date) {
  pickedType = state.types[0]?.id || null;
  $('fDate').value = date;
  $('fName').value = ''; $('fHours').value = ''; $('fNote').value = ''; $('fFromT').value = ''; $('fToT').value = '';
  $('formTitle').textContent = 'הוספת פעילות';
  $('saveEntry').textContent = 'שמירה';
  $('cancelEdit').classList.add('hidden');
  renderTypePick();
  renderNameSuggest();
}
function renderNameSuggest() {
  const names = [...new Set(state.entries.filter(e => !pickedType || e.type === pickedType).map(e => e.name).filter(Boolean))].slice(0, 30);
  $('nameSuggest').innerHTML = names.map(n => `<option value="${esc(n)}">`).join('');
}
function startEdit(id) {
  const e = state.entries.find(x => x.id === id); if (!e) return;
  editingId = id; sheetDate = e.date; pickedType = e.type;
  $('fDate').value = e.date; $('fName').value = e.name || ''; $('fHours').value = e.hours;
  $('fNote').value = e.note || ''; $('fFromT').value = e.from || ''; $('fToT').value = e.to || '';
  $('formTitle').textContent = 'עריכת פעילות';
  $('saveEntry').textContent = 'עדכון';
  $('cancelEdit').classList.remove('hidden');
  renderTypePick();
}
function calcFromTimes() {
  const a = $('fFromT').value, b = $('fToT').value;
  if (!a || !b) return;
  const [ah, am] = a.split(':').map(Number), [bh, bm] = b.split(':').map(Number);
  let mins = (bh * 60 + bm) - (ah * 60 + am);
  if (mins < 0) mins += 24 * 60; // past midnight
  $('fHours').value = Math.round(mins / 60 * 100) / 100;
}
function saveEntry() {
  const date = $('fDate').value;
  const hours = parseFloat($('fHours').value);
  if (!date) return toast('צריך לבחור תאריך');
  if (!pickedType) return toast('צריך לבחור סוג פעילות');
  if (!(hours > 0)) return toast('צריך להזין מספר שעות');
  if (hours > 24) return toast('אי אפשר יותר מ-24 שעות ביום אחד');
  const data = { date, type: pickedType, name: $('fName').value.trim(), hours, from: $('fFromT').value || null, to: $('fToT').value || null, note: $('fNote').value.trim() };
  if (editingId) {
    const e = state.entries.find(x => x.id === editingId);
    Object.assign(e, data, { updatedAt: Date.now() });
    toast('עודכן ✓');
  } else {
    state.entries.push({ id: uid(), ...data, createdAt: Date.now() });
    toast(`נוספו ${fmtH(hours)} שעות ✓`);
  }
  save();
  editingId = null;
  closeSheet();
  // Jump the calendar to the month of the saved entry
  const d = parseIso(date); viewMonth = new Date(d.getFullYear(), d.getMonth(), 1);
  renderAll();
}
function deleteEntry(id) {
  const e = state.entries.find(x => x.id === id); if (!e) return;
  if (!confirm(`למחוק את "${e.name || typeById(e.type).name}" (${fmtH(e.hours)} ש׳)?`)) return;
  state.entries = state.entries.filter(x => x.id !== id);
  save();
  if (editingId === id) resetForm(sheetDate);
  renderSheet(); renderAll();
  toast('נמחק');
}

/* ===== Settings ===== */
function renderSettings() {
  if (auth) $('acctInfo').innerHTML = `מחובר/ת בתור <b>${esc(auth.user.displayName)}</b> <span class="muted">(@${esc(auth.user.username)})</span>`;
  $('sStart').value = state.settings.start;
  $('sEnd').value = state.settings.end;
  $('sTarget').value = state.settings.target ?? '';
  renderTypesEdit(state.types);
}
function renderTypesEdit(types) {
  $('typesEdit').innerHTML = types.map((t, i) => `<div class="type-edit" data-i="${i}" data-id="${t.id}">
    <input type="color" value="${t.color}" class="tc">
    <input class="tn grow" value="${esc(t.name)}" placeholder="שם הסוג">
    <button class="iconbtn tdel" aria-label="מחיקת סוג">🗑️</button>
  </div>`).join('');
}
function readTypesEdit() {
  return [...document.querySelectorAll('#typesEdit .type-edit')].map(row => ({
    id: row.dataset.id,
    name: row.querySelector('.tn').value.trim(),
    color: row.querySelector('.tc').value,
    target: null,
  }));
}

/* ===== Export / import ===== */
function download(name, content, mime) {
  const blob = new Blob([content], { type: mime });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function exportCsv() {
  const rows = [['תאריך', 'יום', 'סוג פעילות', 'שם הפעילות', 'משעה', 'עד שעה', 'שעות', 'הערה']];
  const list = [...state.entries].sort((a, b) => a.date.localeCompare(b.date));
  list.forEach(e => { const d = parseIso(e.date); rows.push([fmtDateShort(e.date), DOW_LONG[d.getDay()], typeById(e.type).name, e.name || '', e.from || '', e.to || '', e.hours, e.note || '']); });
  rows.push([]);
  rows.push(['', '', '', 'סה״כ', '', '', sum(rangeEntries()), '']);
  state.types.forEach(t => rows.push(['', '', t.name, '', '', '', sum(rangeEntries().filter(e => e.type === t.id)), '']));
  const csv = '﻿' + rows.map(r => r.map(c => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
  download(`שעות-מלגה-${todayIso()}.csv`, csv, 'text/csv;charset=utf-8');
}
function exportJson() {
  download(`גיבוי-שעות-מלגה-${todayIso()}.json`, JSON.stringify({ app: 'tozeret-hours', version: 1, exportedAt: new Date().toISOString(), ...state }, null, 2), 'application/json');
}
function importJson(file) {
  const r = new FileReader();
  r.onload = () => {
    try {
      const d = JSON.parse(r.result);
      if (!Array.isArray(d.entries)) throw new Error('bad');
      if (!confirm(`לשחזר ${d.entries.length} רישומים? הנתונים הנוכחיים יוחלפו.`)) return;
      const def = defaultState();
      state = { settings: { ...def.settings, ...(d.settings || {}) }, types: d.types?.length ? d.types : def.types, entries: d.entries };
      save(); viewMonth = null; renderAll(); renderSettings(); toast('שוחזר ✓');
    } catch (e) { toast('קובץ גיבוי לא תקין'); }
  };
  r.readAsText(file);
}

/* ===== Render all ===== */
let currentView = 'cal';
function renderAll() {
  renderCal();
  if (currentView === 'sum') renderSummary();
}

/* ===== Events ===== */
document.querySelectorAll('nav.tabs button').forEach(b => b.addEventListener('click', () => {
  currentView = b.dataset.view;
  document.querySelectorAll('nav.tabs button').forEach(x => x.classList.toggle('active', x === b));
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + currentView));
  $('fab').classList.toggle('hidden', currentView === 'set' || currentView === 'adm');
  if (currentView === 'adm' && window.admin) window.admin.open();
  if (currentView === 'sum') renderSummary();
  if (currentView === 'set') renderSettings();
  if (currentView === 'cal') renderCal();
  window.scrollTo(0, 0);
}));
$('segMonth').onclick = () => { calMode = 'month'; $('segMonth').classList.add('on'); $('segYear').classList.remove('on'); $('calMonth').classList.remove('hidden'); $('calYear').classList.add('hidden'); renderCal(); };
$('segYear').onclick = () => { calMode = 'year'; $('segYear').classList.add('on'); $('segMonth').classList.remove('on'); $('calYear').classList.remove('hidden'); $('calMonth').classList.add('hidden'); renderCal(); };
$('prevM').onclick = () => { viewMonth = new Date(viewMonth.getFullYear(), viewMonth.getMonth() - 1, 1); renderCal(); };
$('nextM').onclick = () => { viewMonth = new Date(viewMonth.getFullYear(), viewMonth.getMonth() + 1, 1); renderCal(); };
$('btnToday').onclick = () => { viewMonth = null; if (calMode !== 'month') $('segMonth').click(); else renderCal(); };
// swipe months
(() => { let x0 = null; const g = $('calMonth');
  g.addEventListener('touchstart', e => { x0 = e.touches[0].clientX; }, { passive: true });
  g.addEventListener('touchend', e => { if (x0 === null) return; const dx = e.changedTouches[0].clientX - x0; x0 = null;
    if (Math.abs(dx) > 60) { (dx > 0 ? $('nextM') : $('prevM')).disabled || (dx > 0 ? $('nextM') : $('prevM')).click(); } });
})();
$('monthGrid').addEventListener('click', e => { const b = e.target.closest('[data-date]'); if (b) openSheet(b.dataset.date); });
$('yearGrid').addEventListener('click', e => {
  const m = e.target.closest('[data-month]');
  if (m) { e.preventDefault(); const [y, mo] = m.dataset.month.split('-').map(Number); viewMonth = new Date(y, mo, 1); $('segMonth').click(); return; }
  const b = e.target.closest('[data-date]'); if (b) openSheet(b.dataset.date);
});
$('fab').onclick = () => openSheet(todayIso(), null, true);
$('btnEditDay').onclick = () => {
  const ents = entriesOn(sheetDate);
  if (ents.length === 1) { startEdit(ents[0].id); sheetMode = 'form'; }
  else sheetMode = 'manage'; // pick which entry to edit/delete
  renderSheet();
  if (sheetMode === 'form') $('formTitle').scrollIntoView({ behavior: 'smooth' });
};
$('btnAddDay').onclick = () => { editingId = null; resetForm(sheetDate); sheetMode = 'form'; renderSheet(); $('formTitle').scrollIntoView({ behavior: 'smooth' }); };
$('backdrop').onclick = closeSheet;
$('closeSheet').onclick = closeSheet;
$('typePick').addEventListener('click', e => { const b = e.target.closest('[data-type]'); if (!b) return; pickedType = b.dataset.type; renderTypePick(); renderNameSuggest(); });
$('fFromT').addEventListener('change', calcFromTimes);
$('fToT').addEventListener('change', calcFromTimes);
$('fDate').addEventListener('change', () => { if ($('fDate').value && !editingId) { sheetDate = $('fDate').value; renderSheet(); } });
$('quickH').innerHTML = [0.5, 1, 1.5, 2, 3, 4, 5, 8].map(h => `<button data-h="${h}">${h}</button>`).join('');
$('quickH').addEventListener('click', e => { const b = e.target.closest('[data-h]'); if (b) $('fHours').value = b.dataset.h; });
$('saveEntry').onclick = saveEntry;
$('cancelEdit').onclick = () => { editingId = null; resetForm(sheetDate); if (entriesOn(sheetDate).length) sheetMode = 'view'; renderSheet(); };
function listClicks(e) {
  const ed = e.target.closest('[data-edit]'), dl = e.target.closest('[data-del]');
  if (ed) { const en = state.entries.find(x => x.id === ed.dataset.edit); if (!$('sheet').classList.contains('show')) openSheet(en.date, en.id); else { startEdit(en.id); sheetMode = 'form'; renderSheet(); } $('formTitle').scrollIntoView({ behavior: 'smooth' }); }
  if (dl) deleteEntry(dl.dataset.del);
}
$('dayEntries').addEventListener('click', listClicks);
$('allList').addEventListener('click', listClicks);
$('filterChips').addEventListener('click', e => { const b = e.target.closest('[data-ft]'); if (b) { filterType = b.dataset.ft; renderSummary(); } });
['search', 'fFrom', 'fTo'].forEach(id => $(id).addEventListener('input', renderList));

$('saveSettings').onclick = () => {
  const s = $('sStart').value, e = $('sEnd').value, t = $('sTarget').value;
  if (!s || !e) return toast('צריך תאריך התחלה וסיום');
  if (s > e) return toast('תאריך ההתחלה אחרי תאריך הסיום');
  if (!(Number(t) > 0)) return toast('צריך יעד שעות גדול מ-0');
  state.settings = { start: s, end: e, target: Number(t) };
  save(); viewMonth = null; renderAll(); toast('נשמר ✓');
};
$('addType').onclick = () => {
  const types = readTypesEdit();
  const palette = ['#d14f7a', '#3aa6a6', '#a67c3a', '#5b6fd6', '#c2452d'];
  types.push({ id: 't' + uid(), name: '', color: palette[types.length % palette.length], target: null });
  renderTypesEdit(types);
  const rows = document.querySelectorAll('#typesEdit .tn'); rows[rows.length - 1].focus();
};
$('typesEdit').addEventListener('click', e => {
  const b = e.target.closest('.tdel'); if (!b) return;
  const row = b.closest('.type-edit'); const id = row.dataset.id;
  const used = state.entries.filter(x => x.type === id).length;
  if (used && !confirm(`יש ${used} רישומים מהסוג הזה. למחוק את הסוג בכל זאת? (הרישומים יישארו ויופיעו כ"לא ידוע")`)) return;
  const types = readTypesEdit().filter(t => t.id !== id);
  renderTypesEdit(types);
});
$('saveTypes').onclick = () => {
  const types = readTypesEdit();
  if (!types.length) return toast('צריך לפחות סוג אחד');
  if (types.some(t => !t.name)) return toast('לכל סוג צריך שם');
  state.types = types; save(); renderAll(); toast('הסוגים נשמרו ✓');
};
$('exportCsv').onclick = exportCsv;
$('exportJson').onclick = exportJson;
$('importJsonBtn').onclick = () => $('importJson').click();
$('importJson').onchange = e => { if (e.target.files[0]) importJson(e.target.files[0]); e.target.value = ''; };
$('wipe').onclick = () => {
  if (!confirm('למחוק את כל הרישומים וההגדרות? (מומלץ לגבות קודם)')) return;
  if (!confirm('בטוח? אין דרך חזרה.')) return;
  state = defaultState(); save(); viewMonth = null; renderAll(); renderSettings(); toast('נמחק');
};
$('deleteAccount').onclick = async () => {
  if (!confirm('למחוק את החשבון וכל השעות שלו לצמיתות?')) return;
  if (!confirm('בטוח? אין דרך חזרה.')) return;
  try { await api('/account', { method: 'DELETE' }); localStorage.removeItem(cacheKey()); localStorage.removeItem(dirtyKey()); logoutLocal(); toast('החשבון נמחק'); }
  catch (e) { toast(e.message); }
};
$('btnLogout').onclick = async () => {
  if (localStorage.getItem(dirtyKey()) && !confirm('יש שינויים שעוד לא נשמרו בענן. להתנתק בכל זאת?')) return;
  try { await api('/logout', { method: 'POST' }); } catch {}
  try { localStorage.removeItem(cacheKey()); localStorage.removeItem(dirtyKey()); } catch {}
  logoutLocal();
  document.querySelector('nav.tabs button[data-view=cal]').click();
};
$('btnChangePass').onclick = () => $('passWrap').classList.toggle('hidden');
$('savePass').onclick = async () => {
  try {
    await api('/password', { method: 'POST', body: { oldPassword: $('pOld').value, newPassword: $('pNew').value } });
    $('pOld').value = ''; $('pNew').value = ''; $('passWrap').classList.add('hidden'); toast('הסיסמה עודכנה ✓');
  } catch (e) { toast(e.message); }
};
$('tabLogin').onclick = () => setAuthMode('login');
$('tabRegister').onclick = () => setAuthMode('register');
$('authForm').addEventListener('submit', submitAuth);

/* ===== PWA ===== */
let deferredPrompt = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferredPrompt = e; $('installBtn').classList.remove('hidden'); });
$('installBtn').onclick = async () => { if (!deferredPrompt) return; deferredPrompt.prompt(); await deferredPrompt.userChoice; deferredPrompt = null; $('installBtn').classList.add('hidden'); };
if (window.matchMedia('(display-mode: standalone)').matches) $('installCard').classList.add('hidden');
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

renderAll();
if (auth?.token) { showAuth(false); applyAdmin(); loadUserData(); refreshMe(); }
else showAuth(true);
