import { icon, starSolid, heartSolid } from './icons.js';
import { CURRENCY, WEIGHTS, RELOCK_AFTER_MINUTES } from './config.js';
import { preparePhoto } from './images.js';
import { faceIdAvailable, faceIdEnabledFor, enableFaceId, disableFaceId, unlockWithFaceId } from './faceid.js';
import { createBackend, isDemo } from './backend.js';
import { placesEnabled, newSession, searchPlaces, placeDetails } from './places.js';

const app = document.getElementById('app');

const TYPES = {
  restaurant: { label: 'Restaurant', plural: 'Restaurants', icon: 'restaurant' },
  place: { label: 'Place', plural: 'Places', icon: 'pin' },
  activity: { label: 'Activity', plural: 'Activities', icon: 'activity' },
};
const LABELS = { food: 'Food', atmosphere: 'Atmosphere', service: 'Service' };
const SORTS = [
  ['default', 'To do first'],
  ['rating', 'Top rated'],
  ['name', 'Name (A to Z)'],
  ['newest', 'Newest added'],
  ['price', 'Price (low to high)'],
];
const CACHE_KEY = isDemo ? 'wl.demo.cache' : 'wl.cache';
const PREFS_KEY = 'wl.prefs';
const EMPTY = () => ({ profiles: [], places: [], visits: [], reviews: [], photos: [] });

const state = {
  be: null,
  user: null,
  ready: false,
  loaded: false,
  data: EMPTY(),
  urls: {},
  locked: false,
  hiddenAt: 0,
  lastLoad: 0,
  listOwner: null,
  query: '',
  type: 'all',
  status: 'all',
  sort: 'default',
  homeScroll: 0,
  cameFromHome: false,
};

// ---------------------------------------------------------------- helpers

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt1 = n => (Math.round(n * 10) / 10).toFixed(1);
const price = n => CURRENCY.repeat(n);
const fold = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const initial = n => (String(n || '?').trim()[0] || '?').toUpperCase();
const possessive = n => `${n}'s`;

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function fmtDate(iso) {
  const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

function safeUrl(u) {
  const s = String(u || '').trim();
  if (!s) return '';
  return /^https?:\/\//i.test(s) ? s : `https://${s}`;
}

function prettyUrl(u) {
  try {
    const x = new URL(safeUrl(u));
    const path = x.pathname === '/' ? '' : x.pathname;
    const out = x.hostname.replace(/^www\./, '') + path;
    return out.length > 42 ? out.slice(0, 40) + '…' : out;
  } catch {
    return u;
  }
}

const D = () => state.data;
const profile = id => D().profiles.find(p => p.id === id);
const nameOf = id => (profile(id) || {}).display_name || 'Someone';
const me = () => state.user && profile(state.user.id);
const placeById = id => D().places.find(p => p.id === id);

function orderedProfiles() {
  const list = [...D().profiles].sort((a, b) => a.created_at.localeCompare(b.created_at));
  const i = list.findIndex(p => p.id === state.user.id);
  if (i > 0) list.unshift(list.splice(i, 1)[0]);
  return list;
}

function otherName() {
  const o = D().profiles.find(p => p.id !== state.user.id);
  return o ? o.display_name : 'They';
}

const byDateDesc = (a, b) => b.visit_date.localeCompare(a.visit_date) || b.created_at.localeCompare(a.created_at);
const visitsOf = pid => D().visits.filter(v => v.place_id === pid).sort(byDateDesc);
const byCreated = (a, b) => a.created_at.localeCompare(b.created_at);
const photosOf = (pid, kind) => D().photos.filter(p => p.place_id === pid && p.kind === kind).sort(byCreated);
const visitPhotos = vid => D().photos.filter(p => p.visit_id === vid && p.kind === 'visit').sort(byCreated);

function reviewsOf(vid) {
  const order = orderedProfiles().map(p => p.id);
  return D().reviews.filter(r => r.visit_id === vid)
    .sort((a, b) => order.indexOf(a.author_id) - order.indexOf(b.author_id));
}

function reviewScore(r) {
  let sum = 0;
  let w = 0;
  for (const k of ['food', 'atmosphere', 'service']) {
    if (r[k]) { sum += r[k] * WEIGHTS[k]; w += WEIGHTS[k]; }
  }
  return w ? sum / w : null;
}

function avg(values) {
  const xs = values.filter(x => x != null);
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
}

function placeStats(pid) {
  const visits = D().visits.filter(v => v.place_id === pid);
  const dateOf = {};
  visits.forEach(v => { dateOf[v.id] = v.visit_date; });
  const rs = D().reviews.filter(r => dateOf[r.visit_id]);
  if (!rs.length) return null;
  const people = orderedProfiles().map(p => {
    const mine = rs.filter(r => r.author_id === p.id)
      .sort((a, b) => dateOf[b.visit_id].localeCompare(dateOf[a.visit_id]));
    const latestAgain = mine.find(r => r.would_go_again != null);
    return {
      name: p.display_name,
      score: avg(mine.map(reviewScore)),
      again: latestAgain ? latestAgain.would_go_again : null,
    };
  }).filter(x => x.score != null || x.again != null);
  return {
    overall: avg(rs.map(reviewScore)),
    food: avg(rs.map(r => r.food)),
    atmosphere: avg(rs.map(r => r.atmosphere)),
    service: avg(rs.map(r => r.service)),
    count: rs.filter(r => reviewScore(r) != null).length,
    people,
  };
}

function coverPhoto(place) {
  const all = D().photos.filter(p => p.place_id === place.id && p.kind === 'visit');
  if (place.cover_path) {
    const c = all.find(p => p.path === place.cover_path);
    if (c) return c;
  }
  return all.sort((a, b) => b.created_at.localeCompare(a.created_at))[0] || null;
}

function mapQuery(p) {
  return [p.name, p.address].filter(Boolean).join(', ');
}
const appleMapsUrl = p => `https://maps.apple.com/?q=${encodeURIComponent(mapQuery(p))}`;
const googleMapsUrl = p => p.maps_url || `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(mapQuery(p))}`;

function shareText(p, st) {
  const lines = [`*${p.name}*`];
  const meta = [TYPES[p.type].label, p.price_level ? price(p.price_level) : null].filter(Boolean).join(' · ');
  lines.push(meta);
  if (p.address) lines.push(p.address);
  if (st && st.overall != null) lines.push(`We rated it ${fmt1(st.overall)} out of 5`);
  lines.push(googleMapsUrl(p));
  return lines.join('\n');
}

function imgTag(path, alt = '', cls = '') {
  const src = state.urls[path];
  return `<img data-path="${esc(path)}"${src ? ` src="${esc(src)}"` : ''} alt="${esc(alt)}" class="${cls}" loading="lazy" decoding="async">`;
}

async function hydrateImages(root = document) {
  const imgs = [...root.querySelectorAll('img[data-path]')];
  if (!imgs.length) return;
  const need = [...new Set(imgs.map(i => i.dataset.path).filter(p => !state.urls[p]))];
  if (need.length) {
    try { Object.assign(state.urls, await state.be.signedUrls(need)); } catch (e) { console.warn(e); }
  }
  for (const img of imgs) {
    const u = state.urls[img.dataset.path];
    if (u && img.getAttribute('src') !== u) img.src = u;
  }
}

function stars(v, size = 16) {
  const n = v == null ? 0 : Math.round(v);
  return `<span class="stars" role="img" aria-label="${v != null ? fmt1(v) : 'No'} out of 5">${[1, 2, 3, 4, 5].map(i => starSolid(size, i <= n ? 'on' : '')).join('')}</span>`;
}

const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => window.navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;

// ---------------------------------------------------------------- storage

function loadPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
    for (const k of ['listOwner', 'type', 'status', 'sort']) if (p[k]) state[k] = p[k];
  } catch { /* ignore */ }
}

function savePrefs() {
  const { listOwner, type, status, sort } = state;
  localStorage.setItem(PREFS_KEY, JSON.stringify({ listOwner, type, status, sort }));
}

function loadCache() {
  if (isDemo) return;
  try {
    const c = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
    if (c && c.uid === state.user.id && c.data) {
      state.data = c.data;
      state.loaded = true;
    }
  } catch { /* ignore */ }
}

function saveCache() {
  if (isDemo) return;
  try { localStorage.setItem(CACHE_KEY, JSON.stringify({ uid: state.user.id, data: state.data })); } catch { /* full */ }
}

// ---------------------------------------------------------------- feedback

let toastTimer;
function toast(msg, { sticky = false, error = false } = {}) {
  let el = document.getElementById('toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.className = `toast show${error ? ' error' : ''}`;
  clearTimeout(toastTimer);
  if (!sticky) toastTimer = setTimeout(() => el.classList.remove('show'), error ? 4200 : 2400);
}

function friendlyError(e) {
  const m = String((e && (e.message || e.error_description || e.msg)) || '');
  if (!navigator.onLine || /failed to fetch|network|load failed/i.test(m)) return "You're offline. Try again when you have signal.";
  if (/invalid login|invalid credentials/i.test(m)) return "That email or password isn't right.";
  if (/unsupported/i.test(m)) return "That photo format isn't supported.";
  if (/row-level security|permission|policy/i.test(m)) return "You don't have access to do that.";
  return 'Something went wrong. Try again.';
}

// ---------------------------------------------------------------- sheets

function openSheet({ title, body, doneLabel, onDone, cancelLabel = 'Cancel', className = '' }) {
  const wrap = document.createElement('div');
  wrap.className = 'sheet-backdrop';
  wrap.innerHTML = `
    <div class="sheet ${className}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="sheet-header">
        <button type="button" class="text-btn" data-close>${esc(cancelLabel)}</button>
        <h2>${esc(title)}</h2>
        ${doneLabel ? `<button type="button" class="text-btn strong" data-done>${esc(doneLabel)}</button>` : '<span class="hdr-spacer"></span>'}
      </div>
      <div class="sheet-body">${body}</div>
    </div>`;
  document.body.appendChild(wrap);
  document.body.classList.add('no-scroll');
  requestAnimationFrame(() => requestAnimationFrame(() => wrap.classList.add('open')));
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    wrap.classList.remove('open');
    setTimeout(() => {
      wrap.remove();
      if (!document.querySelector('.sheet-backdrop, .viewer')) document.body.classList.remove('no-scroll');
    }, 280);
  };
  wrap.addEventListener('click', e => {
    if (e.target === wrap || e.target.closest('[data-close]')) close();
  });
  const doneBtn = wrap.querySelector('[data-done]');
  if (doneBtn && onDone) {
    doneBtn.addEventListener('click', async () => {
      if (doneBtn.disabled) return;
      doneBtn.disabled = true;
      doneBtn.classList.add('busy');
      try {
        const ok = await onDone(wrap);
        if (ok !== false) close();
      } finally {
        doneBtn.disabled = false;
        doneBtn.classList.remove('busy');
      }
    });
  }
  wrap.close = close;
  return { el: wrap, close };
}

