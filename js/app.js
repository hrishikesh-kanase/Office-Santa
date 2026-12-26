/* Office Santa — application logic */
(() => {
  'use strict';

  /* ---------------------------------------------------------------- consts */
  const CATEGORIES = {
    team: { key: 'team', label: 'Your Team', icon: '👥', desc: 'Only members of your team' },
    floor: { key: 'floor', label: 'Your Office Floor', icon: '🏢', desc: 'Anyone across the office' },
    guardian: { key: 'guardian', label: 'Your Guardian', icon: '🛡️', desc: 'A mentor who looks out for you' },
    secret: { key: 'secret', label: 'Secret Santa', icon: '🤫', desc: 'Private encrypted note · recipient only' },
  };
  const CAT_KEYS = Object.keys(CATEGORIES);
  const QUICK_NOTES = [
    'Thank you for always having my back! 🎄',
    'You made this year so much brighter ✨',
    'Grateful for your patience and guidance 🙏',
    'Best teammate ever — Happy New Year! 🥂',
  ];
  const EMOJIS = ['🙏', '❤️', '🎄', '🤗', '⭐', '🥂'];
  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const SHOWN_KEY = 'officeSanta.v2.santaShown';
  const ADMIN_EMAILS = new Set(['hrishikesh.k@quickinsure.co.in']);
  const isAdmin = () => !!(state.me && ADMIN_EMAILS.has(norm(state.me.email)));

  const state = {
    me: null,
    employees: [],
    nominations: [],
    replies: [],
    settings: {},
    mode: 'single',
    category: 'team',
    selected: null,
    multi: new Map(),
    search: '',
    drawerTab: 'received',
    replyTarget: null,
    replyEmoji: EMOJIS[0],
    pendingImport: null,
    editingEmp: null,
  };
  let empIndex = new Map();
  const secretPlaintext = new Map();
  const SECRET_SALT = new TextEncoder().encode('Quickinsure-OfficeSanta-v2-SecretSalt');
  const bytesToB64 = (bytes) => {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  };
  const b64ToBytes = (b64) => {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  };
  async function deriveSecretKey(toEmail, nomId, usage) {
    const enc = new TextEncoder();
    const material = await crypto.subtle.importKey(
      'raw',
      enc.encode(`office-santa-secret::${norm(toEmail)}::${nomId}`),
      'PBKDF2',
      false,
      ['deriveKey']
    );
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt: SECRET_SALT, iterations: 100000, hash: 'SHA-256' },
      material,
      { name: 'AES-GCM', length: 256 },
      false,
      [usage]
    );
  }
  function xorBytes(bytes, keyStr) {
    const k = new TextEncoder().encode(keyStr);
    const out = new Uint8Array(bytes.length);
    for (let i = 0; i < bytes.length; i++) out[i] = bytes[i] ^ k[i % k.length];
    return out;
  }
  async function encryptSecret(text, toEmail, nomId) {
    const data = new TextEncoder().encode(String(text || ''));
    if (typeof crypto !== 'undefined' && crypto.subtle) {
      const key = await deriveSecretKey(toEmail, nomId, 'encrypt');
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, data));
      return { v: 1, alg: 'AES-GCM', iv: bytesToB64(iv), ct: bytesToB64(ct) };
    }
    const keyStr = `office-santa-secret::${norm(toEmail)}::${nomId}`;
    return { v: 1, alg: 'OBF', ct: bytesToB64(xorBytes(data, keyStr)) };
  }
  async function decryptSecret(payload, toEmail, nomId) {
    if (!payload || !payload.ct) return null;
    try {
      if (payload.alg === 'AES-GCM') {
        if (typeof crypto === 'undefined' || !crypto.subtle) return null;
        const key = await deriveSecretKey(toEmail, nomId, 'decrypt');
        const pt = await crypto.subtle.decrypt(
          { name: 'AES-GCM', iv: b64ToBytes(payload.iv) },
          key,
          b64ToBytes(payload.ct)
        );
        return new TextDecoder().decode(pt);
      }
      if (payload.alg === 'OBF') {
        const keyStr = `office-santa-secret::${norm(toEmail)}::${nomId}`;
        return new TextDecoder().decode(xorBytes(b64ToBytes(payload.ct), keyStr));
      }
    } catch (_) {
      return null;
    }
    return null;
  }
  async function decryptMySecrets() {
    secretPlaintext.clear();
    if (!state.me) return;
    const mine = state.nominations.filter((n) => n.isSecret && isMe(n.toEmail) && n.encryptedMessage);
    for (const n of mine) {
      const plain = await decryptSecret(n.encryptedMessage, n.toEmail, n.id);
      if (plain != null) secretPlaintext.set(n.id, plain);
    }
  }
  const nomMessage = (n) =>
    n.isSecret ? (isMe(n.toEmail) ? secretPlaintext.get(n.id) || '🔒 Unable to decrypt secret message.' : '') : n.message;

  /* --------------------------------------------------------------- helpers */
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const norm = (e) => String(e || '').trim().toLowerCase();
  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const byEmail = (e) => empIndex.get(norm(e));
  const isMe = (e) => state.me && norm(e) === norm(state.me.email);
  const firstName = (n) => String(n || '').split(/\s+/)[0];
  const ghost = (email) => ({ empId: '', name: email, email, team: '—', floor: '—', role: '', manager: '', doj: '' });
  const empOrGhost = (e) => byEmail(e) || ghost(e);

  function initials(name) {
    return String(name || '?').split(/[\s.]+/).filter(Boolean).slice(0, 2).map((p) => p[0].toUpperCase()).join('');
  }
  function colorFor(str) {
    let h = 0;
    for (const c of String(str)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    const hues = [350, 5, 20, 140, 160, 200, 260, 30, 330];
    return `hsl(${hues[h % hues.length]} 58% ${38 + (h % 10)}%)`;
  }
  function avatar(emp, cls = '') {
    return `<span class="avatar ${cls}" style="background:${colorFor(emp.email)}" aria-hidden="true">${esc(initials(emp.name))}</span>`;
  }
  function timeAgo(iso) {
    const s = (Date.now() - new Date(iso).getTime()) / 1000;
    if (s < 45) return 'just now';
    if (s < 3600) return `${Math.round(s / 60)}m ago`;
    if (s < 86400) return `${Math.round(s / 3600)}h ago`;
    if (s < 86400 * 7) return `${Math.round(s / 86400)}d ago`;
    return new Date(iso).toLocaleDateString();
  }
  const fullTime = (iso) => new Date(iso).toLocaleString();
  const catPill = (k) => `<span class="cat-pill ${k}">${CATEGORIES[k]?.icon || ''} ${esc(CATEGORIES[k]?.label || k)}</span>`;

  function toast(msg, type = 'success', ms = 3800) {
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.innerHTML = msg;
    $('#toasts').appendChild(el);
    setTimeout(() => {
      el.classList.add('out');
      setTimeout(() => el.remove(), 320);
    }, ms);
  }

  function download(filename, content, mime = 'text/csv;charset=utf-8') {
    const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = Object.assign(document.createElement('a'), { href: url, download: filename });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function toCSV(rows) {
    const cell = (v) => {
      const s = String(v ?? '');
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    return '\uFEFF' + rows.map((r) => r.map(cell).join(',')).join('\r\n');
  }

  const shownSet = new Set(JSON.parse(sessionStorage.getItem(SHOWN_KEY) || '[]'));
  const saveShown = () => sessionStorage.setItem(SHOWN_KEY, JSON.stringify([...shownSet]));

  /* ----------------------------------------------------------------- data */
  async function refresh() {
    const viewer = state.me ? state.me.email : await DataStore.getSession();
    const { employees, nominations, replies, settings } = await DataStore.loadAll(viewer || '');
    Object.assign(state, { employees, nominations, replies, settings });
    empIndex = new Map(employees.map((e) => [norm(e.email), e]));
    if (state.me) state.me = byEmail(state.me.email) || null;
    await decryptMySecrets();
  }

  const receivedNoms = () =>
    state.nominations.filter((n) => isMe(n.toEmail)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const sentNoms = () =>
    state.nominations.filter((n) => isMe(n.fromEmail)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const repliesToMe = () =>
    state.replies.filter((r) => isMe(r.toEmail)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const myReplyFor = (nomId) => state.replies.find((r) => r.nominationId === nomId && isMe(r.fromEmail));
  const replyFor = (nomId) => state.replies.find((r) => r.nominationId === nomId);
  const unreadCount = () => receivedNoms().filter((n) => !n.read).length + repliesToMe().filter((r) => !r.read).length;

  function leaderboard() {
    const counts = new Map();
    for (const n of state.nominations) counts.set(norm(n.toEmail), (counts.get(norm(n.toEmail)) || 0) + 1);
    return [...counts.entries()]
      .filter(([email]) => byEmail(email))
      .map(([email, count]) => ({ emp: byEmail(email), count }))
      .sort((a, b) => b.count - a.count || a.emp.name.localeCompare(b.emp.name));
  }

  /* ---------------------------------------------------------------- login */
  function showLogin() {
    $('#dashboard').hidden = true;
    $('#intro').hidden = true;
    $('#intro-sky').hidden = true;
    $('#login-screen').hidden = false;
    renderBranding();
  }

  async function login(email) {
    const err = $('#login-error');
    err.textContent = '';
    const e = norm(email);
    if (!e) return (err.textContent = 'Please enter your work email ID.');
    if (!EMAIL_RE.test(e)) return (err.textContent = 'That does not look like a valid email address.');
    const emp = byEmail(e);
    if (!emp) return (err.textContent = '🎅 Santa can’t find that email in the employee directory. Check with HR!');
    state.me = emp;
    await DataStore.setSession(emp.email);
    await refresh();
    HolidayAudio.unlock();
    playIntro();
  }

  async function logout() {
    await DataStore.clearSession();
    state.me = null;
    secretPlaintext.clear();
    closeDrawer();
    closeModals();
    resetComposer();
    $('#login-email').value = '';
    showLogin();
  }

  /* ---------------------------------------------------------------- intro */
  function playIntro() {
    $('#login-screen').hidden = true;
    $('#intro-welcome').textContent = `Welcome, ${firstName(state.me.name)} from ${state.me.team}! 🎁`;
    $('#intro-sky').hidden = false;
    const intro = $('#intro');
    intro.hidden = false;
    intro.classList.remove('play');
    void intro.offsetWidth;
    intro.classList.add('play');
    Effects.startShow({ rate: 600 });
    setTimeout(() => HolidayAudio.chime('hohoho'), 2900);
    $('#intro-skip').focus();
  }

  function finishIntro() {
    Effects.stopShow();
    $('#intro').hidden = true;
    $('#intro-sky').hidden = true;
    enterDashboard();
  }

  /* ------------------------------------------------------------ dashboard */
  function enterDashboard() {
    $('#login-screen').hidden = true;
    $('#dashboard').hidden = false;
    renderAll();
    setTimeout(maybeShowSanta, 500);
  }

  function renderAll() {
    if (!state.me) return;
    renderBranding();
    renderHeader();
    renderBanner();
    renderCategories();
    renderComposerMode();
    renderRecipients();
    renderAdminDashCard();
    renderStats();
    renderSent();
    renderLeaderboard();
  }

  function renderHeader() {
    const me = state.me;
    $('#me-chip').innerHTML = `${avatar(me, 'sm')}<div><div class="me-name">${esc(me.name)}</div><div class="me-meta">${esc(me.team)} · ${esc(me.floor)}${isAdmin() ? ' · Admin' : ''}</div></div>`;
    $('#admin-btn').hidden = !isAdmin();
    const n = unreadCount();
    const badge = $('#bell-badge');
    badge.hidden = n === 0;
    badge.textContent = n > 99 ? '99+' : n;
    $('#bell-btn').classList.toggle('has-unread', n > 0);
    $('#bell-btn').setAttribute('aria-label', `Notifications (${n} unread)`);
  }

  function renderBanner() {
    const rec = receivedNoms();
    const el = $('#santa-banner');
    if (!rec.length) {
      el.hidden = true;
      return;
    }
    const latest = rec[0];
    const sender = empOrGhost(latest.fromEmail);
    const unread = rec.filter((n) => !n.read).length;
    el.hidden = false;
    el.innerHTML = latest.isSecret
      ? `
      <span class="sb-icon">🤫</span>
      <div class="sb-text">
        <strong>🤫 Shh! You have a Secret Santa!</strong>
        <div class="small">🔒 Private message waiting for you · ${esc(CATEGORIES.secret.label)} · ${timeAgo(latest.createdAt)}
        — named Santa <b>${rec.length}</b> time${rec.length > 1 ? 's' : ''}${unread ? ` (<b>${unread}</b> new)` : ''}.</div>
      </div>
      <button class="btn btn-sm btn-primary" data-open-drawer type="button">📬 See who thanked you</button>`
      : `
      <span class="sb-icon">🎅</span>
      <div class="sb-text">
        <strong>Ding! Ding! You’re officially ${esc(sender.name)}’s favorite holiday miracle, just made you their Office Santa.</strong>
        <div class="small">${esc(sender.team)} · ${esc(CATEGORIES[latest.category]?.label)} · ${timeAgo(latest.createdAt)}
        — named Santa <b>${rec.length}</b> time${rec.length > 1 ? 's' : ''}${unread ? ` (<b>${unread}</b> new)` : ''}.</div>
      </div>
      <button class="btn btn-sm btn-primary" data-open-drawer type="button">📬 See who thanked you</button>`;
  }

  /* ------------------------------------------------------------- composer */
  function updateSecretNotice() {
    const notice = $('#secret-notice');
    if (!notice) return;
    const show = state.category === 'secret' || (state.mode === 'multi' && [...state.multi.values()].includes('secret'));
    notice.hidden = !show;
  }

  function renderCategories() {
    $('#category-grid').innerHTML = CAT_KEYS.map((k) => {
      const c = CATEGORIES[k];
      const desc = k === 'team' ? `Only ${esc(state.me.team)} teammates` : esc(c.desc);
      return `<button type="button" class="cat-tile" role="radio" aria-checked="${state.category === k}" data-cat="${k}">
        <span class="cat-icon">${c.icon}</span><span class="cat-label">${c.label}</span><span class="cat-desc">${desc}</span></button>`;
    }).join('');
    updateSecretNotice();
  }

  function renderComposerMode() {
    const multi = state.mode === 'multi';
    const t = $('#multi-toggle');
    t.setAttribute('aria-pressed', multi);
    t.textContent = multi ? '↩︎ Back to single thanks' : '✨ Say Thanks to More';
    $('#multi-bar').hidden = !multi;
    renderChips();
    updateSubmitLabel();
  }

  function allowedCategory(cat, emp) {
    if (cat === 'team' && emp.team !== state.me.team) return 'floor';
    return cat;
  }

  function eligible() {
    const allowSelf = state.settings.allowSelfNomination;
    let list = state.employees.filter((e) => allowSelf || !isMe(e.email));
    if (state.category === 'team') list = list.filter((e) => e.team === state.me.team);
    const q = state.search.trim().toLowerCase();
    if (q) list = list.filter((e) => [e.empId, e.name, e.email, e.team, e.manager, e.floor, e.role].join(' ').toLowerCase().includes(q));
    const myFloor = state.me.floor;
    return list.sort((a, b) => {
      if (state.category !== 'team') {
        const fa = a.floor === myFloor ? 0 : 1;
        const fb = b.floor === myFloor ? 0 : 1;
        if (fa !== fb) return fa - fb;
      }
      return a.name.localeCompare(b.name);
    });
  }

  function renderRecipients() {
    const list = eligible();
    const multi = state.mode === 'multi';
    const hint =
      state.category === 'team'
        ? `${list.length} teammate${list.length === 1 ? '' : 's'} in ${state.me.team}`
        : state.category === 'secret'
        ? `${list.length} employee${list.length === 1 ? '' : 's'} · pick someone to be their Secret Santa`
        : `${list.length} employee${list.length === 1 ? '' : 's'} · your floor (${state.me.floor}) first`;
    $('#recipient-hint').textContent = hint;
    const box = $('#recipient-list');
    box.setAttribute('aria-multiselectable', multi);
    if (!list.length) {
      box.innerHTML = `<div class="empty"><span class="big">❄️</span>${
        state.search ? 'No one matches your search.' : 'No teammates found yet. Try “Your Office Floor”.'
      }</div>`;
      return;
    }
    box.innerHTML = list
      .map((e) => {
        const sel = multi ? state.multi.has(norm(e.email)) : state.selected === norm(e.email);
        return `<button type="button" class="recipient ${multi ? 'multi' : 'single'} ${sel ? 'selected' : ''}" role="option" aria-selected="${sel}" data-email="${esc(norm(e.email))}">
          ${avatar(e)}
          <span class="r-info"><span class="r-name">${esc(e.name)}${isMe(e.email) ? ' (you)' : ''}</span>
          <span class="r-meta">${esc(e.team)}${e.manager ? ' · Mgr: ' + esc(e.manager) : ''}${e.empId ? ' · ' + esc(e.empId) : e.role ? ' · ' + esc(e.role) : ' · ' + esc(e.floor)}</span></span>
          <span class="r-check">${sel ? '✓' : ''}</span></button>`;
      })
      .join('');
  }

  function renderChips() {
    const chips = $('#multi-chips');
    $('#multi-count').textContent = `(${state.multi.size})`;
    if (!state.multi.size) {
      chips.innerHTML = '<span class="muted small">Tap people below to add them. Each person gets their own category tag.</span>';
      return;
    }
    chips.innerHTML = [...state.multi.entries()]
      .map(([email, cat]) => {
        const e = empOrGhost(email);
        const opts = CAT_KEYS.filter((k) => k !== 'team' || e.team === state.me.team)
          .map((k) => `<option value="${k}" ${k === cat ? 'selected' : ''}>${CATEGORIES[k].icon} ${CATEGORIES[k].label}</option>`)
          .join('');
        return `<span class="chip">${avatar(e, 'sm')}<span>${esc(e.name)}</span>
          <select data-chip-cat="${esc(email)}" aria-label="Category for ${esc(e.name)}">${opts}</select>
          <button type="button" data-chip-remove="${esc(email)}" aria-label="Remove ${esc(e.name)}">✕</button></span>`;
      })
      .join('');
  }

  function updateSubmitLabel() {
    const btn = $('#submit-btn');
    if (state.mode === 'multi') {
      const n = state.multi.size;
      const allSecret = n > 0 && [...state.multi.values()].every((c) => c === 'secret');
      btn.textContent = allSecret
        ? `🤫 Send Secret Santa Note to ${n} ${n > 1 ? 'people' : 'person'}`
        : n
        ? `🎁 Send Thanks to ${n} Santa${n > 1 ? 's' : ''}`
        : '🎁 Send Thanks';
    } else {
      const e = state.selected && byEmail(state.selected);
      if (state.category === 'secret') {
        btn.textContent = e ? `🤫 Send Secret Santa Note to ${firstName(e.name)}` : '🤫 Send Secret Santa Note';
      } else {
        btn.textContent = e ? `🎁 Send Thanks to ${firstName(e.name)}` : '🎁 Send Thanks';
      }
    }
    updateSecretNotice();
  }

  function resetComposer() {
    state.selected = null;
    state.multi.clear();
    state.search = '';
    $('#recipient-search').value = '';
    $('#thanks-message').value = '';
    $('#char-count').textContent = '0/500';
  }

  async function submitThanks() {
    const msg = $('#thanks-message').value.trim();
    const targets =
      state.mode === 'single'
        ? state.selected
          ? [{ email: state.selected, category: state.category }]
          : []
        : [...state.multi.entries()].map(([email, category]) => ({ email, category }));
    if (!targets.length) return toast('Pick at least one Office Santa first 🎅', 'error');
    if (msg.length < 3) {
      $('#thanks-message').focus();
      return toast('Write a short thank-you note ✍️', 'error');
    }
    const fresh = [];
    const dupes = [];
    for (const t of targets) {
      const exists = state.nominations.some(
        (n) => isMe(n.fromEmail) && norm(n.toEmail) === norm(t.email) && n.category === t.category
      );
      (exists ? dupes : fresh).push(t);
    }
    if (!fresh.length) {
      return toast(
        `You already thanked ${esc(dupes.map((d) => firstName(empOrGhost(d.email).name)).join(', '))} in that category. Try another category 🎄`,
        'error'
      );
    }
    const btn = $('#submit-btn');
    btn.disabled = true;
    try {
      const batchId = DataStore.uid();
      const records = [];
      for (const t of fresh) {
        const id = DataStore.uid();
        if (t.category === 'secret') {
          const encryptedMessage = await encryptSecret(msg, t.email, id);
          records.push({
            id,
            fromEmail: state.me.email,
            toEmail: t.email,
            category: 'secret',
            isSecret: true,
            message: '',
            encryptedMessage,
            batchId,
          });
        } else {
          records.push({
            id,
            fromEmail: state.me.email,
            toEmail: t.email,
            category: t.category,
            isSecret: false,
            message: msg,
            batchId,
          });
        }
      }
      await DataStore.addNominations(records);
      await refresh();
      const names = fresh.map((t) => firstName(empOrGhost(t.email).name));
      const allSecret = fresh.every((t) => t.category === 'secret');
      resetComposer();
      renderAll();
      Effects.celebrate();
      HolidayAudio.chime('success');
      toast(
        allSecret
          ? `🤫 Secret Santa message encrypted &amp; sent to <b>${esc(names.join(', '))}</b>! Only they can read it.${
              dupes.length ? ` <span class="small">(${dupes.length} skipped — already sent in that category)</span>` : ''
            }`
          : `🎁 Thanks sent to <b>${esc(names.join(', '))}</b>! They’ve been named Office Santa.${
              dupes.length ? ` <span class="small">(${dupes.length} skipped — already thanked in that category)</span>` : ''
            }`
      );
    } catch (err) {
      console.error(err);
      toast('Something went wrong saving your thanks. Please try again.', 'error');
    } finally {
      btn.disabled = false;
    }
  }

  /* --------------------------------------------------------- side panels */
  function renderAdminDashCard() {
    const card = $('#admin-summary-card');
    if (!card) return;
    if (!isAdmin()) {
      card.hidden = true;
      return;
    }
    card.hidden = false;
    const santas = new Set(state.nominations.map((n) => norm(n.toEmail))).size;
    const secretCount = state.nominations.filter((n) => n.isSecret || n.category === 'secret').length;
    const top = leaderboard().slice(0, 3);
    const medals = ['🥇', '🥈', '🥉'];
    card.innerHTML = `
      <h3><span>⚙️ Admin Summary</span><span class="muted small">${DataStore.mode === 'api' ? '🟢 Live DB' : '💾 Local'}</span></h3>
      <div class="admin-dash-grid">
        <div class="admin-dash-stat"><div class="num">${state.nominations.length}</div><div class="lbl">Total thanks</div></div>
        <div class="admin-dash-stat"><div class="num">${santas}</div><div class="lbl">Santas named</div></div>
        <div class="admin-dash-stat"><div class="num">${secretCount}</div><div class="lbl">Secret Santas</div></div>
        <div class="admin-dash-stat"><div class="num">${state.replies.length}</div><div class="lbl">Thank-you backs</div></div>
      </div>
      ${
        top.length
          ? `<ul class="admin-dash-top">${top
              .map((r, i) => `<li><span>${medals[i]} ${esc(r.emp.name)}</span><b>${r.count} 🎅</b></li>`)
              .join('')}</ul>`
          : '<p class="muted small" style="margin:0 0 12px">No nominations submitted yet.</p>'
      }
      <button class="btn btn-sm btn-primary" data-open-admin="summary" type="button">📊 Open Full Admin Summary</button>`;
  }

  function renderStats() {
    const rec = receivedNoms();
    const sent = sentNoms();
    const labels = { team: 'Team', floor: 'Floor', guardian: 'Guardian', secret: 'Secret' };
    const byCat = CAT_KEYS.map(
      (k) => `<button type="button" data-open-drawer><span>${CATEGORIES[k].icon} ${labels[k]}</span><span>${rec.filter((n) => n.category === k).length}</span></button>`
    ).join('');
    const preview = rec.slice(0, 3).map((n) => {
      const who = n.isSecret ? '🤫 Your Secret Santa' : empOrGhost(n.fromEmail).name;
      const msg = nomMessage(n);
      return `<button type="button" class="stats-preview-item" data-open-drawer>
        <div class="stats-preview-head"><span>${esc(who)}</span><span>${timeAgo(n.createdAt)}</span></div>
        <div class="stats-preview-msg">${esc(CATEGORIES[n.category]?.icon || '')} ${esc(CATEGORIES[n.category]?.label || '')} · ${esc(msg)}</div>
      </button>`;
    }).join('');
    $('#stats-card').innerHTML = `
      <h3>🎅 Your Santa Stats</h3>
      <div class="stat-row">
        <div class="stat"><div class="num">${rec.length}</div><div class="lbl">Times named Santa</div></div>
        <div class="stat"><div class="num">${sent.length}</div><div class="lbl">Thanks sent</div></div>
      </div>
      <div class="cat-breakdown" title="Received by category — click to view details">${byCat}</div>
      ${
        rec.length
          ? `<div class="stats-preview"><div class="stats-preview-title">Latest received</div>${preview}</div>`
          : '<p class="stats-preview-empty">No shoutouts received yet — tap the button below to check your inbox anytime.</p>'
      }
      <button class="btn btn-sm btn-gold" data-open-drawer type="button">📬 View All Details / Santa Inbox${rec.length ? ` (${rec.length})` : ''}</button>`;
  }

  function renderSent() {
    const sent = sentNoms();
    const box = $('#sent-list');
    if (!sent.length) {
      box.innerHTML = '<div class="empty"><span class="big">🎁</span>No thanks sent yet — make someone’s day!</div>';
      return;
    }
    box.innerHTML = sent
      .map((n) => {
        const to = empOrGhost(n.toEmail);
        const rep = replyFor(n.id);
        return `<div class="sent-item">${avatar(to, 'sm')}
          <div class="s-body">
            <div class="s-top"><b>${esc(to.name)}</b><span class="muted small" title="${esc(fullTime(n.createdAt))}">${timeAgo(n.createdAt)}</span></div>
            ${catPill(n.category)}
            <div class="s-msg">${n.isSecret ? `🔒 Private encrypted message (visible only to ${esc(firstName(to.name))})` : esc(n.message)}</div>
            ${rep ? `<div class="reply-pill">${esc(rep.emoji)} ${n.isSecret ? `${esc(firstName(to.name))} thanked their Secret Santa back!` : `${esc(firstName(to.name))} thanked you back!`}</div>` : ''}
          </div></div>`;
      })
      .join('');
  }

  function renderLeaderboard() {
    const card = $('#leaderboard-card');
    if (!state.settings.showLeaderboard) {
      card.innerHTML = `<h3 class="card-title">🏆 Top Office Santas</h3>
        <div class="lb-hidden"><span class="big">🤫</span>The leaderboard is hidden by HR until the big reveal!</div>`;
      return;
    }
    const top = leaderboard().slice(0, 5);
    const medals = ['🥇', '🥈', '🥉'];
    card.innerHTML = `<h3 class="card-title">🏆 Top Office Santas</h3>${
      top.length
        ? `<ol class="lb-list">${top
            .map(
              (r, i) => `<li class="${isMe(r.emp.email) ? 'me' : ''}"><span class="lb-rank">${medals[i] || i + 1}</span>${avatar(r.emp, 'sm')}
              <span class="lb-name">${esc(r.emp.name)}<small>${esc(r.emp.team)}</small></span><span class="lb-count">${r.count} 🎅</span></li>`
            )
            .join('')}</ol>`
        : '<div class="lb-hidden">No Santas yet. Be the first to say thanks!</div>'
    }`;
  }

  /* ---------------------------------------------------------- santa modal */
  function maybeShowSanta() {
    if (!state.me || !$('#santa-modal').hidden || !$('#reply-modal').hidden) return;
    const fresh = receivedNoms().filter((n) => !n.read && !shownSet.has(n.id));
    if (!fresh.length) return;
    fresh.forEach((n) => shownSet.add(n.id));
    saveShown();
    showSantaModal(fresh);
  }

  function showSantaModal(freshList) {
    const latest = freshList[0];
    const sender = empOrGhost(latest.fromEmail);
    const total = receivedNoms().length;
    if (latest.isSecret) {
      $('#santa-modal-title').innerHTML = `🤫 Shh!<br/>You have a <span class="who">Secret Santa</span>!`;
      $('#santa-modal-body').innerHTML = `
        <p class="santa-sub">🔒 Private message · only you can read this · ${catPill('secret')} · ${timeAgo(latest.createdAt)}</p>
        <blockquote class="santa-quote">“${esc(nomMessage(latest))}”</blockquote>
        ${
          total > 1
            ? `<p class="santa-count">🎉 You’ve been named Office Santa <b>${total}</b> times${
                freshList.length > 1 ? ` — <b>${freshList.length}</b> new since your last visit!` : '!'
              }</p>`
            : ''
        }`;
    } else {
      $('#santa-modal-title').innerHTML = `Ding! Ding!<br/>You’re officially <span class="who">${esc(sender.name)}</span>’s favorite holiday miracle, just made you their Office Santa.`;
      $('#santa-modal-body').innerHTML = `
        <p class="santa-sub">${esc(sender.team)} · ${catPill(latest.category)} · ${timeAgo(latest.createdAt)}</p>
        <blockquote class="santa-quote">“${esc(latest.message)}”</blockquote>
        ${
          total > 1
            ? `<p class="santa-count">🎉 You’ve been named Office Santa <b>${total}</b> times${
                freshList.length > 1 ? ` — <b>${freshList.length}</b> new since your last visit!` : '!'
              }</p>`
            : ''
        }`;
    }
    const replyBtn = $('#santa-reply-btn');
    const already = myReplyFor(latest.id);
    replyBtn.disabled = !!already;
    replyBtn.textContent = already
      ? '✓ Thanked back'
      : latest.isSecret
      ? '🙏 Say Thank You Back to Your Secret Santa'
      : `🙏 Say Thank You Back to ${firstName(sender.name)}`;
    replyBtn.dataset.nom = latest.id;
    openModal('#santa-modal');
    Effects.startShow({ duration: 4500, rate: 450 });
    Effects.confetti(140);
    HolidayAudio.chime('hohoho');
  }

  /* ---------------------------------------------------------- reply modal */
  function openReply(nomId) {
    const nom = state.nominations.find((n) => n.id === nomId);
    if (!nom) return;
    if (myReplyFor(nomId)) return toast('You already thanked them back 💌', 'info');
    const sender = empOrGhost(nom.fromEmail);
    state.replyTarget = nom;
    state.replyEmoji = EMOJIS[0];
    $('#reply-title').textContent = nom.isSecret
      ? 'Say Thank You Back to Your Secret Santa 🤫'
      : `Say Thank You Back to ${firstName(sender.name)}`;
    $('#reply-context').innerHTML = nom.isSecret
      ? `For your private ${catPill('secret')} message`
      : `For naming you Santa in ${catPill(nom.category)}`;
    $('#reply-emojis').innerHTML = EMOJIS.map(
      (e) => `<button type="button" role="radio" aria-checked="${e === state.replyEmoji}" data-emoji="${e}" aria-label="React ${e}">${e}</button>`
    ).join('');
    $('#reply-message').value = nom.isSecret
      ? `Thank you so much, my Secret Santa! You made my holiday brighter. Merry Christmas & Happy New Year! 🎄`
      : `Thank you so much, ${firstName(sender.name)}! You made my holiday brighter. Merry Christmas & Happy New Year! 🎄`;
    closeModals();
    openModal('#reply-modal');
    $('#reply-message').focus();
  }

  async function sendReply() {
    const nom = state.replyTarget;
    if (!nom) return;
    const message = $('#reply-message').value.trim();
    if (!message) return toast('Add a short message 💌', 'error');
    await DataStore.addReply({
      nominationId: nom.id,
      fromEmail: state.me.email,
      toEmail: nom.fromEmail,
      emoji: state.replyEmoji,
      message,
    });
    if (!nom.read) await DataStore.markNominationsRead([nom.id]);
    await refresh();
    closeModals();
    renderAll();
    if ($('#notif-drawer').classList.contains('open')) renderDrawer();
    Effects.confetti(90);
    HolidayAudio.chime('notify');
    toast(
      nom.isSecret
        ? `💌 ${esc(state.replyEmoji)} Thank-you sent to <b>your Secret Santa</b>!`
        : `💌 ${esc(state.replyEmoji)} Thank-you sent to <b>${esc(empOrGhost(nom.fromEmail).name)}</b>!`
    );
  }

  /* --------------------------------------------------------------- drawer */
  async function openDrawer() {
    closeModals();
    renderDrawer();
    $('#drawer-backdrop').hidden = false;
    const d = $('#notif-drawer');
    d.classList.add('open');
    d.setAttribute('aria-hidden', 'false');
    Effects.startShow({ duration: 5000, rate: 500 });
    HolidayAudio.chime('notify');
    // mark everything visible as read
    const unreadNoms = receivedNoms().filter((n) => !n.read).map((n) => n.id);
    const unreadReps = repliesToMe().filter((r) => !r.read).map((r) => r.id);
    unreadNoms.forEach((id) => shownSet.add(id));
    saveShown();
    if (unreadNoms.length) await DataStore.markNominationsRead(unreadNoms);
    if (unreadReps.length) await DataStore.markRepliesRead(unreadReps);
    if (unreadNoms.length || unreadReps.length) {
      await refresh();
      renderHeader();
      renderBanner();
    }
  }

  function closeDrawer() {
    const d = $('#notif-drawer');
    d.classList.remove('open');
    d.setAttribute('aria-hidden', 'true');
    $('#drawer-backdrop').hidden = true;
    Effects.stopShow();
    renderDrawerMarksRead();
  }
  function renderDrawerMarksRead() {
    $$('.notif.unread', $('#drawer-body')).forEach((n) => n.classList.remove('unread'));
  }

  function renderDrawer() {
    const rec = receivedNoms();
    const reps = repliesToMe();
    $('#dtab-received-count').textContent = `(${rec.length})`;
    $('#dtab-replies-count').textContent = `(${reps.length})`;
    $$('[data-dtab]').forEach((t) => t.classList.toggle('active', t.dataset.dtab === state.drawerTab));
    const body = $('#drawer-body');

    if (state.drawerTab === 'received') {
      if (!rec.length) {
        body.innerHTML = '<div class="empty"><span class="big">🎄</span>Reindeer are still warming up—your Santa shoutouts are on the way! Till the time go nominate someone to summon some holiday karma.</div>';
        return;
      }
      body.innerHTML = rec
        .map((n, i) => {
          const s = empOrGhost(n.fromEmail);
          const mine = myReplyFor(n.id);
          return `<article class="notif ${n.read ? '' : 'unread'}" style="animation-delay:${Math.min(i, 10) * 40}ms">
            <div class="notif-head">${
              n.isSecret ? '<span class="avatar secret-avatar" aria-hidden="true">🤫</span>' : avatar(s)
            }
              <div class="n-text">${
                n.isSecret
                  ? `<b>Your Secret Santa</b> <span class="muted">(Identity hidden 🔒)</span> sent you a private message!`
                  : `<b>${esc(s.name)}</b> <span class="muted">(${esc(s.team)})</span> made you Santa!`
              }${n.read ? '' : '<span class="new-dot">NEW</span>'}
              <div class="n-time" title="${esc(fullTime(n.createdAt))}">${esc(fullTime(n.createdAt))} · ${timeAgo(n.createdAt)}</div></div>
            </div>
            <p class="notif-msg">${esc(nomMessage(n))}</p>
            <div class="notif-foot">${catPill(n.category)}
              ${
                mine
                  ? `<span class="thanked">✓ You thanked back ${esc(mine.emoji)}</span>`
                  : `<button class="btn btn-sm btn-primary" data-reply="${esc(n.id)}" type="button">🙏 Say Thank You Back</button>`
              }
            </div></article>`;
        })
        .join('');
    } else {
      if (!reps.length) {
        body.innerHTML = '<div class="empty"><span class="big">💌</span>When people you thanked reply, their messages appear here.</div>';
        return;
      }
      body.innerHTML = reps
        .map((r, i) => {
          const s = empOrGhost(r.fromEmail);
          const nom = state.nominations.find((n) => n.id === r.nominationId);
          return `<article class="notif ${r.read ? '' : 'unread'}" style="animation-delay:${Math.min(i, 10) * 40}ms">
            <div class="notif-head">${avatar(s)}
              <div class="n-text"><b>${esc(s.name)}</b> thanked you back ${esc(r.emoji)}${r.read ? '' : '<span class="new-dot">NEW</span>'}
              <div class="n-time">${esc(fullTime(r.createdAt))} · ${timeAgo(r.createdAt)}</div></div>
            </div>
            <p class="notif-msg">${esc(r.message)}</p>
            ${nom ? `<div class="notif-foot"><span class="muted small">For your thanks in</span>${catPill(nom.category)}</div>` : ''}
          </article>`;
        })
        .join('');
    }
  }

  /* --------------------------------------------------------------- modals */
  function openModal(sel) {
    const m = $(sel);
    m.hidden = false;
    const focusable = m.querySelector('button:not([disabled]):not(.close-btn), input, textarea, select');
    if (focusable) setTimeout(() => focusable.focus(), 50);
  }
  function closeModals() {
    state.editingEmp = null;
    $$('.modal').forEach((m) => (m.hidden = true));
  }

  /* ---------------------------------------------------------------- admin */
  function openAdmin(tab = 'upload') {
    if (!isAdmin()) return toast('Admin access is restricted to authorized admins only.', 'error');
    switchAdminTab(tab);
    openModal('#admin-modal');
  }
  function renderBranding() {
    const logo = state.settings.companyLogo || '';
    const has = !!logo;
    for (const sel of ['#topbar-logo', '#login-logo']) {
      const img = $(sel);
      if (!img) continue;
      if (has) img.src = logo;
      else img.removeAttribute('src');
      img.hidden = !has;
    }
    const sep = $('#topbar-logo-sep');
    if (sep) sep.hidden = !has;
    const prevImg = $('#logo-preview-img');
    if (prevImg) {
      if (has) prevImg.src = logo;
      else prevImg.removeAttribute('src');
      prevImg.hidden = !has;
    }
    const prevEmpty = $('#logo-preview-empty');
    if (prevEmpty) prevEmpty.hidden = has;
    const remBtn = $('#logo-remove');
    if (remBtn) remBtn.hidden = !has;
  }

  function processLogoFile(file) {
    if (!file || !file.type.startsWith('image/')) {
      return Promise.reject(new Error('Please select a valid image file (PNG, JPG, SVG, or WebP).'));
    }
    if (file.type === 'image/svg+xml') {
      if (file.size > 200 * 1024) return Promise.reject(new Error('SVG file is too large (max 200 KB).'));
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Could not read the SVG file.'));
        reader.readAsDataURL(file);
      });
    }
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        try {
          const maxW = 480;
          const maxH = 160;
          let w = img.naturalWidth || img.width;
          let h = img.naturalHeight || img.height;
          if (!w || !h) throw new Error('Invalid image dimensions.');
          const scale = Math.min(1, maxW / w, maxH / h);
          w = Math.max(1, Math.round(w * scale));
          h = Math.max(1, Math.round(h * scale));
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, w, h);
          resolve(canvas.toDataURL('image/png'));
        } catch (err) {
          reject(err);
        } finally {
          URL.revokeObjectURL(url);
        }
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('Could not load that image file.'));
      };
      img.src = url;
    });
  }

  function switchAdminTab(tab) {
    state.editingEmp = null;
    $$('[data-atab]').forEach((t) => t.classList.toggle('active', t.dataset.atab === tab));
    $$('[data-apanel]').forEach((p) => (p.hidden = p.dataset.apanel !== tab));
    if (tab === 'directory') renderDirectory();
    if (tab === 'summary') renderSummary();
    if (tab === 'branding') renderBranding();
  }

  function parseCSV(text) {
    text = text.replace(/^\uFEFF/, '');
    const firstLine = text.split(/\r?\n/)[0] || '';
    const delim = (firstLine.match(/;/g) || []).length > (firstLine.match(/,/g) || []).length ? ';' : ',';
    const rows = [];
    let row = [];
    let field = '';
    let q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c === '"') {
          if (text[i + 1] === '"') {
            field += '"';
            i++;
          } else q = false;
        } else field += c;
      } else if (c === '"') q = true;
      else if (c === delim) {
        row.push(field);
        field = '';
      } else if (c === '\n') {
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
      } else if (c !== '\r') field += c;
    }
    if (field || row.length) {
      row.push(field);
      rows.push(row);
    }
    return rows;
  }

  function mapRows(rows) {
    rows = rows.filter((r) => r && r.some((c) => String(c ?? '').trim()));
    if (rows.length < 2) throw new Error('No data rows found in the file.');
    const header = rows[0].map((h) => String(h ?? '').trim().toLowerCase());
    const find = (test) => header.findIndex(test);
    const iEmail = find((h) => /e-?mail/.test(h));
    const iName = find((h) => /name/.test(h) && !/team|floor|dept|department|manager/.test(h));
    const iEmpId = find((h) => /emp.*id|^id$|employee.*id/.test(h));
    const iTeam = find((h) => /team|department|dept/.test(h));
    const iManager = find((h) => /manager|reporting/.test(h));
    const iDoj = find((h) => /\bdoj\b|join/.test(h));
    const iFloor = find((h) => /floor|location/.test(h));
    const iRole = find((h) => /role|guardian|tag|title|designation/.test(h));
    if (iEmail < 0 || iName < 0) throw new Error('Missing required columns “Emp Name” and “Email ID”.');
    const cell = (r, i) => (i < 0 ? '' : String(r[i] ?? '').replace(/\s+/g, ' ').trim());
    const seen = new Map();
    const errors = [];
    let duplicates = 0;
    rows.slice(1).forEach((r, idx) => {
      const email = norm(cell(r, iEmail));
      const name = cell(r, iName);
      if (!name) return errors.push(`Row ${idx + 2}: missing employee name`);
      if (!EMAIL_RE.test(email)) return errors.push(`Row ${idx + 2}: invalid email “${cell(r, iEmail)}”`);
      if (seen.has(email)) duplicates++;
      seen.set(email, {
        empId: cell(r, iEmpId),
        name,
        email,
        team: cell(r, iTeam) || 'General',
        manager: cell(r, iManager),
        doj: cell(r, iDoj),
        floor: cell(r, iFloor) || 'Main Floor',
        role: cell(r, iRole),
      });
    });
    return { employees: [...seen.values()], errors, duplicates };
  }

  async function parseFile(file) {
    const ext = file.name.split('.').pop().toLowerCase();
    let rows;
    if (ext === 'csv' || ext === 'txt') rows = parseCSV(await file.text());
    else if (ext === 'xlsx' || ext === 'xls') {
      if (!window.XLSX) throw new Error('The Excel parser could not load (are you offline?). Please save the sheet as CSV and upload again.');
      const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
      rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: '', raw: false });
    } else throw new Error('Unsupported file type. Please upload .xlsx, .xls or .csv.');
    return mapRows(rows);
  }

  async function handleFile(file) {
    const box = $('#import-preview');
    if (!file) return;
    try {
      const res = await parseFile(file);
      if (!res.employees.length) throw new Error('No valid employee rows found.');
      state.pendingImport = res;
      const teams = new Set(res.employees.map((e) => e.team));
      box.innerHTML = `<div class="import-result">
        <b>📄 ${esc(file.name)}</b> — ${res.employees.length} valid employees across ${teams.size} team${teams.size > 1 ? 's' : ''}.
        ${res.duplicates ? `<div class="small">♻️ ${res.duplicates} duplicate email${res.duplicates > 1 ? 's' : ''} merged.</div>` : ''}
        ${res.errors.length ? `<div class="small">⚠️ ${res.errors.length} row(s) skipped:</div><ul>${res.errors.slice(0, 30).map((e) => `<li>${esc(e)}</li>`).join('')}</ul>` : ''}
        <div class="table-wrap"><table><thead><tr><th>Emp ID</th><th>Name</th><th>Email</th><th>Team</th><th>Manager</th><th>DOJ</th></tr></thead><tbody>
        ${res.employees.slice(0, 8).map((e) => `<tr><td>${esc(e.empId)}</td><td>${esc(e.name)}</td><td>${esc(e.email)}</td><td>${esc(e.team)}</td><td>${esc(e.manager)}</td><td>${esc(e.doj)}</td></tr>`).join('')}
        ${res.employees.length > 8 ? `<tr><td colspan="6" class="muted">…and ${res.employees.length - 8} more</td></tr>` : ''}
        </tbody></table></div>
        <button id="confirm-import" class="btn btn-primary" type="button">✅ Import ${res.employees.length} employees</button>
      </div>`;
    } catch (err) {
      state.pendingImport = null;
      box.innerHTML = `<div class="import-result"><b>❌ Couldn’t read that file.</b><div class="small">${esc(err.message)}</div></div>`;
    }
  }

  async function confirmImport() {
    const res = state.pendingImport;
    if (!res) return;
    const replace = $('input[name="import-mode"]:checked').value === 'replace';
    if (replace && !confirm('Replace the entire employee directory? Existing nominations are kept.')) return;
    const r = await DataStore.upsertEmployees(res.employees, { replace });
    state.pendingImport = null;
    $('#file-input').value = '';
    await refresh();
    $('#import-preview').innerHTML = `<div class="import-result">🎉 Import complete: <b>${r.added}</b> added, <b>${r.updated}</b> updated. Directory now has <b>${r.total}</b> employees.</div>`;
    toast(`📇 Directory updated — ${r.total} employees`);
    afterDirectoryChange();
  }

  function afterDirectoryChange() {
    if (state.me) renderAll();
    else if (sessionStorage.getItem(DataStore.PREFIX + 'session')) {
      toast('Your email is no longer in the directory — logging you out.', 'error');
      logout();
    }
  }

  function templateRows() {
    return [
      ['Emp ID', 'Emp Name', 'DOJ', 'Email ID', 'Manager Name', 'Teams'],
      ['Quick-901', 'Jane Doe', '15-Jan-24', 'jane.doe@quickinsure.co.in', 'Hrishikesh Ambre', 'IT Team'],
      ['Quick-902', 'John Smith', '1-Mar-25', 'john.smith@quickinsure.co.in', 'Ankush Patil', 'Ankush Patil Team'],
      ['Quick-903', 'Asha Verma', '10-Jul-24', 'asha.verma@quickinsure.co.in', 'Manisha Patil', 'Operations'],
    ];
  }

  function renderDirectory() {
    const teamOpts = $('#team-options');
    if (teamOpts) {
      const teams = [...new Set(state.employees.map((e) => e.team).filter(Boolean))].sort((a, b) => a.localeCompare(b));
      teamOpts.innerHTML = teams.map((t) => `<option value="${esc(t)}"></option>`).join('');
    }
    const mgrOpts = $('#manager-options');
    if (mgrOpts) {
      const managers = [
        ...new Set([
          ...state.employees.map((e) => e.manager).filter(Boolean),
          ...state.employees.map((e) => e.name).filter(Boolean),
        ]),
      ].sort((a, b) => a.localeCompare(b));
      mgrOpts.innerHTML = managers.map((m) => `<option value="${esc(m)}"></option>`).join('');
    }

    const q = ($('#dir-search').value || '').toLowerCase();
    const list = state.employees
      .filter((e) => !q || [e.empId, e.name, e.email, e.team, e.manager, e.doj, e.floor, e.role].join(' ').toLowerCase().includes(q))
      .sort((a, b) => a.team.localeCompare(b.team) || a.name.localeCompare(b.name));
    $('#dir-table').innerHTML = `<table><thead><tr><th>Emp ID</th><th>Name</th><th>Email ID</th><th>Team</th><th>Manager</th><th>DOJ</th><th></th></tr></thead><tbody>
      ${list
        .map((e) => {
          const emailKey = norm(e.email);
          const isEditing = state.editingEmp === emailKey;
          if (isEditing) {
            return `<tr class="editing" data-row-email="${esc(emailKey)}">
              <td>${esc(e.empId)}</td>
              <td>${esc(e.name)}</td>
              <td>${esc(e.email)}</td>
              <td><input class="dir-edit-input" data-edit-field="team" list="team-options" value="${esc(e.team)}" aria-label="Team for ${esc(e.name)}" /></td>
              <td><input class="dir-edit-input" data-edit-field="manager" list="manager-options" value="${esc(e.manager)}" placeholder="Manager name" aria-label="Manager for ${esc(e.name)}" /></td>
              <td>${esc(e.doj)}</td>
              <td><span class="dir-actions">
                <button type="button" class="save-btn" data-save="${esc(emailKey)}">Save</button>
                <button type="button" class="cancel-btn" data-cancel-edit aria-label="Cancel edit">✕</button>
              </span></td>
            </tr>`;
          }
          return `<tr><td>${esc(e.empId)}</td><td>${esc(e.name)}</td><td>${esc(e.email)}</td><td>${esc(e.team)}</td><td>${esc(e.manager)}</td><td>${esc(e.doj)}</td>
          <td><span class="dir-actions">
            <button type="button" class="edit-btn" data-edit="${esc(emailKey)}" title="Edit team &amp; manager for ${esc(e.name)}" aria-label="Edit ${esc(e.name)}">✏️</button>
            <button type="button" class="del-btn" data-del="${esc(emailKey)}" title="Remove ${esc(e.name)}" aria-label="Remove ${esc(e.name)}">🗑️</button>
          </span></td></tr>`;
        })
        .join('') || '<tr><td colspan="7" class="muted">No employees match.</td></tr>'}
      </tbody></table><div class="muted small" style="padding:8px 12px">${list.length} of ${state.employees.length} employees</div>`;
  }

  async function saveDirectoryEdit(email, tr) {
    if (!tr) return;
    const teamInput = tr.querySelector('[data-edit-field="team"]');
    const mgrInput = tr.querySelector('[data-edit-field="manager"]');
    const team = String(teamInput?.value || '').replace(/\s+/g, ' ').trim();
    const manager = String(mgrInput?.value || '').replace(/\s+/g, ' ').trim();
    if (!team) {
      toast('Team name cannot be empty.', 'error');
      teamInput?.focus();
      return;
    }
    const existing = byEmail(email);
    if (!existing) return toast('Employee not found in directory.', 'error');
    await DataStore.upsertEmployees([{ ...existing, team, manager }]);
    state.editingEmp = null;
    await refresh();
    renderDirectory();
    afterDirectoryChange();
    toast(`✅ Updated <b>${esc(existing.name)}</b> — Team: ${esc(team)}${manager ? `, Manager: ${esc(manager)}` : ''}`);
  }

  function summaryRows() {
    return state.employees
      .map((e) => {
        const sent = state.nominations.filter((n) => norm(n.fromEmail) === norm(e.email));
        const rec = state.nominations.filter((n) => norm(n.toEmail) === norm(e.email));
        const by = (k) => rec.filter((n) => n.category === k).length;
        const repliesSent = state.replies.filter((r) => norm(r.fromEmail) === norm(e.email)).length;
        return { e, sent: sent.length, received: rec.length, team: by('team'), floor: by('floor'), guardian: by('guardian'), secret: by('secret'), repliesSent };
      })
      .sort((a, b) => b.received - a.received || b.sent - a.sent || a.e.name.localeCompare(b.e.name));
  }

  function renderSummary() {
    const rows = summaryRows();
    const santas = new Set(state.nominations.map((n) => norm(n.toEmail))).size;
    const givers = new Set(state.nominations.filter((n) => n.fromEmail && n.fromEmail !== '[secret]').map((n) => norm(n.fromEmail))).size;
    $('#summary-stats').innerHTML = [
      [state.employees.length, 'Employees'],
      [state.nominations.length, 'Total thanks'],
      [`${santas} / ${givers}`, 'Santas named / public givers'],
      [state.replies.length, 'Thank-you backs'],
    ]
      .map(([n, l]) => `<div class="stat"><div class="num">${n}</div><div class="lbl">${l}</div></div>`)
      .join('');
    $('#set-leaderboard').checked = !!state.settings.showLeaderboard;
    $('#set-self').checked = !!state.settings.allowSelfNomination;

    const top = leaderboard().slice(0, 10);
    $('#summary-top').innerHTML = top.length
      ? `<table><thead><tr><th>#</th><th>Office Santa</th><th>Team</th><th class="num">Thanks received</th></tr></thead><tbody>${top
          .map((r, i) => `<tr><td>${['🥇', '🥈', '🥉'][i] || i + 1}</td><td>${esc(r.emp.name)}</td><td>${esc(r.emp.team)}</td><td class="num"><b>${r.count}</b></td></tr>`)
          .join('')}</tbody></table>`
      : '<div class="empty">No nominations yet.</div>';

    $('#summary-table').innerHTML = `<table><thead><tr><th>Name</th><th>Team</th><th>Floor</th><th class="num">Sent</th><th class="num">Received</th>
      <th class="num">👥 Team</th><th class="num">🏢 Floor</th><th class="num">🛡️ Guardian</th><th class="num">🤫 Secret Santa</th><th class="num">Replies sent</th></tr></thead><tbody>
      ${rows
        .map(
          (r) => `<tr><td>${esc(r.e.name)}</td><td>${esc(r.e.team)}</td><td>${esc(r.e.floor)}</td><td class="num">${r.sent}</td><td class="num"><b>${r.received}</b></td>
          <td class="num">${r.team}</td><td class="num">${r.floor}</td><td class="num">${r.guardian}</td>
          <td class="num">${r.secret ? `<span class="secret-badge">🤫 Yes (${r.secret})</span>` : '<span class="muted">—</span>'}</td><td class="num">${r.repliesSent}</td></tr>`
        )
        .join('')}</tbody></table>`;

    const recent = [...state.nominations].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 50);
    $('#summary-activity').innerHTML = recent.length
      ? `<table><thead><tr><th>Date</th><th>From</th><th>To</th><th>Category</th><th>Message</th></tr></thead><tbody>
        ${recent
          .map((n) => {
            const isSec = n.isSecret || n.category === 'secret';
            const fromLabel = isSec ? '<span class="secret-badge">🤫 Secret Santa</span>' : esc(empOrGhost(n.fromEmail).name);
            const toLabel = esc(empOrGhost(n.toEmail).name);
            const msgCell = isSec ? '<span class="muted">🔒 Private — Recipient Only</span>' : esc(n.message);
            return `<tr><td>${esc(timeAgo(n.createdAt))}</td><td>${fromLabel}</td><td>${toLabel}</td><td>${catPill(n.category)}</td><td style="white-space:normal;min-width:220px">${msgCell}</td></tr>`;
          })
          .join('')}</tbody></table>`
      : '<div class="empty">No nominations yet.</div>';
  }

  function exportNominations() {
    const header = ['Date', 'From Name', 'From Email', 'From Team', 'To Name', 'To Email', 'To Team', 'Category', 'Message', 'Read', 'Thanked Back', 'Reply Message'];
    const rows = [...state.nominations]
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((n) => {
        const f = empOrGhost(n.fromEmail);
        const t = empOrGhost(n.toEmail);
        const r = replyFor(n.id);
        return [
          fullTime(n.createdAt),
          n.isSecret ? 'Secret Santa' : f.name,
          n.isSecret ? '[Hidden]' : n.fromEmail,
          n.isSecret ? '[Hidden]' : f.team,
          t.name,
          n.toEmail,
          t.team,
          CATEGORIES[n.category]?.label || n.category,
          n.isSecret ? '[Private — Recipient Only]' : n.message,
          n.read ? 'Yes' : 'No',
          r ? `Yes ${r.emoji}` : 'No',
          r ? (n.isSecret ? '[Private — Secret Santa Reply]' : r.message) : '',
        ];
      });
    download(`office-santa-thanks-${new Date().toISOString().slice(0, 10)}.csv`, toCSV([header, ...rows]));
  }

  function exportSummary() {
    const header = ['Emp ID', 'Name', 'Email ID', 'Team', 'Manager', 'Floor', 'Role', 'Thanks Sent', 'Thanks Received', 'Your Team', 'Your Office Floor', 'Your Guardian', 'Has Secret Santa', 'Secret Santa Count', 'Replies Sent'];
    const rows = summaryRows().map((r) => [r.e.empId, r.e.name, r.e.email, r.e.team, r.e.manager, r.e.floor, r.e.role, r.sent, r.received, r.team, r.floor, r.guardian, r.secret > 0 ? 'Yes' : 'No', r.secret, r.repliesSent]);
    download(`office-santa-summary-${new Date().toISOString().slice(0, 10)}.csv`, toCSV([header, ...rows]));
  }

  /* --------------------------------------------------------------- events */
  function bindEvents() {
    $('#login-form').addEventListener('submit', (e) => {
      e.preventDefault();
      login($('#login-email').value);
    });

    $('#intro-skip').addEventListener('click', finishIntro);
    $('#intro-enter').addEventListener('click', finishIntro);

    $('#logout-btn').addEventListener('click', logout);
    $('#admin-btn').addEventListener('click', () => openAdmin('summary'));
    $('#bell-btn').addEventListener('click', openDrawer);

    const audioBtn = $('#audio-toggle');
    audioBtn.addEventListener('click', () => HolidayAudio.toggle());
    HolidayAudio.onChange((muted) => {
      audioBtn.classList.toggle('muted', muted);
      $('.audio-icon', audioBtn).textContent = muted ? '🔕' : '🔔';
      $('.audio-label', audioBtn).textContent = muted ? 'Music off' : 'Music on';
      audioBtn.setAttribute('aria-pressed', String(!muted));
    });

    // Composer
    $('#category-grid').addEventListener('click', (e) => {
      const tile = e.target.closest('[data-cat]');
      if (!tile) return;
      state.category = tile.dataset.cat;
      if (state.mode === 'single' && state.selected) {
        const emp = byEmail(state.selected);
        if (state.category === 'team' && emp && emp.team !== state.me.team) state.selected = null;
      }
      renderCategories();
      renderRecipients();
      updateSubmitLabel();
      $(`[data-cat="${state.category}"]`).focus();
    });
    $('#category-grid').addEventListener('keydown', (e) => {
      if (!['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'].includes(e.key)) return;
      e.preventDefault();
      const i = CAT_KEYS.indexOf(state.category);
      const next = CAT_KEYS[(i + (e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : CAT_KEYS.length - 1)) % CAT_KEYS.length];
      $(`[data-cat="${next}"]`).click();
    });

    $('#multi-toggle').addEventListener('click', () => {
      if (state.mode === 'single') {
        state.mode = 'multi';
        if (state.selected) state.multi.set(state.selected, allowedCategory(state.category, byEmail(state.selected)));
      } else {
        state.mode = 'single';
        state.selected = state.multi.size === 1 ? [...state.multi.keys()][0] : null;
        state.multi.clear();
      }
      renderComposerMode();
      renderRecipients();
    });

    $('#recipient-list').addEventListener('click', (e) => {
      const row = e.target.closest('[data-email]');
      if (!row) return;
      const email = row.dataset.email;
      if (state.mode === 'single') {
        state.selected = state.selected === email ? null : email;
      } else if (state.multi.has(email)) state.multi.delete(email);
      else state.multi.set(email, allowedCategory(state.category, byEmail(email)));
      renderRecipients();
      renderChips();
      updateSubmitLabel();
      const again = $(`#recipient-list [data-email="${CSS.escape(email)}"]`);
      if (again) again.focus();
    });

    $('#multi-chips').addEventListener('change', (e) => {
      const sel = e.target.closest('[data-chip-cat]');
      if (sel) {
        state.multi.set(sel.dataset.chipCat, sel.value);
        updateSubmitLabel();
      }
    });
    $('#multi-chips').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-chip-remove]');
      if (!btn) return;
      state.multi.delete(btn.dataset.chipRemove);
      renderChips();
      renderRecipients();
      updateSubmitLabel();
    });
    $('#apply-batch').addEventListener('click', () => {
      let skipped = 0;
      for (const email of state.multi.keys()) {
        const cat = allowedCategory(state.category, byEmail(email) || ghost(email));
        if (cat !== state.category) skipped++;
        state.multi.set(email, cat);
      }
      renderChips();
      updateSubmitLabel();
      toast(
        `Applied ${CATEGORIES[state.category].label} to selected Santas${skipped ? ` (${skipped} not in your team kept as Your Office Floor)` : ''}.`,
        'info'
      );
    });

    $('#recipient-search').addEventListener('input', (e) => {
      state.search = e.target.value;
      renderRecipients();
    });
    $('#thanks-message').addEventListener('input', (e) => {
      $('#char-count').textContent = `${e.target.value.length}/500`;
    });
    $('#quick-notes').innerHTML = QUICK_NOTES.map((q) => `<button type="button">${esc(q)}</button>`).join('');
    $('#quick-notes').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      const ta = $('#thanks-message');
      ta.value = b.textContent;
      ta.dispatchEvent(new Event('input'));
      ta.focus();
    });
    $('#submit-btn').addEventListener('click', submitThanks);

    // Delegated: open drawer / reply
    document.addEventListener('click', (e) => {
      if (e.target.closest('[data-open-drawer]')) openDrawer();
      const adm = e.target.closest('[data-open-admin]');
      if (adm) openAdmin(adm.dataset.openAdmin || 'summary');
      const r = e.target.closest('[data-reply]');
      if (r) openReply(r.dataset.reply);
      if (e.target.closest('[data-close-modal]')) closeModals();
      if (e.target.closest('[data-close-drawer]')) closeDrawer();
      if (e.target.classList.contains('modal')) closeModals();
    });
    $('#drawer-backdrop').addEventListener('click', closeDrawer);
    $$('[data-dtab]').forEach((t) =>
      t.addEventListener('click', () => {
        state.drawerTab = t.dataset.dtab;
        renderDrawer();
      })
    );
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if ($$('.modal').some((m) => !m.hidden)) closeModals();
      else if ($('#notif-drawer').classList.contains('open')) closeDrawer();
      else if (!$('#intro').hidden) finishIntro();
    });

    // Santa modal
    $('#santa-reply-btn').addEventListener('click', (e) => openReply(e.currentTarget.dataset.nom));
    $('#santa-view-all').addEventListener('click', () => {
      state.drawerTab = 'received';
      openDrawer();
    });

    // Reply modal
    $('#reply-emojis').addEventListener('click', (e) => {
      const b = e.target.closest('[data-emoji]');
      if (!b) return;
      state.replyEmoji = b.dataset.emoji;
      $$('[data-emoji]').forEach((x) => x.setAttribute('aria-checked', x === b));
    });
    $('#reply-send').addEventListener('click', sendReply);

    // Admin
    $$('[data-atab]').forEach((t) => t.addEventListener('click', () => switchAdminTab(t.dataset.atab)));
    $('#tpl-csv').addEventListener('click', () => download('office-santa-employee-template.csv', toCSV(templateRows())));
    $('#tpl-xlsx').addEventListener('click', () => {
      if (!window.XLSX) {
        toast('Excel library unavailable offline — downloading CSV template instead.', 'info');
        return download('office-santa-employee-template.csv', toCSV(templateRows()));
      }
      const ws = XLSX.utils.aoa_to_sheet(templateRows());
      ws['!cols'] = [{ wch: 12 }, { wch: 22 }, { wch: 12 }, { wch: 30 }, { wch: 20 }, { wch: 20 }];
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'Employees');
      XLSX.writeFile(wb, 'office-santa-employee-template.xlsx');
    });
    $('#file-input').addEventListener('change', (e) => handleFile(e.target.files[0]));
    const dz = $('#dropzone');
    ['dragenter', 'dragover'].forEach((ev) =>
      dz.addEventListener(ev, (e) => {
        e.preventDefault();
        dz.classList.add('drag');
      })
    );
    ['dragleave', 'drop'].forEach((ev) =>
      dz.addEventListener(ev, (e) => {
        e.preventDefault();
        dz.classList.remove('drag');
      })
    );
    dz.addEventListener('drop', (e) => handleFile(e.dataTransfer.files[0]));
    $('#import-preview').addEventListener('click', (e) => {
      if (e.target.id === 'confirm-import') confirmImport();
    });

    $('#dir-search').addEventListener('input', renderDirectory);
    $('#dir-table').addEventListener('click', async (e) => {
      const editBtn = e.target.closest('[data-edit]');
      if (editBtn) {
        state.editingEmp = norm(editBtn.dataset.edit);
        renderDirectory();
        const teamInput = $('#dir-table [data-edit-field="team"]');
        if (teamInput) {
          teamInput.focus();
          teamInput.select();
        }
        return;
      }
      if (e.target.closest('[data-cancel-edit]')) {
        state.editingEmp = null;
        renderDirectory();
        return;
      }
      const saveBtn = e.target.closest('[data-save]');
      if (saveBtn) {
        saveBtn.disabled = true;
        try {
          await saveDirectoryEdit(saveBtn.dataset.save, saveBtn.closest('tr'));
        } catch (err) {
          toast(esc(err.message || 'Could not update employee.'), 'error');
        } finally {
          saveBtn.disabled = false;
        }
        return;
      }
      const b = e.target.closest('[data-del]');
      if (!b) return;
      const emp = byEmail(b.dataset.del);
      if (!confirm(`Remove ${emp ? emp.name : b.dataset.del} from the directory? Their past thanks are kept.`)) return;
      await DataStore.deleteEmployee(b.dataset.del);
      await refresh();
      renderDirectory();
      afterDirectoryChange();
    });
    $('#dir-table').addEventListener('keydown', async (e) => {
      if (!e.target.classList?.contains('dir-edit-input')) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        state.editingEmp = null;
        renderDirectory();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const tr = e.target.closest('tr');
        const email = tr?.dataset.rowEmail;
        if (email) {
          try {
            await saveDirectoryEdit(email, tr);
          } catch (err) {
            toast(esc(err.message || 'Could not update employee.'), 'error');
          }
        }
      }
    });
    $('#add-emp-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = Object.fromEntries(new FormData(e.target));
      if (!EMAIL_RE.test(norm(fd.email))) return toast('Please enter a valid email ID.', 'error');
      const existing = byEmail(fd.email);
      const merged = existing
        ? {
            ...existing,
            ...Object.fromEntries(Object.entries(fd).filter(([, v]) => String(v || '').trim() !== '')),
          }
        : fd;
      await DataStore.upsertEmployees([merged]);
      await refresh();
      e.target.reset();
      renderDirectory();
      afterDirectoryChange();
      toast(existing ? `Updated ${esc(merged.name)} (matched by email).` : `Added ${esc(merged.name)} to the directory.`);
    });

    $('#set-leaderboard').addEventListener('change', async (e) => {
      state.settings = await DataStore.updateSettings({ showLeaderboard: e.target.checked });
      if (state.me) renderLeaderboard();
      toast(e.target.checked ? '🏆 Leaderboard is now visible to employees' : '🤫 Leaderboard hidden from employees', 'info');
    });
    $('#set-self').addEventListener('change', async (e) => {
      state.settings = await DataStore.updateSettings({ allowSelfNomination: e.target.checked });
      if (state.me) renderRecipients();
    });
    $('#logo-input').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      try {
        const dataUrl = await processLogoFile(file);
        state.settings = await DataStore.updateSettings({ companyLogo: dataUrl });
        renderBranding();
        toast('🎨 Company logo updated!');
      } catch (err) {
        toast(esc(err.message || 'Could not save company logo.'), 'error');
      } finally {
        e.target.value = '';
      }
    });
    $('#logo-remove').addEventListener('click', async () => {
      state.settings = await DataStore.updateSettings({ companyLogo: '' });
      renderBranding();
      toast('Company logo removed.', 'info');
    });
    $('#export-noms').addEventListener('click', exportNominations);
    $('#export-summary').addEventListener('click', exportSummary);
    $('#reset-demo').addEventListener('click', async () => {
      if (!confirm('Reset ALL data (employees, thanks, replies, settings) back to the demo sample?')) return;
      await DataStore.resetAll(window.SEED);
      shownSet.clear();
      saveShown();
      await refresh();
      renderBranding();
      renderSummary();
      afterDirectoryChange();
      toast('♻️ Demo data restored');
    });

    // Live updates across tabs (another employee sends thanks)
    addEventListener('storage', async (e) => {
      if (!e.key || !e.key.startsWith(DataStore.PREFIX)) return;
      const before = state.me ? unreadCount() : 0;
      await refresh();
      renderBranding();
      if (!$('#login-screen').hidden) return;
      if (!state.me) return logout();
      if ($('#dashboard').hidden) return;
      renderAll();
      if ($('#notif-drawer').classList.contains('open')) renderDrawer();
      if (!$('#admin-modal').hidden) {
        if (!isAdmin()) closeModals();
        else {
          const active = $('[data-atab].active').dataset.atab;
          if (active === 'summary') renderSummary();
          else if (active === 'directory' && !state.editingEmp) renderDirectory();
          else if (active === 'branding') renderBranding();
        }
      }
      if (unreadCount() > before) {
        HolidayAudio.chime('notify');
        maybeShowSanta();
        if (!receivedNoms().some((n) => !n.read && !shownSet.has(n.id))) toast('🔔 New notification in your Santa Inbox!', 'info');
      }
    });

    // Live multi-device sync from Neon Postgres
    let syncing = false;
    async function syncFromServer() {
      if (syncing || DataStore.mode !== 'api' || !state.me || $('#dashboard').hidden) return;
      if (document.visibilityState !== 'visible') return;
      syncing = true;
      try {
        const before = unreadCount();
        await refresh();
        if (!state.me) return logout();
        renderAll();
        if ($('#notif-drawer').classList.contains('open')) renderDrawer();
        if (!$('#admin-modal').hidden && isAdmin()) {
          const active = $('[data-atab].active')?.dataset.atab;
          if (active === 'summary') renderSummary();
          else if (active === 'directory' && !state.editingEmp) renderDirectory();
        }
        if (unreadCount() > before) {
          HolidayAudio.chime('notify');
          maybeShowSanta();
          if (!receivedNoms().some((n) => !n.read && !shownSet.has(n.id))) {
            toast('🔔 New notification in your Santa Inbox!', 'info');
          }
        }
      } catch (err) {
        console.warn('[sync]', err.message);
      } finally {
        syncing = false;
      }
    }
    setInterval(syncFromServer, 15000);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') syncFromServer();
    });

    // keep relative times fresh
    setInterval(() => {
      if (state.me && !$('#dashboard').hidden) {
        renderBanner();
        renderStats();
        renderSent();
      }
    }, 60000);
  }

  /* ----------------------------------------------------------------- boot */
  async function boot() {
    Effects.init({ snowCanvas: $('#snow-canvas'), fxCanvas: $('#fx-canvas') });
    await DataStore.init(window.SEED);
    await refresh();
    bindEvents();
    if (DataStore.lastSync && (DataStore.lastSync.nominations > 0 || DataStore.lastSync.replies > 0)) {
      const n = DataStore.lastSync.nominations;
      toast(`☁️ Synced <b>${n}</b> earlier nomination${n === 1 ? '' : 's'} from this device!`, 'info', 5000);
    }
    const sessionEmail = await DataStore.getSession();
    if (sessionEmail && byEmail(sessionEmail)) {
      state.me = byEmail(sessionEmail);
      await decryptMySecrets();
      // audio needs a user gesture; resume on first interaction
      addEventListener('pointerdown', () => HolidayAudio.unlock(), { once: true });
      enterDashboard();
    } else {
      if (sessionEmail) await DataStore.clearSession();
      showLogin();
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
