'use strict';
/* ===== Admin area (visible only to users with is_admin on the server; every endpoint re-checks) ===== */
(() => {
  let users = [], sortBy = 'name', current = null; // current = { user, data }

  function pace(u) {
    if (!u.start || !u.end) return { cls: 'neutral', label: 'אין נתונים', diff: 0 };
    const s = parseIso(u.start), e = parseIso(u.end), t = parseIso(todayIso());
    const daysTotal = Math.round((e - s) / 864e5) + 1;
    const elapsed = t < s ? 0 : t > e ? daysTotal : Math.round((t - s) / 864e5) + 1;
    const target = u.target || 240;
    if (u.total >= target) return { cls: 'good', label: '🎉 השלים', diff: u.total - target };
    if (elapsed === 0) return { cls: 'neutral', label: 'טרם התחיל', diff: 0 };
    const expected = target * elapsed / daysTotal;
    const diff = u.total - expected, tol = Math.max(2, target * 0.02);
    if (diff > tol) return { cls: 'good', label: `מקדים ב-${fmtH(Math.round(diff))}`, diff };
    if (diff < -tol) return { cls: 'bad', label: `פיגור ${fmtH(Math.round(-diff))}`, diff };
    return { cls: 'ok', label: 'בקצב', diff };
  }
  const when = ts => ts ? new Date(ts).toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric', year: '2-digit' }) : '—';

  async function load() {
    $('admList').innerHTML = `<div class="empty-state">טוען…</div>`;
    try { ({ users } = await api('/admin/users')); render(); }
    catch (e) { $('admList').innerHTML = `<div class="empty-state">${esc(e.message)}</div>`; }
  }

  function render() {
    const n = users.length;
    const totalH = users.reduce((a, u) => a + u.total, 0);
    const behind = users.filter(u => pace(u).cls === 'bad').length;
    const done = users.filter(u => u.total >= u.target).length;
    $('admStats').innerHTML = `<h2>🛡️ אזור מנהל</h2>
      <div class="stats">
        <div class="stat"><b>${n}</b><small>משתמשים</small></div>
        <div class="stat"><b>${fmtH(Math.round(totalH))}</b><small>סה״כ שעות</small></div>
        <div class="stat"><b>${n ? fmtH(Math.round(totalH / n * 10) / 10) : 0}</b><small>ממוצע למשתמש</small></div>
      </div>
      <div class="stats">
        <div class="stat"><b style="color:#2f9d7a">${done}</b><small>השלימו יעד</small></div>
        <div class="stat"><b style="color:#c2452d">${behind}</b><small>בפיגור</small></div>
        <div class="stat"><b>${users.filter(u => u.sessions > 0).length}</b><small>מחוברים במכשיר</small></div>
      </div>`;

    const q = $('admSearch').value.trim().toLowerCase();
    let list = users.filter(u => !q || u.username.toLowerCase().includes(q) || (u.displayName || '').toLowerCase().includes(q));
    const cmp = {
      name: (a, b) => a.displayName.localeCompare(b.displayName, 'he'),
      hours: (a, b) => b.total - a.total,
      pace: (a, b) => pace(a).diff - pace(b).diff,
      recent: (a, b) => b.createdAt - a.createdAt,
    }[sortBy];
    list.sort(cmp);
    $('admList').innerHTML = list.length ? list.map(u => {
      const p = pace(u);
      return `<div class="urow" data-uid="${u.id}">
        <div class="avatar">${esc((u.displayName || u.username).slice(0, 1))}</div>
        <div class="grow">
          <div class="row" style="gap:6px"><b>${esc(u.displayName)}</b>${u.isAdmin ? '<span class="tag ok">מנהל</span>' : ''}<span class="tag ${p.cls}">${p.label}</span></div>
          <div class="meta muted" style="font-size:12px">@${esc(u.username)} · ${u.entries} רישומים · עדכון אחרון ${when(u.updatedAt)}</div>
          <div class="mini-prog"><span style="width:${Math.min(100, u.total / u.target * 100)}%"></span></div>
        </div>
        <div style="text-align:center;min-width:56px"><b style="font-size:18px">${fmtH(u.total)}</b><div class="muted" style="font-size:11px">/ ${fmtH(u.target)}</div></div>
      </div>`;
    }).join('') : `<div class="empty-state">אין משתמשים</div>`;
  }

  /* ---- user detail sheet ---- */
  async function openUser(id) {
    $('admTitle').textContent = 'טוען…'; $('admBody').innerHTML = '';
    $('admBackdrop').classList.add('show'); $('admSheet').classList.add('show');
    try {
      const r = await api(`/admin/users/${id}`);
      current = { user: r.user, data: normalize(r.data), updatedAt: r.updatedAt, hasData: !!r.data };
      renderUser();
    } catch (e) { $('admTitle').textContent = e.message; }
  }
  function closeUser() { $('admBackdrop').classList.remove('show'); $('admSheet').classList.remove('show'); current = null; }

  function renderUser() {
    const { user, data } = current;
    const tById = id => data.types.find(t => t.id === id) || { name: 'לא ידוע', color: '#999' };
    const inR = e => e.date >= data.settings.start && e.date <= data.settings.end;
    const ents = [...data.entries].sort((a, b) => b.date.localeCompare(a.date));
    const total = sum(data.entries.filter(inR));
    const summ = { start: data.settings.start, end: data.settings.end, target: Number(data.settings.target) || 240, total };
    const p = pace(summ);
    const byType = data.types.map(t => ({ t, h: sum(data.entries.filter(e => inR(e) && e.type === t.id)) })).filter(x => x.h > 0);

    $('admTitle').innerHTML = `${esc(user.displayName)} <span class="muted" style="font-size:14px;font-weight:400">@${esc(user.username)}</span>`;
    $('admBody').innerHTML = `
      <div class="card" style="margin-top:10px">
        <div class="row" style="align-items:baseline"><span class="big">${fmtH(total)}</span><span class="muted">מתוך ${fmtH(summ.target)} שעות</span><span class="grow"></span><span class="tag ${p.cls}" style="font-size:13px">${p.label}</span></div>
        <div class="progress" style="margin-top:8px"><span style="width:${Math.min(100, total / summ.target * 100)}%;background:var(--brand)"></span></div>
        <div class="chips" style="margin-top:10px">${byType.map(x => `<span class="badge" style="background:${x.t.color}">${esc(x.t.name)}: ${fmtH(x.h)}</span>`).join('') || '<span class="muted" style="font-size:13px">אין שעות עדיין</span>'}</div>
        <div class="muted" style="font-size:12px;margin-top:8px">נרשם ב-${when(user.createdAt)} · עדכון אחרון ${when(current.updatedAt)}</div>
      </div>

      <div class="card">
        <h2>הגדרות המשתמש</h2>
        <label>שם לתצוגה</label><input id="aeName" value="${esc(user.displayName)}">
        <div class="row">
          <div class="grow"><label>תאריך התחלה</label><input type="date" id="aeStart" value="${data.settings.start}"></div>
          <div class="grow"><label>תאריך סיום</label><input type="date" id="aeEnd" value="${data.settings.end}"></div>
        </div>
        <label>יעד שעות</label><input type="number" id="aeTarget" min="1" value="${summ.target}">
        <button class="btn small" id="aeSave" style="margin-top:10px">שמירת הגדרות</button>
      </div>

      <div class="card">
        <h2>רישומים (${ents.length})</h2>
        ${ents.length ? ents.map(e => { const t = tById(e.type); return `<div class="entry">
          <div class="h" style="color:${t.color}">${fmtH(e.hours)}<div class="muted" style="font-size:11px;font-weight:400">שעות</div></div>
          <div class="grow"><div class="t">${esc(e.name || t.name)}</div>
            <div class="meta"><span class="badge" style="background:${t.color}">${esc(t.name)}</span> · ${fmtDateShort(e.date)}${e.from && e.to ? ` · ${e.from}–${e.to}` : ''}${inR(e) ? '' : ' · <span style="color:var(--danger)">מחוץ לתקופה</span>'}</div>
            ${e.note ? `<div class="meta">${esc(e.note)}</div>` : ''}</div>
          <button class="iconbtn" data-adel="${e.id}" aria-label="מחיקה">🗑️</button></div>`; }).join('') : '<div class="muted">אין רישומים</div>'}
      </div>

      <div class="card">
        <h2>פעולות</h2>
        <div class="row">
          <button class="btn small ghost" id="aeReset">איפוס סיסמה</button>
          <button class="btn small ghost" id="aeLogout">ניתוק מכל המכשירים</button>
          <button class="btn small ghost" id="aeCsv">ייצוא שעות</button>
          <button class="btn small ghost" id="aeAdmin">${user.isAdmin ? 'הסרת הרשאת מנהל' : 'הפיכה למנהל'}</button>
          <button class="btn small danger" id="aeDelete">מחיקת משתמש</button>
        </div>
        <div id="aeTemp"></div>
      </div>`;
  }

  async function saveData(msg) {
    const r = await api(`/admin/users/${current.user.id}/data`, { method: 'PUT', body: { data: current.data } });
    current.updatedAt = r.updatedAt;
    toast(msg || 'נשמר ✓');
    if (current.user.username.toLowerCase() === auth.user.username.toLowerCase()) loadUserData(); // edited myself
  }

  $('admBody').addEventListener('click', async e => {
    if (!current) return;
    const id = current.user.id;
    try {
      const del = e.target.closest('[data-adel]');
      if (del) {
        const en = current.data.entries.find(x => x.id === del.dataset.adel);
        if (!confirm(`למחוק את "${en.name || 'הרישום'}" (${fmtH(en.hours)} ש׳, ${fmtDateShort(en.date)}) של ${current.user.displayName}?`)) return;
        current.data.entries = current.data.entries.filter(x => x.id !== en.id);
        await saveData('הרישום נמחק'); renderUser(); load(); return;
      }
      switch (e.target.id) {
        case 'aeSave': {
          const s = $('aeStart').value, en = $('aeEnd').value, t = Number($('aeTarget').value), name = $('aeName').value.trim();
          if (!s || !en || s > en) return toast('תאריכים לא תקינים');
          if (!(t > 0)) return toast('יעד לא תקין');
          current.data.settings = { ...current.data.settings, start: s, end: en, target: t };
          if (name && name !== current.user.displayName) { await api(`/admin/users/${id}`, { method: 'PATCH', body: { displayName: name } }); current.user.displayName = name; }
          await saveData(); renderUser(); load(); break;
        }
        case 'aeReset': {
          if (!confirm(`לאפס את הסיסמה של ${current.user.displayName}? הוא ינותק מכל המכשירים.`)) return;
          const r = await api(`/admin/users/${id}/reset-password`, { method: 'POST' });
          $('aeTemp').innerHTML = `<label>סיסמה זמנית – תעביר לו, ושיחליף אותה בהגדרות:</label><div class="temp-pass">${esc(r.tempPassword)}</div>`;
          break;
        }
        case 'aeLogout':
          if (!confirm('לנתק את המשתמש מכל המכשירים?')) return;
          await api(`/admin/users/${id}/logout`, { method: 'POST' }); toast('נותק'); load(); break;
        case 'aeAdmin':
          if (!confirm(current.user.isAdmin ? 'להסיר הרשאת מנהל?' : `לתת ל-${current.user.displayName} הרשאת מנהל? הוא יראה את השעות של כולם.`)) return;
          await api(`/admin/users/${id}`, { method: 'PATCH', body: { isAdmin: !current.user.isAdmin } });
          current.user.isAdmin = !current.user.isAdmin; renderUser(); load(); break;
        case 'aeDelete':
          if (!confirm(`למחוק את ${current.user.displayName} וכל השעות שלו לצמיתות?`)) return;
          if (!confirm('בטוח? אין דרך חזרה.')) return;
          await api(`/admin/users/${id}`, { method: 'DELETE' }); toast('המשתמש נמחק'); closeUser(); load(); break;
        case 'aeCsv': exportUserCsv(current); break;
      }
    } catch (err) { toast(err.message); }
  });

  function csvDownload(name, rows) {
    const csv = '﻿' + rows.map(r => r.map(c => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
    download(name, csv, 'text/csv;charset=utf-8');
  }
  function exportUserCsv({ user, data }) {
    const tName = id => (data.types.find(t => t.id === id) || { name: '' }).name;
    const rows = [['תאריך', 'סוג פעילות', 'שם הפעילות', 'משעה', 'עד שעה', 'שעות', 'הערה']];
    [...data.entries].sort((a, b) => a.date.localeCompare(b.date)).forEach(e => rows.push([fmtDateShort(e.date), tName(e.type), e.name || '', e.from || '', e.to || '', e.hours, e.note || '']));
    csvDownload(`שעות-${user.username}-${todayIso()}.csv`, rows);
  }
  $('admCsv').onclick = () => {
    const rows = [['שם', 'שם משתמש', 'שעות', 'יעד', 'אחוז', 'מצב קצב', 'רישומים', 'התחלה', 'סיום', 'נרשם', 'עדכון אחרון']];
    users.forEach(u => rows.push([u.displayName, u.username, u.total, u.target, Math.round(u.total / u.target * 100) + '%', pace(u).label, u.entries, u.start ? fmtDateShort(u.start) : '', u.end ? fmtDateShort(u.end) : '', when(u.createdAt), when(u.updatedAt)]));
    csvDownload(`משתמשים-שעות-מלגה-${todayIso()}.csv`, rows);
  };

  $('admList').addEventListener('click', e => { const r = e.target.closest('[data-uid]'); if (r) openUser(Number(r.dataset.uid)); });
  $('admSearch').addEventListener('input', render);
  $('admSort').addEventListener('click', e => {
    const b = e.target.closest('[data-sort]'); if (!b) return;
    sortBy = b.dataset.sort;
    document.querySelectorAll('#admSort .chip').forEach(c => { c.classList.toggle('on', c === b); c.style.background = c === b ? 'var(--brand)' : ''; });
    render();
  });
  document.querySelector('#admSort .chip.on').style.background = 'var(--brand)';
  $('admRefresh').onclick = load;
  $('admClose').onclick = closeUser;
  $('admBackdrop').onclick = closeUser;

  window.admin = { open: load };
})();