function actionSheet({ title, message, actions }) {
  return new Promise(resolve => {
    const wrap = document.createElement('div');
    wrap.className = 'sheet-backdrop action-backdrop';
    wrap.innerHTML = `
      <div class="action-sheet" role="dialog" aria-modal="true">
        <div class="action-group">
          ${title || message ? `<div class="action-title">${title ? `<b>${esc(title)}</b>` : ''}${message ? `<span>${esc(message)}</span>` : ''}</div>` : ''}
          ${actions.map((a, i) => a.href
            ? `<a class="action-item${a.destructive ? ' danger' : ''}" href="${esc(a.href)}" target="_blank" rel="noopener" data-i="${i}">${esc(a.label)}</a>`
            : `<button type="button" class="action-item${a.destructive ? ' danger' : ''}" data-i="${i}">${esc(a.label)}</button>`).join('')}
        </div>
        <button type="button" class="action-item cancel" data-cancel>Cancel</button>
      </div>`;
    document.body.appendChild(wrap);
    document.body.classList.add('no-scroll');
    requestAnimationFrame(() => requestAnimationFrame(() => wrap.classList.add('open')));
    const close = result => {
      wrap.classList.remove('open');
      setTimeout(() => {
        wrap.remove();
        if (!document.querySelector('.sheet-backdrop, .viewer')) document.body.classList.remove('no-scroll');
      }, 250);
      resolve(result);
    };
    wrap.close = () => close(-1);
    wrap.addEventListener('click', e => {
      const item = e.target.closest('[data-i]');
      if (item) {
        const a = actions[Number(item.dataset.i)];
        if (a.onClick) a.onClick();
        close(Number(item.dataset.i));
      } else if (e.target === wrap || e.target.closest('[data-cancel]')) {
        close(-1);
      }
    });
  });
}

async function confirmAction(title, message, label) {
  const i = await actionSheet({ title, message, actions: [{ label, destructive: true }] });
  return i === 0;
}

function closeAllOverlays() {
  document.querySelectorAll('.sheet-backdrop, .viewer').forEach(el => el.remove());
  document.body.classList.remove('no-scroll');
}

function segmented(name, options, value) {
  return `<div class="segmented" data-seg="${name}">${options.map(([v, l]) =>
    `<button type="button" class="seg${String(v) === String(value ?? '') ? ' active' : ''}" data-value="${esc(v)}">${esc(l)}</button>`).join('')}<input type="hidden" name="${name}" value="${esc(value ?? '')}"></div>`;
}

function wireSegmented(root) {
  root.querySelectorAll('[data-seg]').forEach(seg => seg.addEventListener('click', e => {
    const b = e.target.closest('.seg');
    if (!b) return;
    seg.querySelectorAll('.seg').forEach(x => x.classList.toggle('active', x === b));
    seg.querySelector('input').value = b.dataset.value;
    seg.dispatchEvent(new Event('change', { bubbles: true }));
  }));
}

function pickFiles() {
  return new Promise(resolve => {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = 'image/*';
    inp.multiple = true;
    inp.style.display = 'none';
    document.body.appendChild(inp);
    const done = files => { inp.remove(); resolve(files); };
    inp.addEventListener('change', () => done([...inp.files]));
    inp.addEventListener('cancel', () => done([]));
    inp.click();
  });
}

function photoPickerHtml() {
  return `<div class="photo-picker"><div class="pick-previews"></div><button type="button" class="ph add" data-pick>${icon('photo', 22)}<span>Add photos</span></button></div>`;
}

function wirePhotoPicker(root, files) {
  const previews = root.querySelector('.pick-previews');
  const draw = () => {
    previews.innerHTML = files.map((f, i) => `
      <div class="ph prev"><img src="${f.url}" alt=""><button type="button" class="ph-remove" data-rm="${i}" aria-label="Remove photo">${icon('close', 14)}</button></div>`).join('');
  };
  root.querySelector('[data-pick]').addEventListener('click', async () => {
    const picked = await pickFiles();
    picked.forEach(f => files.push({ file: f, url: URL.createObjectURL(f) }));
    draw();
  });
  previews.addEventListener('click', e => {
    const b = e.target.closest('[data-rm]');
    if (!b) return;
    const [x] = files.splice(Number(b.dataset.rm), 1);
    URL.revokeObjectURL(x.url);
    draw();
  });
}

function ratingFields(r = {}) {
  return `
    <div class="field"><span>Your ratings <em>tap the stars</em></span>
      <div class="rating-inputs">
        ${['food', 'atmosphere', 'service'].map(k => `
          <div class="rating-input" data-rate="${k}">
            <span class="ri-label">${LABELS[k]}</span>
            <div class="star-input" role="group" aria-label="${LABELS[k]}">
              ${[1, 2, 3, 4, 5].map(i => `<button type="button" class="star-btn${(r[k] || 0) >= i ? ' on' : ''}" data-v="${i}" aria-label="${i} out of 5">${starSolid(30)}</button>`).join('')}
            </div>
            <input type="hidden" name="${k}" value="${r[k] || ''}">
          </div>`).join('')}
        <div class="overall-preview"><span>Overall</span><b data-overall>–</b></div>
      </div>
    </div>`;
}

function readRatings(form) {
  const f = new FormData(form);
  const g = k => (f.get(k) ? Number(f.get(k)) : null);
  return { food: g('food'), atmosphere: g('atmosphere'), service: g('service') };
}

function wireRatings(root) {
  const form = root.querySelector('form');
  const update = () => {
    const s = reviewScore(readRatings(form));
    root.querySelector('[data-overall]').textContent = s != null ? `${fmt1(s)} / 5` : '–';
  };
  root.querySelectorAll('[data-rate]').forEach(box => box.addEventListener('click', e => {
    const b = e.target.closest('.star-btn');
    if (!b) return;
    const input = box.querySelector('input');
    let v = Number(b.dataset.v);
    if (Number(input.value) === v) v = 0;
    input.value = v || '';
    box.querySelectorAll('.star-btn').forEach(s => s.classList.toggle('on', Number(s.dataset.v) <= v));
    update();
  }));
  update();
}

function againValue(v) {
  if (v === 'yes') return true;
  if (v === 'no') return false;
  return null;
}

// ---------------------------------------------------------------- data

async function refresh({ quiet = true } = {}) {
  if (!state.user || !state.be) return;
  try {
    state.data = await state.be.loadAll();
    state.loaded = true;
    state.lastLoad = Date.now();
    saveCache();
    render();
  } catch (e) {
    console.error(e);
    if (!quiet) toast(friendlyError(e), { error: true });
    if (!state.loaded) {
      state.loaded = true;
      render();
    }
  }
}

async function uploadPhotos(placeId, visitId, kind, files) {
  if (!files.length) return;
  let ok = 0;
  let failed = 0;
  for (let i = 0; i < files.length; i++) {
    toast(`Uploading photo ${i + 1} of ${files.length}…`, { sticky: true });
    try {
      const prepared = await preparePhoto(files[i].file);
      await state.be.uploadPhoto({ placeId, visitId, kind, ...prepared });
      ok++;
    } catch (e) {
      console.error(e);
      failed++;
    }
  }
  files.forEach(f => URL.revokeObjectURL(f.url));
  await refresh();
  if (failed) toast(`${ok} uploaded, ${failed} couldn't be added`, { error: true });
  else toast(ok === 1 ? 'Photo added' : `${ok} photos added`);
}

function filePathsForPlace(pid) {
  return D().photos.filter(p => p.place_id === pid).flatMap(p => [p.path, p.thumb_path]);
}

function filePathsForVisit(vid) {
  return D().photos.filter(p => p.visit_id === vid).flatMap(p => [p.path, p.thumb_path]);
}

// ---------------------------------------------------------------- routing

function route() {
  const m = location.hash.match(/^#\/place\/([\w-]+)/);
  return m ? { view: 'place', id: m[1] } : { view: 'home' };
}

function render() {
  if (!state.ready) {
    app.dataset.view = 'splash';
    app.innerHTML = '<main class="center-screen"><img class="app-logo pulse" src="icons/icon.svg" alt="Wanderlist" width="88" height="88"></main>';
    return;
  }
  if (!state.user) return renderSignIn();
  if (state.locked) return renderLock();
  if (!state.loaded) {
    app.dataset.view = 'loading';
    app.innerHTML = '<main class="center-screen"><img class="app-logo pulse" src="icons/icon.svg" alt="Loading" width="88" height="88"></main>';
    return;
  }
  if (!me()) return renderWelcome();
  const r = route();
  if (r.view === 'place') {
    const p = placeById(r.id);
    if (p) return renderPlace(p);
    location.replace('#/');
    return;
  }
  renderHome();
}

// ---------------------------------------------------------------- sign in

function renderSignIn() {
  if (app.dataset.view === 'signin') return;
  app.dataset.view = 'signin';
  app.innerHTML = `
    <main class="center-screen auth">
      <img class="app-logo" src="icons/icon.svg" alt="" width="88" height="88">
      <h1>Wanderlist</h1>
      <p class="muted">Sign in to see your lists.</p>
      <form class="card form auth-form" id="signin-form" novalidate>
        <label class="field"><span>Email</span>
          <input type="email" name="email" autocomplete="username" autocapitalize="off" autocorrect="off" spellcheck="false" inputmode="email" required></label>
        <label class="field"><span>Password</span>
          <input type="password" name="password" autocomplete="current-password" required></label>
        <p class="form-error" hidden></p>
        <button class="btn primary block" type="submit">Sign in</button>
      </form>
      ${!isDemo ? '<a class="text-btn small" href="?demo">Try the demo</a>' : ''}
    </main>`;
  const form = app.querySelector('#signin-form');
  const err = form.querySelector('.form-error');
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const f = new FormData(form);
    const email = String(f.get('email') || '').trim();
    const password = String(f.get('password') || '');
    if (!email || !password) {
      err.textContent = 'Enter your email and password.';
      err.hidden = false;
      return;
    }
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true;
    btn.textContent = 'Signing in…';
    err.hidden = true;
    try {
      state.user = await state.be.signIn(email, password);
      state.loaded = false;
      loadCache();
      render();
      await refresh({ quiet: false });
      offerFaceId();
    } catch (ex) {
      err.textContent = friendlyError(ex);
      err.hidden = false;
      btn.disabled = false;
      btn.textContent = 'Sign in';
    }
  });
}

async function offerFaceId() {
  if (isDemo || !me() || faceIdEnabledFor(state.user.id)) return;
  if (isIOS && !isStandalone()) return;
  if (!(await faceIdAvailable())) return;
  const i = await actionSheet({
    title: 'Use Face ID?',
    message: 'Open Wanderlist with Face ID instead of typing your password.',
    actions: [{ label: 'Turn on Face ID' }],
  });
  if (i === 0) await turnOnFaceId();
}

async function turnOnFaceId() {
  try {
    await enableFaceId(state.user.id, (me() || {}).display_name);
    toast('Face ID is on');
    return true;
  } catch (e) {
    console.warn(e);
    toast("Face ID wasn't turned on", { error: true });
    return false;
  }
}

function renderLock() {
  app.dataset.view = 'lock';
  app.innerHTML = `
    <main class="center-screen">
      <img class="app-logo" src="icons/icon.svg" alt="" width="88" height="88">
      <h1>Wanderlist</h1>
      <p class="muted">Locked</p>
      <button class="btn primary" data-action="unlock">${icon('faceid')}<span>Unlock with Face ID</span></button>
      <button class="text-btn small" data-action="password-instead">Use password instead</button>
    </main>`;
}

function renderWelcome() {
  app.dataset.view = 'welcome';
  app.innerHTML = `
    <main class="center-screen auth">
      <img class="app-logo" src="icons/icon.svg" alt="" width="88" height="88">
      <h1>Welcome</h1>
      <p class="muted">What should Wanderlist call you?</p>
      <form class="card form auth-form" id="welcome-form" novalidate>
        <label class="field"><span>Your first name</span>
          <input name="name" maxlength="40" autocomplete="given-name" required></label>
        <p class="form-error" hidden></p>
        <button class="btn primary block" type="submit">Continue</button>
      </form>
      <button class="text-btn small" data-action="sign-out">Sign out</button>
    </main>`;
  const form = app.querySelector('#welcome-form');
  const err = form.querySelector('.form-error');
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const name = String(new FormData(form).get('name') || '').trim();
    if (!name) {
      err.textContent = 'Enter your name.';
      err.hidden = false;
      return;
    }
    try {
      await state.be.createProfile(name);
      await refresh({ quiet: false });
      offerFaceId();
    } catch (ex) {
      console.error(ex);
      err.textContent = /row-level|policy/i.test(String(ex.message))
        ? 'This Wanderlist already has two people.'
        : friendlyError(ex);
      err.hidden = false;
    }
  });
}

// ---------------------------------------------------------------- home

function visiblePlaces() {
  const q = fold(state.query.trim());
  let items = D().places.filter(p => (q ? true : p.owner_id === state.listOwner));
  if (state.type !== 'all') items = items.filter(p => p.type === state.type);
  if (state.status === 'todo') items = items.filter(p => !p.done);
  if (state.status === 'done') items = items.filter(p => p.done);
  if (q) {
    items = items.filter(p => {
      const vids = new Set(D().visits.filter(v => v.place_id === p.id).map(v => v.id));
      const notes = D().reviews.filter(r => vids.has(r.visit_id)).map(r => r.notes);
      return fold([p.name, p.address, p.wish_note, TYPES[p.type].label, ...notes].join(' ')).includes(q);
    });
  }
  const rating = {};
  items.forEach(p => { const s = placeStats(p.id); rating[p.id] = s ? s.overall : null; });
  const sorters = {
    default: (a, b) => (a.done - b.done) || (a.done
      ? b.updated_at.localeCompare(a.updated_at)
      : b.created_at.localeCompare(a.created_at)),
    rating: (a, b) => (rating[b.id] ?? -1) - (rating[a.id] ?? -1) || a.name.localeCompare(b.name),
    name: (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
    newest: (a, b) => b.created_at.localeCompare(a.created_at),
    price: (a, b) => (a.price_level ?? 9) - (b.price_level ?? 9) || a.name.localeCompare(b.name),
  };
  return items.sort(sorters[state.sort] || sorters.default);
}

function placeRow(p, showOwner) {
  const st = placeStats(p.id);
  const cover = coverPhoto(p);
  const t = TYPES[p.type];
  const meta = [
    esc(t.label),
    p.price_level ? price(p.price_level) : null,
    st && st.overall != null ? `<span class="rating-inline">${starSolid(13)}${fmt1(st.overall)}</span>` : null,
    showOwner ? `${esc(possessive(nameOf(p.owner_id)))} list` : null,
  ].filter(Boolean).join('<span class="sep">·</span>');
  return `
    <li>
      <div class="row${p.done ? ' is-done' : ''}" data-action="open" data-id="${p.id}" role="button" tabindex="0">
        <div class="thumb t-${p.type}">${cover ? imgTag(cover.thumb_path) : icon(t.icon, 24)}</div>
        <div class="row-main">
          <div class="row-title"><span>${esc(p.name)}</span>${p.me_too ? `<span class="metoo" title="You both want to go">${heartSolid(13)}</span>` : ''}</div>
          <div class="row-meta">${meta}</div>
        </div>
        <button class="check${p.done ? ' on' : ''}" data-action="toggle-done" data-id="${p.id}" aria-label="${p.done ? 'Mark as not done' : 'Mark as done'}" aria-pressed="${p.done}">${icon('check', 18)}</button>
      </div>
    </li>`;
}

function renderHome() {
  if (app.dataset.view !== 'home') {
    app.dataset.view = 'home';
    app.innerHTML = `
      <div class="page home">
        <div class="ptr" aria-hidden="true"><div class="spinner"></div></div>
        <header class="topbar">
          <button class="icon-btn" data-action="account" aria-label="Your account">${icon('user')}</button>
          <button class="icon-btn" data-action="filters" aria-label="Sort and filter">${icon('filter')}<span class="dot" hidden></span></button>
        </header>
        <h1 class="large-title">Wanderlist</h1>
        ${isDemo ? '<p class="demo-banner">Demo with sample data. Changes disappear when you reload.</p>' : ''}
        <div id="install-hint"></div>
        <div class="segmented owners" id="owners" role="tablist"></div>
        <div class="progress-row" id="progress"></div>
        <label class="search">
          <span class="search-ic">${icon('search', 18)}</span>
          <input id="search" type="search" placeholder="Search places and notes" autocomplete="off" enterkeyhint="search" aria-label="Search">
        </label>
        <div class="chips" id="chips"></div>
        <div id="list"></div>
      </div>
      <div class="fab-bar">
        <button class="btn pill secondary" data-action="pick">${icon('dice', 20)}<span>Pick for us</span></button>
        <button class="btn pill primary" data-action="add">${icon('plus', 20)}<span>Add place</span></button>
      </div>`;
    const search = app.querySelector('#search');
    search.value = state.query;
    search.addEventListener('input', () => {
      state.query = search.value;
      updateHome();
    });
    updateHome();
    requestAnimationFrame(() => window.scrollTo(0, state.homeScroll || 0));
    return;
  }
  updateHome();
}

function updateHome() {
  const profiles = orderedProfiles();
  if (!profiles.find(p => p.id === state.listOwner)) state.listOwner = state.user.id;
  const searching = !!state.query.trim();

  app.querySelector('#owners').innerHTML = profiles.map(p => `
    <button class="seg${p.id === state.listOwner ? ' active' : ''}${searching ? ' muted-seg' : ''}" role="tab" aria-selected="${p.id === state.listOwner}" data-action="owner" data-id="${p.id}">${esc(p.display_name)}</button>`).join('');

  const owned = D().places.filter(p => p.owner_id === state.listOwner);
  const done = owned.filter(p => p.done).length;
  const pct = owned.length ? Math.round((done / owned.length) * 100) : 0;
  app.querySelector('#progress').innerHTML = searching
    ? '<span>Searching both lists</span>'
    : owned.length
      ? `<span><b>${done}</b> of ${owned.length} done</span><div class="bar" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><i style="width:${pct}%"></i></div>`
      : '';

  app.querySelector('#chips').innerHTML = [['all', 'All'], ...Object.entries(TYPES).map(([k, t]) => [k, t.plural])]
    .map(([k, l]) => `<button class="chip${state.type === k ? ' active' : ''}" data-action="type" data-type="${k}">${l}</button>`).join('');

  const dot = app.querySelector('[data-action="filters"] .dot');
  if (dot) dot.hidden = state.status === 'all' && state.sort === 'default';

  const items = visiblePlaces();
  const list = app.querySelector('#list');
  if (items.length) {
    list.innerHTML = `<ul class="place-list card">${items.map(p => placeRow(p, searching && p.owner_id !== state.listOwner)).join('')}</ul>`;
  } else if (!owned.length && !searching) {
    const mine = state.listOwner === state.user.id;
    list.innerHTML = `
      <div class="empty">
        <div class="empty-ic">${icon('pin', 30)}</div>
        <h2>${mine ? 'Start your list' : `${esc(possessive(nameOf(state.listOwner)))} list is empty`}</h2>
        <p>Add restaurants, places and things you'd like to do.</p>
        <button class="btn primary" data-action="add">${icon('plus', 18)}<span>Add a place</span></button>
      </div>`;
  } else {
    list.innerHTML = `
      <div class="empty">
        <div class="empty-ic">${icon('search', 28)}</div>
        <h2>No matches</h2>
        <p>Try a different search or filter.</p>
      </div>`;
  }

  const hint = app.querySelector('#install-hint');
  if (isIOS && !isStandalone() && !localStorage.getItem('wl.hint')) {
    hint.innerHTML = `
      <div class="hint-card">
        ${icon('share', 22)}
        <p>Add Wanderlist to your Home Screen: tap <b>Share</b> in Safari, then <b>Add to Home Screen</b>.</p>
        <button class="icon-btn small" data-action="dismiss-hint" aria-label="Dismiss">${icon('close', 18)}</button>
      </div>`;
  } else {
    hint.innerHTML = '';
  }
  hydrateImages(list);
}

// ---------------------------------------------------------------- place page

function ratingCard(st) {
  const bar = (label, v) => `
    <div class="bar-row"><span>${label}</span><div class="bar"><i style="width:${v ? (v / 5) * 100 : 0}%"></i></div><b>${v ? fmt1(v) : '–'}</b></div>`;
  return `
    <section class="card rating-card">
      <div class="rating-top">
        <div class="big-score">${st.overall != null ? fmt1(st.overall) : '–'}</div>
        <div class="rating-top-side">${stars(st.overall, 18)}<span class="muted small">${st.count} ${st.count === 1 ? 'rating' : 'ratings'}</span></div>
      </div>
      ${bar('Food', st.food)}${bar('Atmosphere', st.atmosphere)}${bar('Service', st.service)}
      ${st.people.length ? `<div class="people">${st.people.map(x => `
        <div class="person">
          <span class="avatar">${esc(initial(x.name))}</span>
          <span class="person-name">${esc(x.name)}</span>
          ${x.again === true ? '<span class="again yes">Would go again</span>' : x.again === false ? '<span class="again no">Wouldn\'t go again</span>' : ''}
          ${x.score != null ? `<b class="person-score">${fmt1(x.score)}</b>` : ''}
        </div>`).join('')}</div>` : ''}
    </section>`;
}

function tipsCard(p) {
  const hasRating = p.google_rating != null && p.google_rating !== '';
  if (!p.tips && !hasRating) return '';
  const lines = String(p.tips || '').split('\n').map(s => s.trim()).filter(Boolean);
  const [main, ...quotes] = lines;
  const count = Number(p.google_rating_count) || 0;
  return `
    <section class="card tips-card">
      <div class="card-head">
        <h2>What to look out for</h2>
        ${p.google_place_id && placesEnabled() ? `<button class="text-btn small" data-action="refresh-tips" data-id="${p.id}">Refresh</button>` : ''}
      </div>
      ${hasRating ? `<p class="g-rating">${starSolid(15)}<b>${fmt1(Number(p.google_rating))}</b><span>on Google${count ? ` · ${count.toLocaleString()} reviews` : ''}</span></p>` : ''}
      ${main ? `<p class="tips-main">${esc(main)}</p>` : '<p class="hint">Nothing stood out in the Google reviews yet.</p>'}
      ${quotes.map(q => `<blockquote class="tips-quote">${esc(q)}</blockquote>`).join('')}
    </section>`;
}

function reviewBlock(r) {
  const s = reviewScore(r);
  const mine = r.author_id === state.user.id;
  const n = nameOf(r.author_id);
  const part = (label, v) => (v ? `<span class="sc"><span class="sc-l">${label}</span>${stars(v, 13)}</span>` : '');
  return `
    <div class="review">
      <div class="review-head">
        <span class="avatar">${esc(initial(n))}</span>
        <b>${esc(n)}</b>
        ${s != null ? `<span class="score-chip">${starSolid(12)}${fmt1(s)}</span>` : ''}
        ${mine ? `<button class="text-btn small push" data-action="review" data-visit="${r.visit_id}">Edit</button>` : ''}
      </div>
      ${r.food || r.atmosphere || r.service ? `<div class="review-scores">${part('Food', r.food)}${part('Atmosphere', r.atmosphere)}${part('Service', r.service)}</div>` : ''}
      ${r.notes ? `<p class="review-notes">${esc(r.notes)}</p>` : ''}
      ${r.would_go_again === true ? `<p class="again yes">${icon('thumbUp', 14)}Would go again</p>` : r.would_go_again === false ? '<p class="again no">Wouldn\'t go again</p>' : ''}
    </div>`;
}

function visitCard(v) {
  const rs = reviewsOf(v.id);
  const photos = visitPhotos(v.id);
  const mine = rs.find(r => r.author_id === state.user.id);
  const vs = avg(rs.map(reviewScore));
  return `
    <article class="card visit">
      <div class="visit-head">
        <div class="visit-date">${icon('calendar', 18)}<span>${fmtDate(v.visit_date)}</span></div>
        ${vs != null ? `<span class="score-chip">${starSolid(12)}${fmt1(vs)}</span>` : ''}
        <button class="icon-btn small push" data-action="visit-menu" data-id="${v.id}" aria-label="Visit options">${icon('more', 20)}</button>
      </div>
      <div class="photo-grid">
        ${photos.map((ph, i) => `<button class="ph" data-action="view-photo" data-visit="${v.id}" data-index="${i}" aria-label="Open photo">${imgTag(ph.thumb_path)}</button>`).join('')}
        <button class="ph add" data-action="add-photos" data-visit="${v.id}">${icon('photo', 22)}<span>Add photos</span></button>
      </div>
      ${rs.map(reviewBlock).join('')}
      ${!mine ? `<button class="btn secondary block" data-action="review" data-visit="${v.id}">${icon('star', 18)}<span>Add your rating</span></button>` : ''}
    </article>`;
}

function renderPlace(p) {
  const samePage = app.dataset.view === 'place' && app.dataset.placeId === p.id;
  app.dataset.view = 'place';
  app.dataset.placeId = p.id;
  const t = TYPES[p.type];
  const st = placeStats(p.id);
  const cover = coverPhoto(p);
  const mine = p.owner_id === state.user.id;
  const visits = visitsOf(p.id);
  const isFood = p.type === 'restaurant';
  const google = `https://www.google.com/search?q=${encodeURIComponent(mapQuery(p) + (isFood ? ' menu' : ''))}`;
  const whatsapp = `https://wa.me/?text=${encodeURIComponent(shareText(p, st))}`;
  const menuPhotos = photosOf(p.id, 'menu');
  const hasMenu = menuPhotos.length || p.menu_url;
  const meta = [p.price_level ? price(p.price_level) : null, `${esc(possessive(nameOf(p.owner_id)))} list`].filter(Boolean).join(' · ');

  app.innerHTML = `
    <div class="page detail">
      <header class="detail-hero${cover ? ' has-cover' : ''}">
        ${cover ? `<div class="hero-img">${imgTag(cover.path, p.name)}</div>` : ''}
        <div class="hero-bar">
          <button class="nav-btn" data-action="back" aria-label="Back">${icon('back')}</button>
          <button class="nav-btn text" data-action="edit-place" data-id="${p.id}">Edit</button>
        </div>
      </header>

      <section class="title-block">
        <div class="type-tag t-${p.type}">${icon(t.icon, 14)}<span>${t.label}</span></div>
        <h1>${esc(p.name)}</h1>
        <p class="meta">${meta}</p>
        ${p.me_too && mine ? `<p class="metoo-line">${heartSolid(14)}${esc(otherName())} wants to go too</p>` : ''}
        ${p.updated_by ? `<p class="edited">Last edited by ${esc(nameOf(p.updated_by))}</p>` : ''}
      </section>

      <div class="action-row">
        <button class="action${p.done ? ' on' : ''}" data-action="toggle-done" data-id="${p.id}" aria-pressed="${p.done}">
          <span class="action-ic">${icon('check')}</span><span>${p.done ? 'Done' : 'Mark done'}</span></button>
        ${!mine ? `<button class="action${p.me_too ? ' on' : ''}" data-action="me-too" data-id="${p.id}" aria-pressed="${p.me_too}">
          <span class="action-ic">${icon('heart')}</span><span>Me too</span></button>` : ''}
        <button class="action" data-action="maps" data-id="${p.id}"><span class="action-ic">${icon('map')}</span><span>Maps</span></button>
        <a class="action" href="${whatsapp}" target="_blank" rel="noopener"><span class="action-ic">${icon('whatsapp')}</span><span>WhatsApp</span></a>
      </div>

      <section class="card menu-card">
        <div class="card-head">
          <h2>${isFood ? 'Menu' : 'Info'}</h2>
          ${hasMenu ? `<button class="text-btn small" data-action="save-menu" data-id="${p.id}">Edit</button>` : ''}
        </div>
        ${menuPhotos.length ? `<div class="menu-strip">${menuPhotos.map((m, i) => `<button class="menu-thumb" data-action="view-menu" data-id="${p.id}" data-index="${i}" aria-label="Open menu photo">${imgTag(m.thumb_path, 'Menu photo')}</button>`).join('')}</div>` : ''}
        ${p.menu_url ? `<a class="link-row" href="${esc(safeUrl(p.menu_url))}" target="_blank" rel="noopener">${icon('link', 18)}<span>${esc(prettyUrl(p.menu_url))}</span>${icon('external', 16)}</a>` : ''}
        ${!hasMenu ? `<p class="hint">${isFood
          ? 'Find the menu on Google, then save the link or a screenshot here so it shows first next time.'
          : 'Look it up on Google, then save a link or screenshots here.'}</p>` : ''}
        <div class="btn-row">
          <a class="btn secondary" href="${google}" target="_blank" rel="noopener">${icon('google', 18)}<span>${isFood ? 'Find menu on Google' : 'Search Google'}</span></a>
          ${!hasMenu ? `<button class="btn secondary" data-action="save-menu" data-id="${p.id}">${icon('plus', 18)}<span>Save ${isFood ? 'menu' : 'info'}</span></button>` : ''}
        </div>
      </section>

      ${tipsCard(p)}

      ${st ? ratingCard(st) : ''}

      ${p.address || p.wish_note || p.website_url ? `
        <section class="card details">
          ${p.address ? `<button class="detail-row" data-action="maps" data-id="${p.id}">${icon('pin', 20)}<span>${esc(p.address)}</span>${icon('forward', 16, 'chev')}</button>` : ''}
          ${p.website_url ? `<a class="detail-row" href="${esc(safeUrl(p.website_url))}" target="_blank" rel="noopener">${icon('world', 20)}<span>${esc(prettyUrl(p.website_url))}</span>${icon('external', 16, 'chev')}</a>` : ''}
          ${p.wish_note ? `<div class="detail-row note">${icon('edit', 20)}<span>${esc(p.wish_note)}</span></div>` : ''}
        </section>` : ''}

      <section class="visits">
        <div class="section-head">
          <h2>Visits</h2>
          <button class="text-btn" data-action="log-visit" data-id="${p.id}">${icon('plus', 18)}<span>Log a visit</span></button>
        </div>
        ${visits.length ? visits.map(visitCard).join('') : `
          <div class="empty-small">
            <p>Been here? Log a visit to add photos, notes and ratings.</p>
            <button class="btn primary" data-action="log-visit" data-id="${p.id}">${icon('plus', 18)}<span>Log a visit</span></button>
          </div>`}
      </section>

      <p class="footnote">Added by ${esc(nameOf(p.created_by))} on ${fmtDate(p.created_at)}</p>
    </div>`;
  if (!samePage) window.scrollTo(0, 0);
  hydrateImages(app);
}

// ---------------------------------------------------------------- sheets: places

// ---------------------------------------------------------------- Google place search

function placeSearchHtml(isNew) {
  if (!placesEnabled()) return '';
  return `
    <div class="place-search${isNew ? '' : ' collapsed'}" data-psearch>
      ${isNew ? '' : `<button type="button" class="btn secondary block" data-psearch-open>${icon('google', 18)}<span>Fill in from Google</span></button>`}
      <div class="ps-body">
        <div class="field"><label for="gq-input"><span>Where do you want to go?</span></label>
          <div class="ps-input">${icon('search', 18)}
            <input id="gq-input" type="search" data-gq placeholder="Search restaurants, places, activities" autocomplete="off" autocorrect="off" enterkeyhint="search"></div>
        </div>
        <div class="ps-results card" hidden></div>
        <div class="ps-picked" hidden></div>
      </div>
    </div>
    ${isNew ? '<div class="or-line"><span>or fill in the details yourself</span></div>' : ''}`;
}

function setSeg(root, name, value) {
  const b = root.querySelector(`[data-seg="${name}"] .seg[data-value="${value}"]`);
  if (b && !b.classList.contains('active')) b.click();
}

function setMenuStatus(form, text, busy = false) {
  const el = form.querySelector('[data-menu-status]');
  if (!el) return;
  el.hidden = !text;
  el.innerHTML = text ? `${busy ? '<span class="spinner small"></span>' : ''}<span>${esc(text)}</span>` : '';
}

function lookForMenu(form, website) {
  const menu = form.querySelector('[name=menu_url]');
  if (!menu || menu.value.trim()) return;
  setMenuStatus(form, 'Looking for the menu on their website…', true);
  const lookup = state.be.findMenu(website).catch(() => null);
  form.menuLookup = lookup;
  lookup.then(url => {
    if (form.menuLookup !== lookup) return;
    form.menuLookup = null;
    if (url && !menu.value.trim()) {
      menu.value = url;
      setMenuStatus(form, 'Menu found on their website.');
    } else if (!menu.value.trim()) {
      setMenuStatus(form, "Couldn't find a menu page. Paste a link if you find one.");
    } else {
      setMenuStatus(form, '');
    }
  });
}

function wirePlaceSearch(root) {
  const box = root.querySelector('[data-psearch]');
  if (!box) return;
  const form = root.querySelector('form');
  const input = box.querySelector('[data-gq]');
  const results = box.querySelector('.ps-results');
  const picked = box.querySelector('.ps-picked');
  const openBtn = box.querySelector('[data-psearch-open]');
  const FILLED = ['name', 'address', 'website_url', 'menu_url', 'maps_url', 'google_place_id', 'type', 'price_level',
    'tips', 'google_rating', 'google_rating_count'];
  let session = newSession();
  let timer;
  let ctrl;
  let items = [];
  let snapshot = null;

  if (openBtn) {
    openBtn.addEventListener('click', () => {
      box.classList.remove('collapsed');
      openBtn.remove();
      input.focus();
    });
  }
  const hide = () => { results.hidden = true; results.innerHTML = ''; };
  const show = html => { results.innerHTML = html; results.hidden = false; };
  const get = n => (form.querySelector(`[name="${n}"]`) || {}).value || '';
  const set = (n, v) => {
    if (n === 'type' || n === 'price_level') { setSeg(form, n, v || ''); return; }
    const el = form.querySelector(`[name="${n}"]`);
    if (el) el.value = v || '';
  };

  input.addEventListener('input', () => {
    clearTimeout(timer);
    const q = input.value.trim();
    if (q.length < 2) { hide(); return; }
    timer = setTimeout(async () => {
      if (ctrl) ctrl.abort();
      ctrl = new AbortController();
      try {
        items = await searchPlaces(q, session, ctrl.signal);
        if (!items.length) {
          show('<p class="ps-empty">No matches on Google. Try another spelling, or fill in the details below.</p>');
          return;
        }
        show(items.map((it, i) => `
          <button type="button" class="ps-item" data-i="${i}">
            <span class="ps-ic t-${it.type}">${icon(TYPES[it.type].icon, 18)}</span>
            <span class="ps-text"><b>${esc(it.main)}</b><span>${esc(it.sub)}</span></span>
          </button>`).join('') + '<p class="ps-attr">Results from Google Maps</p>');
      } catch (e) {
        if (e.name === 'AbortError') return;
        console.warn(e);
        show(`<p class="ps-empty">${navigator.onLine
          ? "Google search isn't working right now. You can fill in the details below."
          : "You're offline. Fill in the details below."}</p>`);
      }
    }, 280);
  });

  results.addEventListener('click', async e => {
    const b = e.target.closest('[data-i]');
    if (!b) return;
    const it = items[Number(b.dataset.i)];
    hide();
    input.blur();
    picked.hidden = false;
    picked.innerHTML = `<div class="ps-card"><span class="spinner small"></span><span>Getting the details for ${esc(it.main)}…</span></div>`;
    try {
      const d = await placeDetails(it.id, session);
      session = newSession();
      if (!snapshot) snapshot = Object.fromEntries(FILLED.map(n => [n, get(n)]));
      set('name', d.name);
      set('address', d.address);
      set('website_url', d.website);
      set('maps_url', d.mapsUrl);
      set('google_place_id', d.googlePlaceId);
      set('type', d.type);
      if (d.price) set('price_level', String(d.price));
      set('tips', d.tips);
      set('google_rating', d.rating != null ? String(d.rating) : '');
      set('google_rating_count', d.ratingCount != null ? String(d.ratingCount) : '');
      if (snapshot.google_place_id !== d.googlePlaceId) set('menu_url', '');
      form.menuLookup = null;
      input.value = '';
      picked.innerHTML = `
        <div class="ps-card done">${icon('check', 18)}
          <span><b>${esc(d.name)}</b> filled in from Google. Check the details below.</span>
          <button type="button" class="text-btn small" data-ps-undo>Undo</button></div>`;
      if (d.website && d.type === 'restaurant') lookForMenu(form, d.website);
      else if (d.type === 'restaurant') setMenuStatus(form, 'Google has no website for this place. Paste a menu link if you find one.');
      else setMenuStatus(form, '');
    } catch (err) {
      console.warn(err);
      picked.innerHTML = `<div class="ps-card">${icon('close', 18)}<span>Couldn't get the details. Fill them in below.</span></div>`;
    }
  });

  picked.addEventListener('click', e => {
    if (!e.target.closest('[data-ps-undo]') || !snapshot) return;
    FILLED.forEach(n => set(n, snapshot[n]));
    snapshot = null;
    form.menuLookup = null;
    setMenuStatus(form, '');
    picked.hidden = true;
    picked.innerHTML = '';
    input.focus();
  });
}

function placeSheet(place) {
  const isNew = !place;
  const profiles = orderedProfiles();
  const p = place || {
    name: '',
    type: state.type !== 'all' ? state.type : 'restaurant',
    owner_id: state.listOwner || state.user.id,
    address: '',
    price_level: null,
    wish_note: '',
  };
  const urlAttrs = 'type="url" inputmode="url" autocapitalize="off" autocorrect="off" spellcheck="false"';
  const body = `
    <form class="form" autocomplete="off" novalidate>
      ${placeSearchHtml(isNew)}
      <label class="field"><span>Name</span>
        <input name="name" value="${esc(p.name)}" placeholder="The Olive Tree" maxlength="120" required></label>
      <div class="field"><span>Type</span>${segmented('type', Object.entries(TYPES).map(([k, t]) => [k, t.label]), p.type)}</div>
      ${profiles.length > 1 ? `<div class="field"><span>Whose list</span>${segmented('owner_id', profiles.map(x => [x.id, x.display_name]), p.owner_id)}</div>` : ''}
      <label class="field"><span>Address <em>optional</em></span>
        <input name="address" value="${esc(p.address || '')}" placeholder="12 Long Street, Cape Town" autocomplete="street-address"></label>
      <label class="field"><span>Website <em>optional</em></span>
        <input name="website_url" ${urlAttrs} placeholder="website.com" value="${esc(p.website_url || '')}"></label>
      <div class="field"><label for="menu-url-input"><span>Menu link <em>optional</em></span></label>
        <input id="menu-url-input" name="menu_url" ${urlAttrs} placeholder="website.com/menu" value="${esc(p.menu_url || '')}">
        <div class="field-status" data-menu-status hidden></div></div>
      <label class="field"><span>What to look out for <em>filled in from Google reviews</em></span>
        <textarea name="tips" rows="3" placeholder="Dishes or things reviewers recommend">${esc(p.tips || '')}</textarea></label>
      <div class="field"><span>Price</span>${segmented('price_level', [['', 'Not sure'], ['1', price(1)], ['2', price(2)], ['3', price(3)], ['4', price(4)]], p.price_level ? String(p.price_level) : '')}</div>
      <label class="field"><span>Note <em>optional</em></span>
        <textarea name="wish_note" rows="3" placeholder="Why you want to go">${esc(p.wish_note || '')}</textarea></label>
      <input type="hidden" name="maps_url" value="${esc(p.maps_url || '')}">
      <input type="hidden" name="google_place_id" value="${esc(p.google_place_id || '')}">
      <input type="hidden" name="google_rating" value="${esc(p.google_rating ?? '')}">
      <input type="hidden" name="google_rating_count" value="${esc(p.google_rating_count ?? '')}">
      <p class="form-error" hidden></p>
      ${!isNew ? `<button type="button" class="btn danger-ghost block" data-delete>${icon('trash', 18)}<span>Delete place</span></button>` : ''}
    </form>`;
  const sheet = openSheet({
    title: isNew ? 'New place' : 'Edit place',
    body,
    doneLabel: isNew ? 'Add' : 'Save',
    onDone: async el => {
      const form = el.querySelector('form');
      const err = form.querySelector('.form-error');
      const f = new FormData(form);
      const name = String(f.get('name') || '').trim();
      if (!name) {
        err.textContent = 'Give the place a name.';
        err.hidden = false;
        form.querySelector('[name=name]').focus();
        return false;
      }
      const fields = {
        name,
        type: f.get('type'),
        address: String(f.get('address') || '').trim() || null,
        price_level: f.get('price_level') ? Number(f.get('price_level')) : null,
        wish_note: String(f.get('wish_note') || '').trim() || null,
        website_url: safeUrl(f.get('website_url')) || null,
        menu_url: safeUrl(f.get('menu_url')) || null,
        maps_url: String(f.get('maps_url') || '') || null,
        google_place_id: String(f.get('google_place_id') || '') || null,
        tips: String(f.get('tips') || '').trim() || null,
        google_rating: f.get('google_rating') ? Number(f.get('google_rating')) : null,
        google_rating_count: f.get('google_rating_count') ? Number(f.get('google_rating_count')) : null,
      };
      if (f.has('owner_id')) fields.owner_id = f.get('owner_id');
      else if (isNew) fields.owner_id = p.owner_id;
      let saved;
      try {
        saved = await state.be.savePlace(fields, place && place.id);
      } catch (e) {
        err.textContent = friendlyError(e);
        err.hidden = false;
        return false;
      }
      // If the menu search is still running, add the menu link when it finishes.
      if (!fields.menu_url && form.menuLookup && saved) {
        form.menuLookup.then(async url => {
          if (!url) return;
          try {
            await state.be.savePlace({ menu_url: url }, saved.id);
            await refresh();
            toast('Menu link found and added');
          } catch { /* the link can be added by hand */ }
        });
      }
      if (isNew) {
        state.listOwner = fields.owner_id;
        savePrefs();
      }
      await refresh();
      toast(isNew ? 'Place added' : 'Saved');
      return true;
    },
  });
  wireSegmented(sheet.el);
  wirePlaceSearch(sheet.el);
  const del = sheet.el.querySelector('[data-delete]');
  if (del) {
    del.addEventListener('click', async () => {
      const ok = await confirmAction(`Delete ${place.name}?`, 'Its visits, photos and ratings will be deleted too. This can\'t be undone.', 'Delete place');
      if (!ok) return;
      try {
        await state.be.deletePlace(place.id, filePathsForPlace(place.id));
        sheet.close();
        state.cameFromHome = false;
        location.hash = '#/';
        await refresh();
        toast('Place deleted');
      } catch (e) {
        toast(friendlyError(e), { error: true });
      }
    });
  }
}

function visitSheet(place) {
  const files = [];
  const body = `
    <form class="form" novalidate>
      <label class="field"><span>Date</span><input type="date" name="date" value="${today()}" required></label>
      ${ratingFields()}
      <div class="field"><span>Would you go again?</span>${segmented('again', [['', 'Not sure'], ['yes', 'Yes'], ['no', 'No']], '')}</div>
      <label class="field"><span>Notes <em>optional</em></span>
        <textarea name="notes" rows="4" placeholder="What did you have? How was it?"></textarea></label>
      <div class="field"><span>Photos</span>${photoPickerHtml()}</div>
      <p class="form-error" hidden></p>
    </form>`;
  const sheet = openSheet({
    title: 'Log a visit',
    body,
    doneLabel: 'Save',
    onDone: async el => {
      const form = el.querySelector('form');
      const err = form.querySelector('.form-error');
      const f = new FormData(form);
      const ratings = readRatings(form);
      const again = againValue(f.get('again'));
      const notes = String(f.get('notes') || '').trim();
      try {
        const visit = await state.be.createVisit(place.id, f.get('date') || today());
        if (ratings.food || ratings.atmosphere || ratings.service || again != null || notes) {
          await state.be.saveReview(visit.id, { ...ratings, would_go_again: again, notes: notes || null });
        }
        if (!place.done) await state.be.savePlace({ done: true }, place.id);
        await refresh();
        toast('Visit saved');
        if (files.length) setTimeout(() => uploadPhotos(place.id, visit.id, 'visit', files.slice()), 300);
        return true;
      } catch (e) {
        err.textContent = friendlyError(e);
        err.hidden = false;
        return false;
      }
    },
  });
  wireSegmented(sheet.el);
  wireRatings(sheet.el);
  wirePhotoPicker(sheet.el, files);
}

function reviewSheet(visitId) {
  const r = D().reviews.find(x => x.visit_id === visitId && x.author_id === state.user.id);
  const againStr = r && r.would_go_again === true ? 'yes' : r && r.would_go_again === false ? 'no' : '';
  const body = `
    <form class="form" novalidate>
      ${ratingFields(r || {})}
      <div class="field"><span>Would you go again?</span>${segmented('again', [['', 'Not sure'], ['yes', 'Yes'], ['no', 'No']], againStr)}</div>
      <label class="field"><span>Notes <em>optional</em></span>
        <textarea name="notes" rows="4" placeholder="What did you have? How was it?">${esc((r && r.notes) || '')}</textarea></label>
      <p class="form-error" hidden></p>
      ${r ? `<button type="button" class="btn danger-ghost block" data-delete>${icon('trash', 18)}<span>Delete my rating</span></button>` : ''}
    </form>`;
  const sheet = openSheet({
    title: r ? 'Edit your rating' : 'Your rating',
    body,
    doneLabel: 'Save',
    onDone: async el => {
      const form = el.querySelector('form');
      const err = form.querySelector('.form-error');
      const f = new FormData(form);
      const ratings = readRatings(form);
      const again = againValue(f.get('again'));
      const notes = String(f.get('notes') || '').trim();
      if (!r && !ratings.food && !ratings.atmosphere && !ratings.service && again == null && !notes) {
        err.textContent = 'Tap some stars or add a note first.';
        err.hidden = false;
        return false;
      }
      try {
        await state.be.saveReview(visitId, { ...ratings, would_go_again: again, notes: notes || null });
        await refresh();
        toast('Rating saved');
        return true;
      } catch (e) {
        err.textContent = friendlyError(e);
        err.hidden = false;
        return false;
      }
    },
  });
  wireSegmented(sheet.el);
  wireRatings(sheet.el);
  const del = sheet.el.querySelector('[data-delete]');
  if (del) {
    del.addEventListener('click', async () => {
      if (!(await confirmAction('Delete your rating?', 'Your stars and notes for this visit will be removed.', 'Delete rating'))) return;
      try {
        await state.be.deleteReview(r.id);
        sheet.close();
        await refresh();
        toast('Rating deleted');
      } catch (e) {
        toast(friendlyError(e), { error: true });
      }
    });
  }
}

function dateSheet(visit) {
  const sheet = openSheet({
    title: 'Change date',
    body: `<form class="form"><label class="field"><span>Date of visit</span><input type="date" name="date" value="${visit.visit_date}" required></label></form>`,
    doneLabel: 'Save',
    onDone: async el => {
      const date = new FormData(el.querySelector('form')).get('date');
      if (!date) return false;
      try {
        await state.be.updateVisit(visit.id, { visit_date: date });
        await refresh();
        toast('Date updated');
        return true;
      } catch (e) {
        toast(friendlyError(e), { error: true });
        return false;
      }
    },
  });
  return sheet;
}

function menuSheet(place) {
  const files = [];
  const existing = photosOf(place.id, 'menu');
  const removed = new Set();
  const isFood = place.type === 'restaurant';
  const body = `
    <form class="form" novalidate>
      <p class="hint">Tip: on Google, take a screenshot of the ${isFood ? 'menu' : 'page'} and add it below. Or copy the link and paste it here.</p>
      <label class="field"><span>Link <em>optional</em></span>
        <input type="url" name="menu_url" inputmode="url" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="Paste a link to the ${isFood ? 'menu' : 'website'}" value="${esc(place.menu_url || '')}"></label>
      ${existing.length ? `<div class="field"><span>Saved photos</span><div class="photo-picker existing">${existing.map(m => `
        <div class="ph prev" data-photo="${m.id}">${imgTag(m.thumb_path)}<button type="button" class="ph-remove" data-del-existing="${m.id}" aria-label="Remove photo">${icon('close', 14)}</button></div>`).join('')}</div></div>` : ''}
      <div class="field"><span>${existing.length ? 'Add more photos' : 'Photos or screenshots'}</span>${photoPickerHtml()}</div>
      <p class="form-error" hidden></p>
    </form>`;
  const sheet = openSheet({
    title: isFood ? 'Save menu' : 'Save info',
    body,
    doneLabel: 'Save',
    onDone: async el => {
      const form = el.querySelector('form');
      const err = form.querySelector('.form-error');
      const url = String(new FormData(form).get('menu_url') || '').trim();
      try {
        const newUrl = url ? safeUrl(url) : null;
        if (newUrl !== (place.menu_url || null)) await state.be.savePlace({ menu_url: newUrl }, place.id);
        for (const id of removed) {
          const ph = existing.find(x => x.id === id);
          if (ph) await state.be.deletePhoto(ph);
        }
        await refresh();
        if (files.length) setTimeout(() => uploadPhotos(place.id, null, 'menu', files.slice()), 300);
        else toast('Saved');
        return true;
      } catch (e) {
        err.textContent = friendlyError(e);
        err.hidden = false;
        return false;
      }
    },
  });
  wirePhotoPicker(sheet.el, files);
  sheet.el.querySelectorAll('[data-del-existing]').forEach(b => b.addEventListener('click', () => {
    removed.add(b.dataset.delExisting);
    b.closest('.ph').remove();
  }));
  hydrateImages(sheet.el);
}

function filtersSheet() {
  const body = `
    <div class="form">
      <div class="field"><span>Show</span>${segmented('status', [['all', 'All'], ['todo', 'To do'], ['done', 'Done']], state.status)}</div>
      <div class="field"><span>Sort by</span>
        <div class="option-list card">${SORTS.map(([k, l]) => `
          <button type="button" class="option${state.sort === k ? ' on' : ''}" data-sort="${k}"><span>${l}</span>${icon('check', 18)}</button>`).join('')}</div>
      </div>
      <button type="button" class="text-btn" data-reset>Reset</button>
    </div>`;
  const sheet = openSheet({ title: 'Sort and filter', body, cancelLabel: 'Done' });
  wireSegmented(sheet.el);
  sheet.el.querySelector('[data-seg="status"]').addEventListener('change', e => {
    state.status = e.currentTarget.querySelector('input').value;
    savePrefs();
    render();
  });
  sheet.el.querySelectorAll('[data-sort]').forEach(b => b.addEventListener('click', () => {
    state.sort = b.dataset.sort;
    sheet.el.querySelectorAll('[data-sort]').forEach(x => x.classList.toggle('on', x === b));
    savePrefs();
    render();
  }));
  sheet.el.querySelector('[data-reset]').addEventListener('click', () => {
    state.status = 'all';
    state.sort = 'default';
    state.type = 'all';
    savePrefs();
    render();
    sheet.close();
  });
}

function pickSheet() {
  const pool = D().places.filter(p => !p.done && (state.type === 'all' || p.type === state.type));
  if (!pool.length) {
    toast(state.type === 'all' ? 'Nothing left to pick. Add a few places first.' : `No ${TYPES[state.type].plural.toLowerCase()} left to pick.`);
    return;
  }
  let current = null;
  const sheet = openSheet({
    title: 'Pick for us',
    cancelLabel: 'Close',
    body: `<div class="pick"><div class="pick-card"></div>
      <div class="btn-row">
        <button type="button" class="btn secondary" data-again>${icon('dice', 18)}<span>Pick again</span></button>
        <button type="button" class="btn primary" data-open>Open</button>
      </div>
      <p class="hint center">Picking from ${state.type === 'all' ? 'everything' : TYPES[state.type].plural.toLowerCase()} not done yet, on both lists.</p></div>`,
  });
  const card = sheet.el.querySelector('.pick-card');
  const show = (p, final) => {
    const cover = coverPhoto(p);
    card.innerHTML = `
      <div class="pick-thumb t-${p.type}">${cover ? imgTag(cover.thumb_path) : icon(TYPES[p.type].icon, 36)}</div>
      <h3>${esc(p.name)}</h3>
      <p class="muted">${[TYPES[p.type].label, p.price_level ? price(p.price_level) : null, `${esc(possessive(nameOf(p.owner_id)))} list`].filter(Boolean).join(' · ')}</p>`;
    card.classList.toggle('rolling', !final);
    if (final) hydrateImages(card);
  };
  const roll = () => {
    const choices = pool.length > 1 && current ? pool.filter(p => p.id !== current.id) : pool;
    const final = choices[Math.floor(Math.random() * choices.length)];
    let n = 0;
    const steps = pool.length > 1 ? 9 : 0;
    const tick = () => {
      if (n < steps) {
        show(pool[Math.floor(Math.random() * pool.length)], false);
        n++;
        setTimeout(tick, 60 + n * 12);
      } else {
        current = final;
        show(final, true);
      }
    };
    tick();
  };
  sheet.el.querySelector('[data-again]').addEventListener('click', roll);
  sheet.el.querySelector('[data-open]').addEventListener('click', () => {
    if (!current) return;
    sheet.close();
    state.homeScroll = window.scrollY;
    state.cameFromHome = route().view === 'home';
    location.hash = `#/place/${current.id}`;
  });
  roll();
}

async function accountSheet() {
  const available = await faceIdAvailable();
  const enabled = faceIdEnabledFor(state.user.id);
  const n = (me() || {}).display_name || '';
  const needsHome = isIOS && !isStandalone();
  const body = `
    <div class="account">
      <div class="account-head">
        <span class="avatar lg">${esc(initial(n))}</span>
        <div><b>${esc(n)}</b><span class="muted small">${esc(state.user.email || '')}</span></div>
      </div>
      <div class="card list-card">
        <button type="button" class="list-row" data-rename>${icon('edit', 20)}<span>Change your name</span>${icon('forward', 16, 'chev')}</button>
        <label class="list-row">${icon('faceid', 20)}<span>Face ID</span>
          <input type="checkbox" class="switch" data-faceid ${enabled ? 'checked' : ''} ${available && !needsHome ? '' : 'disabled'}></label>
        ${isDemo ? `<button type="button" class="list-row" data-switch>${icon('user', 20)}<span>Switch to ${esc(otherName())} (demo)</span>${icon('forward', 16, 'chev')}</button>` : ''}
      </div>
      ${needsHome ? '<p class="hint">Face ID can be turned on once Wanderlist is added to your Home Screen. Open it from there and come back here.</p>'
        : !available ? '<p class="hint">Face ID isn\'t available on this device.</p>'
        : '<p class="hint">When Face ID is on, Wanderlist asks for it each time you open the app.</p>'}
      <button type="button" class="btn danger-ghost block" data-signout>${icon('logout', 18)}<span>Sign out</span></button>
    </div>`;
  const sheet = openSheet({ title: 'Account', body, cancelLabel: 'Done' });
  sheet.el.querySelector('[data-rename]').addEventListener('click', () => { sheet.close(); renameSheet(); });
  const fid = sheet.el.querySelector('[data-faceid]');
  fid.addEventListener('change', async () => {
    if (fid.checked) {
      const ok = await turnOnFaceId();
      fid.checked = ok;
    } else {
      disableFaceId();
      toast('Face ID is off');
    }
  });
  const sw = sheet.el.querySelector('[data-switch]');
  if (sw) {
    sw.addEventListener('click', async () => {
      state.user = state.be.switchUser();
      state.listOwner = state.user.id;
      sheet.close();
      await refresh();
      toast(`You're now ${nameOf(state.user.id)}`);
    });
  }
  sheet.el.querySelector('[data-signout]').addEventListener('click', async () => {
    if (!(await confirmAction('Sign out?', 'You\'ll need your email and password to sign in again.', 'Sign out'))) return;
    sheet.close();
    await signOut();
  });
}

function renameSheet() {
  const sheet = openSheet({
    title: 'Your name',
    body: `<form class="form"><label class="field"><span>Name</span><input name="name" maxlength="40" value="${esc((me() || {}).display_name || '')}" required></label><p class="form-error" hidden></p></form>`,
    doneLabel: 'Save',
    onDone: async el => {
      const name = String(new FormData(el.querySelector('form')).get('name') || '').trim();
      if (!name) return false;
      try {
        await state.be.renameProfile(name);
        await refresh();
        toast('Name updated');
        return true;
      } catch (e) {
        toast(friendlyError(e), { error: true });
        return false;
      }
    },
  });
  return sheet;
}

async function signOut() {
  try { await state.be.signOut(); } catch (e) { console.warn(e); }
  disableFaceId();
  localStorage.removeItem(CACHE_KEY);
  state.user = null;
  state.loaded = false;
  state.locked = false;
  state.data = EMPTY();
  state.urls = {};
  closeAllOverlays();
  if (isDemo) {
    location.href = location.pathname;
    return;
  }
  history.replaceState(null, '', location.pathname);
  render();
}

// ---------------------------------------------------------------- photo viewer

function photoViewer(photos, index, place) {
  const wrap = document.createElement('div');
  wrap.className = 'viewer';
  wrap.setAttribute('role', 'dialog');
  wrap.setAttribute('aria-modal', 'true');
  wrap.innerHTML = `
    <div class="viewer-bar">
      <button class="nav-btn" data-x aria-label="Close">${icon('close')}</button>
      <span class="viewer-count"></span>
      <div class="viewer-actions">
        ${photos[0] && photos[0].kind === 'visit' ? `<button class="nav-btn" data-cover aria-label="Use as cover photo">${icon('cover')}</button>` : ''}
        <button class="nav-btn" data-del aria-label="Delete photo">${icon('trash')}</button>
      </div>
    </div>
    <div class="viewer-track">${photos.map(ph => `
      <div class="viewer-slide"><img data-path="${esc(ph.path)}" src="${esc(state.urls[ph.path] || state.urls[ph.thumb_path] || '')}" alt=""></div>`).join('')}</div>`;
  document.body.appendChild(wrap);
  document.body.classList.add('no-scroll');
  const track = wrap.querySelector('.viewer-track');
  const count = wrap.querySelector('.viewer-count');
  let i = index;
  const setCount = () => { count.textContent = photos.length > 1 ? `${i + 1} of ${photos.length}` : ''; };
  requestAnimationFrame(() => {
    track.scrollLeft = index * track.clientWidth;
    wrap.classList.add('open');
  });
  setCount();
  track.addEventListener('scroll', () => {
    const n = Math.round(track.scrollLeft / track.clientWidth);
    if (n !== i) { i = n; setCount(); }
  }, { passive: true });
  hydrateImages(wrap);
  const close = () => {
    wrap.classList.remove('open');
    setTimeout(() => {
      wrap.remove();
      if (!document.querySelector('.sheet-backdrop, .viewer')) document.body.classList.remove('no-scroll');
    }, 200);
  };
  wrap.close = close;
  wrap.querySelector('[data-x]').addEventListener('click', close);
  const coverBtn = wrap.querySelector('[data-cover]');
  if (coverBtn) {
    coverBtn.addEventListener('click', async () => {
      try {
        await state.be.savePlace({ cover_path: photos[i].path }, place.id);
        toast('Cover photo updated');
        refresh();
      } catch (e) {
        toast(friendlyError(e), { error: true });
      }
    });
  }
  wrap.querySelector('[data-del]').addEventListener('click', async () => {
    if (!(await confirmAction('Delete this photo?', 'This can\'t be undone.', 'Delete photo'))) return;
    const ph = photos[i];
    try {
      await state.be.deletePhoto(ph);
      if (place.cover_path === ph.path) await state.be.savePlace({ cover_path: null }, place.id);
      close();
      await refresh();
      toast('Photo deleted');
    } catch (e) {
      toast(friendlyError(e), { error: true });
    }
  });
}

// ---------------------------------------------------------------- actions

const actions = {
  open(el) {
    state.homeScroll = window.scrollY;
    state.cameFromHome = true;
    location.hash = `#/place/${el.dataset.id}`;
  },
  back() {
    if (state.cameFromHome) {
      state.cameFromHome = false;
      history.back();
    } else {
      location.hash = '#/';
    }
  },
  owner(el) {
    state.listOwner = el.dataset.id;
    state.query = '';
    const s = app.querySelector('#search');
    if (s) s.value = '';
    savePrefs();
    updateHome();
  },
  type(el) {
    state.type = el.dataset.type;
    savePrefs();
    updateHome();
  },
  filters: () => filtersSheet(),
  pick: () => pickSheet(),
  add: () => placeSheet(null),
  account: () => accountSheet(),
  'dismiss-hint'() {
    localStorage.setItem('wl.hint', '1');
    updateHome();
  },
  async 'toggle-done'(el) {
    const p = placeById(el.dataset.id);
    if (!p) return;
    const val = !p.done;
    p.done = val;
    p.updated_by = state.user.id;
    p.updated_at = new Date().toISOString();
    render();
    try {
      await state.be.savePlace({ done: val }, p.id);
      toast(val ? 'Marked as done' : 'Back on the list');
      refresh();
    } catch (e) {
      p.done = !val;
      render();
      toast(friendlyError(e), { error: true });
    }
  },
  async 'me-too'(el) {
    const p = placeById(el.dataset.id);
    if (!p) return;
    const val = !p.me_too;
    p.me_too = val;
    render();
    try {
      await state.be.savePlace({ me_too: val }, p.id);
      toast(val ? 'Noted: you want to go too' : 'Removed your "me too"');
      refresh();
    } catch (e) {
      p.me_too = !val;
      render();
      toast(friendlyError(e), { error: true });
    }
  },
  'edit-place'(el) {
    placeSheet(placeById(el.dataset.id));
  },
  maps(el) {
    const p = placeById(el.dataset.id);
    actionSheet({
      title: p.name,
      message: p.address || 'No address saved. Maps will search by name.',
      actions: [
        { label: 'Open in Apple Maps', href: appleMapsUrl(p) },
        { label: 'Open in Google Maps', href: googleMapsUrl(p) },
      ],
    });
  },
  async 'refresh-tips'(el) {
    const p = placeById(el.dataset.id);
    if (!p || !p.google_place_id) return;
    toast('Checking Google reviews…', { sticky: true });
    try {
      const d = await placeDetails(p.google_place_id);
      await state.be.savePlace({ tips: d.tips, google_rating: d.rating, google_rating_count: d.ratingCount }, p.id);
      await refresh();
      toast(d.tips ? 'Updated from Google reviews' : 'Nothing new stood out in the reviews');
    } catch (e) {
      toast(friendlyError(e), { error: true });
    }
  },
  'save-menu'(el) {
    menuSheet(placeById(el.dataset.id));
  },
  'view-menu'(el) {
    const p = placeById(el.dataset.id);
    photoViewer(photosOf(p.id, 'menu'), Number(el.dataset.index), p);
  },
  'log-visit'(el) {
    visitSheet(placeById(el.dataset.id));
  },
  review(el) {
    reviewSheet(el.dataset.visit);
  },
  'view-photo'(el) {
    const v = D().visits.find(x => x.id === el.dataset.visit);
    photoViewer(visitPhotos(v.id), Number(el.dataset.index), placeById(v.place_id));
  },
  async 'add-photos'(el) {
    const v = D().visits.find(x => x.id === el.dataset.visit);
    const picked = await pickFiles();
    if (!picked.length) return;
    uploadPhotos(v.place_id, v.id, 'visit', picked.map(f => ({ file: f, url: URL.createObjectURL(f) })));
  },
  async 'visit-menu'(el) {
    const v = D().visits.find(x => x.id === el.dataset.id);
    const i = await actionSheet({
      title: `Visit on ${fmtDate(v.visit_date)}`,
      actions: [{ label: 'Change date' }, { label: 'Delete visit', destructive: true }],
    });
    if (i === 0) dateSheet(v);
    if (i === 1) {
      const ok = await confirmAction('Delete this visit?', 'Its photos and both of your ratings will be deleted too.', 'Delete visit');
      if (!ok) return;
      try {
        await state.be.deleteVisit(v.id, filePathsForVisit(v.id));
        await refresh();
        toast('Visit deleted');
      } catch (e) {
        toast(friendlyError(e), { error: true });
      }
    }
  },
  async unlock() {
    try {
      if (await unlockWithFaceId()) {
        state.locked = false;
        render();
        if (Date.now() - state.lastLoad > 20000) refresh();
      }
    } catch (e) {
      console.warn(e);
      toast("Face ID didn't work. Try again.", { error: true });
    }
  },
  async 'password-instead'() {
    await signOut();
  },
  async 'sign-out'() {
    await signOut();
  },
};

app.addEventListener('click', e => {
  const el = e.target.closest('[data-action]');
  if (!el || !app.contains(el)) return;
  const fn = actions[el.dataset.action];
  if (!fn) return;
  if (el.tagName !== 'A') e.preventDefault();
  fn(el, e);
});

app.addEventListener('keydown', e => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[role=button][data-action]')) {
    e.preventDefault();
    e.target.click();
  }
});

document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  const top = [...document.querySelectorAll('.sheet-backdrop, .viewer')].pop();
  if (top && top.close) top.close();
});

window.addEventListener('hashchange', () => {
  closeAllOverlays();
  render();
});

// ---------------------------------------------------------------- pull to refresh

function wirePullToRefresh() {
  let startY = null;
  let ready = false;
  window.addEventListener('touchstart', e => {
    if (app.dataset.view !== 'home' || window.scrollY > 0 || document.body.classList.contains('no-scroll')) {
      startY = null;
      return;
    }
    startY = e.touches[0].clientY;
  }, { passive: true });
  window.addEventListener('touchmove', e => {
    if (startY == null) return;
    const dy = e.touches[0].clientY - startY;
    const ptr = app.querySelector('.ptr');
    if (!ptr) return;
    ready = dy > 80;
    ptr.style.height = `${Math.min(Math.max(dy, 0) * 0.45, 56)}px`;
    ptr.classList.toggle('ready', ready);
  }, { passive: true });
  window.addEventListener('touchend', async () => {
    if (startY == null) return;
    startY = null;
    const ptr = app.querySelector('.ptr');
    if (ready && ptr) {
      ptr.classList.add('loading');
      ptr.style.height = '48px';
      await refresh({ quiet: false });
    }
    const p2 = app.querySelector('.ptr');
    if (p2) {
      p2.classList.remove('loading', 'ready');
      p2.style.height = '0';
    }
    ready = false;
  });
}

// ---------------------------------------------------------------- start

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    state.hiddenAt = Date.now();
    return;
  }
  if (!state.user) return;
  if (!isDemo && faceIdEnabledFor(state.user.id) && state.hiddenAt
      && Date.now() - state.hiddenAt > RELOCK_AFTER_MINUTES * 60000) {
    state.locked = true;
    closeAllOverlays();
    render();
    return;
  }
  if (!state.locked && Date.now() - state.lastLoad > 20000) refresh();
});

async function init() {
  render();
  if ('serviceWorker' in navigator && !isDemo) {
    navigator.serviceWorker.register('sw.js').catch(e => console.warn('Service worker', e));
  }
  try {
    state.be = await createBackend();
  } catch (e) {
    console.error(e);
    app.dataset.view = 'error';
    app.innerHTML = `
      <main class="center-screen">
        <img class="app-logo" src="icons/icon.svg" alt="" width="88" height="88">
        <h1>Can't connect</h1>
        <p class="muted">Check your internet connection and try again.</p>
        <button class="btn primary" onclick="location.reload()">Try again</button>
      </main>`;
    return;
  }
  loadPrefs();
  try { state.user = await state.be.getUser(); } catch { state.user = null; }
  if (state.user) {
    loadCache();
    if (!isDemo && faceIdEnabledFor(state.user.id)) state.locked = true;
  }
  state.be.onAuthChange(user => {
    if (!user && state.user && !isDemo) {
      state.user = null;
      state.loaded = false;
      state.data = EMPTY();
      closeAllOverlays();
      render();
    }
  });
  state.ready = true;
  render();
  if (state.user) refresh({ quiet: state.loaded });
  wirePullToRefresh();
}

init();
