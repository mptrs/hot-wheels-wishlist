// Hot Wheels Wishlist — static app for GitHub Pages.
// Everyone can view. Only someone with a GitHub token that can write to the repo can edit;
// edits are saved as commits, so every device sees the same lists:
//   data/collection.json  the 2026 wishlist: what I'm still looking for
//   data/owned.json       my collection, any year (a wishlist car moves here once I find it)

const REPO = { owner: 'mptrs', repo: 'hot-wheels-wishlist', branch: 'main', path: 'data/collection.json' };
const YEAR = 2026;
const CATALOG_YEARS = [2027, 2026, 2025, 2024, 2023, 2022, 2021, 2020]; // data/catalog-<year>.json
const OWNED_PATH = 'data/owned.json';
const API = `https://api.github.com/repos/${REPO.owner}/${REPO.repo}`;
const LS = { token: 'hw.token', cache: 'hw.collection', owned: 'hw.owned', shopCompact: 'hw.shopCompact', collSort: 'hw.collSort' };

// Storage can be full, blocked or damaged; the app must keep working without it.
const store = {
  get(key) { try { return localStorage.getItem(key); } catch (e) { return null; } },
  set(key, value) { try { localStorage.setItem(key, value); return true; } catch (e) { return false; } },
  remove(key) { try { localStorage.removeItem(key); } catch (e) { /* nothing to remove */ } },
  list(key) {
    try {
      const v = JSON.parse(this.get(key));
      return Array.isArray(v?.items) ? { items: v.items, pending: Array.isArray(v.pending) ? v.pending : [] } : null;
    } catch (e) { return null; }
  }
};

const $ = sel => document.querySelector(sel);
const state = {
  catalog: [], byId: new Map(),
  items: [],            // [{id, wish}] wish=false: bonus TH/STH, only listed in case I find one
  token: store.get(LS.token) || '',
  canEdit: false,
  view: 'wish', query: '',
  pending: [],          // edits not yet saved: {op:'add'|'remove'|'wish', id, wish}
  saving: false, timer: null, rev: 0, fails: 0,
  shop: { open: false, tab: 'wish', compact: store.get(LS.shopCompact) === '1' },
  // Collection: every catalog car by "year/id", loaded per year when needed.
  cars: new Map(), years: {},
  coll: { open: false, year: null, query: '', sort: store.get(LS.collSort) || 'series', addYear: 2025 }
};
// My collection: [{key, year, id, added, list?}] (list: 'wish'|'bonus' when it came off the wishlist) or, for cars older than the catalogs,
// [{key, year, name, series, manual: true, added}].
const owned = { items: [], pending: [], saving: false, timer: null, rev: 0, fails: 0 };

const CAR_SVG = '<svg width="42" height="20" viewBox="0 0 64 30" fill="none" aria-hidden="true"><path d="M4 22c0-4 2-6 6-7l8-6c2-2 5-3 8-3h10c3 0 6 1 8 3l6 6c5 0 9 2 10 6v2H4z" fill="#8A8880"></path><circle cx="16" cy="23" r="5" fill="#fff" stroke="#5F5E58" stroke-width="3"></circle><circle cx="48" cy="23" r="5" fill="#fff" stroke="#5F5E58" stroke-width="3"></circle></svg>';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Row badge: just the real mark (silver TH circle, gold "TH" for STH). Detail sheets add the name.
const typeBadge = (t, withName = false) => withName
  ? `<span class="badge ${t} named"><img src="img/${t.toLowerCase()}.svg" alt="">${typeLabel(t)}</span>`
  : `<span class="badge ${t}" title="${typeLabel(t)}"><img src="img/${t.toLowerCase()}.svg" alt="${typeLabel(t)}"></span>`;
const STH_HINT = '<span class="sth-hint" title="Also comes as a Super Treasure Hunt"><img src="img/sth.svg" alt="Also comes as a Super Treasure Hunt"></span>';
const typeLabel = t => t === 'STH' ? 'Super Treasure Hunt' : t === 'TH' ? 'Treasure Hunt' : '';
const photo = car => car?.image
  ? `<img src="${esc(car.image)}" alt="" loading="lazy" referrerpolicy="no-referrer" data-photo>`
  : CAR_SVG;
// A photo that doesn't load becomes a drawing. (error events don't bubble, so catch them on the way down.)
document.addEventListener('error', e => {
  const img = e.target;
  if (!(img instanceof HTMLImageElement) || !img.hasAttribute('data-photo')) return;
  if (navigator.onLine) navigator.serviceWorker?.controller?.postMessage({ type: 'forget-photos', urls: [img.src] });
  img.outerHTML = CAR_SVG;
}, true);

// toast('Saved') or toast('Moved', { label: 'Undo', run: fn }) for a message with one action.
function toast(msg, action) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.toggle('has-action', !!action);
  if (action) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = action.label;
    b.addEventListener('click', () => { hide(); action.run(); }, { once: true });
    t.append(b);
  }
  t.classList.add('show');
  const hide = () => { clearTimeout(toast.timer); t.classList.remove('show'); };
  clearTimeout(toast.timer);
  toast.timer = setTimeout(hide, action ? 5000 : 2600);
}

// ---------- GitHub ----------
function ghHeaders(extra = {}) {
  const h = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2026-03-10' };
  if (state.token) h.Authorization = `Bearer ${state.token}`;
  Object.assign(h, extra);
  if (!h.Authorization) delete h.Authorization;
  return h;
}
const b64decode = b64 => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\n/g, '')), c => c.charCodeAt(0)));
const b64encode = str => {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  bytes.forEach(b => { bin += String.fromCharCode(b); });
  return btoa(bin);
};

const ghFetch = (url, opts = {}) => fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(15000), ...opts });

async function fetchRemoteFile(path) {
  const url = `${API}/contents/${path}?ref=${REPO.branch}&t=${Date.now()}`;
  let res = await ghFetch(url, { headers: ghHeaders() });
  // An expired token must not stop reading: the lists are public.
  if (res.status === 401 && state.token) res = await ghFetch(url, { headers: ghHeaders({ Authorization: undefined }) });
  if (res.status === 404) return { data: { version: 1, items: [] }, sha: null };
  if (!res.ok) throw httpError(res);
  const file = await res.json();
  const data = JSON.parse(b64decode(file.content));
  // Never build on (and then overwrite) a file that isn't what we expect.
  if (!Array.isArray(data?.items)) throw new Error(`${path} has no items`);
  return { data, sha: file.sha };
}
const httpError = res => Object.assign(new Error(`GitHub ${res.status}`), { status: res.status });

function putFile(path, data, sha, message) {
  const body = JSON.stringify({ ...data, version: 1 }, null, 1) + '\n';
  return ghFetch(`${API}/contents/${path}`, {
    method: 'PUT',
    headers: ghHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ message, content: b64encode(body), branch: REPO.branch, ...(sha ? { sha } : {}) })
  });
}

// Sets canEdit. When GitHub gives no clear answer, a token that worked before (only those are stored)
// keeps its rights, so "Got it!" also works in a shop without signal; it is saved later.
async function checkAccess() {
  const token = state.token;
  if (!token) { state.canEdit = false; return { ok: false, reason: 'No token' }; }
  const unsure = reason => { state.canEdit = token === store.get(LS.token); return { ok: false, unsure: true, reason }; };
  try {
    const res = await ghFetch(API, { headers: ghHeaders() });
    if (state.token !== token) return { ok: false, unsure: true, reason: 'Token changed' };
    if (res.status === 401) { state.canEdit = false; return { ok: false, expired: true, reason: 'This token is not valid (expired or mistyped).' }; }
    if (!res.ok) return unsure(`GitHub answered ${res.status}. Does the token have access to ${REPO.owner}/${REPO.repo}?`);
    const repo = await res.json();
    state.canEdit = !!repo.permissions?.push;
    return state.canEdit ? { ok: true } : { ok: false, reason: 'The token can read but not write. Give it "Contents: Read and write" on this repo.' };
  } catch (e) {
    return unsure('Could not reach GitHub. Check your connection.');
  }
}

// TH and STH are bonus cars unless I put them on the wishlist on purpose.
const defaultWish = id => !state.byId.get(id)?.type;
// `owned` is from before found cars moved to the collection; drop it.
const withWish = ({ owned: _, ...i }) => ({ ...i, wish: i.wish ?? defaultWish(i.id) });

function applyOps(items, ops) {
  let list = items.map(withWish);
  for (const o of ops) {
    if (o.op === 'add' && !list.some(i => i.id === o.id)) list.push({ id: o.id, wish: o.wish ?? defaultWish(o.id) });
    if (o.op === 'remove') list = list.filter(i => i.id !== o.id);
    if (o.op === 'wish') list.forEach(i => { if (i.id === o.id) i.wish = o.wish; });
  }
  return list;
}

// ---------- Saving ----------
// Both lists save the same way: edits wait in `pending` and are replayed on the latest version on GitHub.
const wishSync = {
  s: state, path: REPO.path, name: 'Wishlist',
  apply: (items, ops) => applyOps(items, ops), describe: o => describeOp(o), cache: () => cacheLocal()
};
const ownedSync = {
  s: owned, path: OWNED_PATH, name: 'Collection',
  apply: (items, ops) => applyOwnedOps(items, ops), describe: o => describeOwnedOp(o), cache: () => cacheOwned()
};

function enqueue(list, op) {
  const { s } = list;
  s.pending.push(op);
  s.items = list.apply(s.items, [op]);
  list.cache();
  render();
  saveSoon(list, 900);
}
const queue = op => enqueue(wishSync, op);

function saveSoon(list, delay) {
  clearTimeout(list.s.timer);
  list.s.timer = setTimeout(() => save(list), delay);
}

// One commit at a time: two at once on the same branch make GitHub refuse one of them.
let commits = Promise.resolve();
function save(list) {
  const { s } = list;
  clearTimeout(s.timer);
  s.timer = null;
  if (s.saving || !s.pending.length || !state.canEdit) return;
  s.saving = true;
  commits = commits.then(() => saveNow(list));
}

async function saveNow(list) {
  const { s } = list;
  const ops = s.pending.slice();
  let delay = 900;
  try {
    const items = await commitOps(list, ops);
    s.pending = s.pending.slice(ops.length);
    s.items = list.apply(items, s.pending);
    s.rev++;
    s.fails = 0;
    list.cache();
  } catch (e) {
    s.fails++;
    delay = Math.min(8000 * 2 ** (s.fails - 1), 300000);
    if (e.status === 401) {
      state.canEdit = false;
      toast('Your GitHub token has expired. Sign in again to save your changes.');
    } else if (s.fails === 1) toast('Not saved yet. Will retry.');
  } finally {
    s.saving = false;
    if (s.pending.length && !s.timer && state.canEdit) saveSoon(list, delay);
    render();
  }
}

// Always build on the latest version, so edits from another device are kept.
async function commitOps(list, ops) {
  for (let attempt = 0; ; attempt++) {
    const remote = await fetchRemoteFile(list.path);
    const items = list.apply(remote.data.items, ops);
    // Added and undone again: nothing to commit.
    if (JSON.stringify(items) === JSON.stringify(list.apply(remote.data.items, []))) return items;
    const summary = ops.length === 1 ? list.describe(ops[0]) : `${ops.length} changes`;
    const res = await putFile(list.path, { ...remote.data, items }, remote.sha, `${list.name}: ${summary}`);
    if (res.ok) return items;
    if (![409, 422].includes(res.status) || attempt >= 3) throw httpError(res);
    await new Promise(r => setTimeout(r, 400 * (attempt + 1)));
  }
}

async function refresh(list) {
  const { s } = list;
  const rev = s.rev;
  try {
    const remote = await fetchRemoteFile(list.path);
    // Skip an answer from before our own save, and don't empty the list when the file can't be found.
    if (s.saving || s.rev !== rev || !remote.sha) return;
    s.items = list.apply(remote.data.items, s.pending);
    list.cache();
  } catch (e) { /* offline or rate-limited: keep what we have */ }
}

// Get the latest lists and send what is still waiting: at the start, back online, or back in the app.
let syncing = null;
function syncAll() {
  syncing ??= (async () => {
    const [access] = await Promise.all([checkAccess(), refresh(wishSync), refresh(ownedSync)]);
    render();
    if (access.expired) toast('Your GitHub token has expired. Sign in again to edit.');
    save(wishSync);
    save(ownedSync);
  })().finally(() => { syncing = null; });
  return syncing;
}

function describeOp(o) {
  const car = state.byId.get(o.id);
  const label = car ? `#${car.num} ${car.name}` : o.id;
  if (o.op === 'wish') return `${o.wish ? 'wishlist' : 'bonus'} ${label}`;
  return `${o.op} ${label}`;
}

function cacheLocal() {
  store.set(LS.cache, JSON.stringify({ items: state.items, pending: state.pending }));
}

// ---------- Rendering ----------
// A normal car whose number also comes as an STH gets a reminder to look out for it,
// unless that STH is on the wishlist itself (it then shows up there) or already found.
function sthReminder(car) {
  if (car.type) return null;
  const sth = state.catalog.find(c => c.type === 'STH' && c.num === car.num);
  if (!sth) return null;
  const item = state.items.find(i => i.id === sth.id);
  return item?.wish || inCollection(carKey(YEAR, sth.id)) ? null : sth;
}

function visibleCars() {
  const q = state.query.trim().toLowerCase().replace(/^#/, '');
  const qNum = /^\d+$/.test(q) ? q.padStart(3, '0') : null;
  return state.items
    .map(i => ({ ...state.byId.get(i.id), wish: i.wish }))
    .filter(c => c.id)
    .filter(c => state.view === 'all' || (state.view === 'wish' ? c.wish : !c.wish))
    .filter(c => !q || (qNum ? c.num === qNum || c.num.startsWith(q) : `${c.num} ${c.name} ${c.series} ${c.id}`.toLowerCase().includes(q)))
    .sort((a, b) => a.num.localeCompare(b.num) || a.id.localeCompare(b.id));
}

function render() {
  // Progress: wishlist cars I found (now in the collection) against those plus what is still on the list.
  const found = list => owned.items.filter(o => o.year === YEAR && o.list === list).length;
  const toGo = state.items.filter(i => state.byId.has(i.id) && i.wish).length;
  const gotCount = found('wish');
  const total = gotCount + toGo;
  $('#ownedCount').textContent = gotCount;
  $('#totalCount').textContent = total;
  $('#bar').style.width = total ? `${Math.round(gotCount / total * 100)}%` : '0';
  const bonusFound = found('bonus');
  $('#bonusCount').textContent = bonusFound ? `+${bonusFound} bonus` : '';
  $('#addBtn').hidden = !state.canEdit;
  $('#settingsBtn').classList.toggle('on', state.canEdit);

  const cars = visibleCars();
  $('#empty').hidden = cars.length > 0;
  $('#list').innerHTML = cars.map(c => {
    return `<li class="row">
      <button type="button" class="row-main" data-open="${esc(c.id)}" aria-label="Details for #${esc(c.num)} ${esc(c.name)}">
        <span class="num">${esc(c.num)}</span>
        <span class="thumb">${photo(c)}</span>
        <span class="info"><span class="name">${esc(c.name)}</span><span class="meta">${esc(c.series)} · ${esc(c.sn)}</span></span>
        ${c.type ? typeBadge(c.type) : ''}
        ${sthReminder(c) ? STH_HINT : ''}
      </button>
    </li>`;
  }).join('');

  renderShop();
  renderColl();

  const notice = $('#notice');
  const waiting = state.pending.length + owned.pending.length;
  notice.hidden = !waiting;
  notice.textContent = !waiting ? '' : !state.canEdit ? 'Some changes are not saved yet. Sign in to save them.'
    : !navigator.onLine || state.fails || owned.fails ? 'Changes are kept on this device until GitHub can be reached.' : 'Saving…';
}

// ---------- Sheets ----------
// Every popup is a bottom sheet: slides up, closes by tapping outside, Esc, the X, or a swipe down.
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
function closeDialog(d) {
  if (!d.open || d.classList.contains('closing')) return;
  if (reduceMotion.matches) { d.close(); return; }
  d.classList.add('closing');
  let done = false;
  const settle = () => { done = true; d.classList.remove('closing'); d.style.transform = ''; };
  const finish = () => { if (done) return; settle(); d.close(); };
  d.keepOpen = settle; // reopened while sliding away
  d.addEventListener('animationend', finish, { once: true });
  setTimeout(finish, 320); // in case the animation never runs (background tab)
}
function setupDialog(d) {
  d.addEventListener('cancel', e => { e.preventDefault(); closeDialog(d); });
  d.addEventListener('click', e => { if (e.target === d) closeDialog(d); });
  // Swipe down on the grabber or header to dismiss.
  const handle = d.querySelectorAll('.grabber, .sheet-head');
  let startY = null, dy = 0;
  handle.forEach(h => h.addEventListener('pointerdown', e => {
    if (e.target.closest('button')) return;
    startY = e.clientY; dy = 0; d.style.transition = 'none'; h.setPointerCapture(e.pointerId);
  }));
  handle.forEach(h => h.addEventListener('pointermove', e => {
    if (startY === null) return;
    dy = Math.max(0, e.clientY - startY);
    d.style.transform = `translateY(${dy}px)`;
  }));
  const end = () => {
    if (startY === null) return;
    startY = null; d.style.transition = '';
    if (dy > 90) closeDialog(d); else d.style.transform = '';
  };
  handle.forEach(h => { h.addEventListener('pointerup', end); h.addEventListener('pointercancel', end); });
}

const sheet = $('#sheet');
setupDialog(sheet);
function openSheet(title, html) {
  $('#sheetTitle').textContent = title;
  $('#sheetBody').innerHTML = html;
  if (sheet.classList.contains('closing')) sheet.keepOpen();
  if (!sheet.open) sheet.showModal();
}
$('#sheetClose').addEventListener('click', () => closeDialog(sheet));

// Replacement for confirm(): resolves true or false.
const confirmSheet = $('#confirm');
setupDialog(confirmSheet);
function ask({ title, text = '', ok = 'OK', danger = false }) {
  $('#confirmTitle').textContent = title;
  $('#confirmText').textContent = text;
  $('#confirmText').hidden = !text;
  const okBtn = $('#confirmOk');
  okBtn.textContent = ok;
  okBtn.className = `btn ${danger ? 'danger-solid' : ''}`;
  confirmSheet.showModal();
  return new Promise(resolve => {
    const onClick = e => {
      const b = e.target.closest('[data-answer]');
      if (!b) return;
      finish(b.dataset.answer === 'yes');
      closeDialog(confirmSheet);
    };
    const finish = v => { confirmSheet.removeEventListener('click', onClick); confirmSheet.removeEventListener('close', onClose); resolve(v); };
    const onClose = () => finish(false);
    confirmSheet.addEventListener('click', onClick);
    confirmSheet.addEventListener('close', onClose);
  });
}

function openDetail(id) {
  const car = state.byId.get(id);
  const item = state.items.find(i => i.id === id);
  if (!car) return;
  // Found cars live in the collection: show them the way the collection does.
  if (inCollection(carKey(YEAR, id))) return openCollDetail(carKey(YEAR, id));
  const wiki = car.wiki ? `https://hotwheels.fandom.com/wiki/${encodeURIComponent(car.wiki.replace(/ /g, '_'))}` : null;
  openSheet(`#${car.num}`, `
    <div class="detail-photo">${photo(car)}</div>
    <div class="detail-title">
      <span class="num">${esc(car.num)}</span>
      ${car.type ? typeBadge(car.type, true) : ''}
    </div>
    <div class="name" style="font-size:20px;white-space:normal">${esc(car.name)}</div>
    <dl class="facts">
      <dt>Series</dt><dd>${esc(car.series)} · ${esc(car.sn)}</dd>
      <dt>Collection #</dt><dd>${esc(car.num)}/250</dd>
      <dt>Toy #</dt><dd>${esc(car.id)}</dd>
      ${sthReminder(car) ? `<dt>Look out</dt><dd class="sth-line">${STH_HINT}#${esc(car.num)} also comes as a Super Treasure Hunt</dd>` : ''}
      ${car.tags.length ? `<dt>Notes</dt><dd>${esc(car.tags.join(', '))}</dd>` : ''}
      <dt>List</dt><dd>${!item ? 'Not on your list' : item.wish ? 'Wishlist' : 'Bonus (in case I find it)'}</dd>
    </dl>
    <div class="actions">
      ${state.canEdit ? `<button type="button" class="btn" data-got="${esc(id)}">Got it!</button>` : ''}
      ${wiki ? `<a class="btn light" href="${esc(wiki)}" target="_blank" rel="noopener">Wiki page</a>` : ''}
    </div>
    ${state.canEdit && item && car.type ? `<button type="button" class="btn light" data-wish="${esc(id)}">${item.wish ? 'Move to bonus' : 'Put on wishlist'}</button>` : ''}
    ${state.canEdit && !item ? `<button type="button" class="btn light" data-sheet-add="${esc(id)}">Add to my list</button>` : ''}
    ${state.canEdit && item ? `<button type="button" class="btn danger" data-remove="${esc(id)}">Remove from list</button>` : ''}
  `);
}

function openAdd() {
  openSheet('Add by number', `
    <div class="field">
      <label for="addNum">${YEAR} collection number</label>
      <div class="big-num"><span>#</span><input id="addNum" inputmode="numeric" pattern="[0-9]*" maxlength="3" autocomplete="off" placeholder="116"><small>/ 250</small></div>
      <p class="hint">Model, series, TH/STH and photo are looked up for you.</p>
    </div>
    <div id="addResults" style="display:flex;flex-direction:column;gap:10px"></div>
  `);
  const input = $('#addNum');
  input.addEventListener('input', () => renderAddResults(input.value));
  setTimeout(() => input.focus(), 50);
}

function renderAddResults(value) {
  const digits = value.replace(/\D/g, '');
  const box = $('#addResults');
  if (!digits) { box.innerHTML = ''; return; }
  const num = digits.padStart(3, '0');
  const hits = state.catalog.filter(c => c.num === num);
  if (!hits.length) {
    box.innerHTML = `<div class="status-line">No ${YEAR} car with #${esc(digits)}. Check the number on the back of the card.</div>`;
    return;
  }
  box.innerHTML = (hits.length > 1 ? `<p class="hint">${hits.length} versions with this number. Pick the one you want.</p>` : '') +
    hits.map(c => {
      const have = inCollection(carKey(YEAR, c.id));
      const onList = have || state.items.some(i => i.id === c.id);
      return `<div class="variant">
        <span class="thumb">${photo(c)}</span>
        <span class="info">
          <span class="name" style="white-space:normal">${esc(c.name)}</span>
          <span class="meta">${esc(c.series)} · ${esc(c.sn)}</span>
          ${c.type ? `<span>${typeBadge(c.type, true)}</span>` : ''}
        </span>
        <button type="button" class="btn small" data-add="${esc(c.id)}" ${onList ? 'disabled' : ''}>${have ? 'Have it' : onList ? 'On list' : 'Add'}</button>
      </div>`;
    }).join('');
}

const SETUP_URL = `https://github.com/settings/personal-access-tokens/new`;
async function openSettings() {
  openSheet('Owner sign-in', `
    ${state.canEdit
      ? `<div class="status-line ok">Editing is on for this device.</div>`
      : `<p class="hint" style="font-size:14px">Anyone can view this list. To tick cars off, sign in once per device with a GitHub token that can write to <strong>${REPO.owner}/${REPO.repo}</strong>.</p>
         <ol class="steps">
           <li>Open <a href="${SETUP_URL}" target="_blank" rel="noopener">GitHub › New fine-grained token</a>.</li>
           <li>Repository access: <em>Only select repositories</em> › <strong>${REPO.repo}</strong>.</li>
           <li>Permissions › Repository › <strong>Contents: Read and write</strong>.</li>
           <li>Generate, copy and paste it below.</li>
         </ol>`}
    <div class="field">
      <label for="tokenInput">GitHub token</label>
      <input id="tokenInput" class="text-input" type="password" autocomplete="off" spellcheck="false" placeholder="${state.token ? 'Saved. Paste a new one to replace it' : 'github_pat_…'}">
      <p class="hint">Saved only in this browser. Never shared.</p>
    </div>
    <div id="tokenStatus"></div>
    <div class="actions">
      <button type="button" class="btn" id="tokenSave">Save</button>
      ${state.token ? `<button type="button" class="btn light" id="tokenClear">Sign out</button>` : ''}
    </div>
    <p class="hint">Catalog updated ${esc(state.catalogDate || '')}. To refresh it, run the “Update catalog” action on GitHub.</p>
  `);
  $('#tokenSave').addEventListener('click', async () => {
    const before = state.token;
    const typed = $('#tokenInput').value.trim();
    const status = $('#tokenStatus');
    if (typed && !/^[\w-]+$/.test(typed)) {
      status.innerHTML = '<div class="status-line err">That does not look like a GitHub token.</div>';
      return;
    }
    if (typed) state.token = typed;
    status.innerHTML = '<div class="status-line">Checking…</div>';
    const r = await checkAccess();
    if (r.ok) {
      const kept = store.set(LS.token, state.token);
      status.innerHTML = `<div class="status-line ok">Signed in. You can edit now.${kept ? '' : ' This browser blocks storage, so only until you close the app.'}</div>`;
      await syncAll();
      setTimeout(() => { if (status.isConnected) closeDialog(sheet); }, 700);
    } else {
      status.innerHTML = `<div class="status-line err">${esc(r.reason)}</div>`;
      // A wrong new token doesn't sign out the one that works.
      if (state.token !== before) { state.token = before; await checkAccess(); }
      render();
    }
  });
  $('#tokenClear')?.addEventListener('click', () => {
    store.remove(LS.token);
    state.token = '';
    state.canEdit = false;
    render();
    closeDialog(sheet);
    toast('Signed out on this device.');
  });
}

// ---------- Shop mode ----------
// A shelf view to hold next to the pegs: photos first, only what I'm still looking for.
// Tabs: 'wish' (my wishlist), 'sth' and 'th' (bonus cars). A bonus car without a TH mark goes under TH.
function shopCars(tab) {
  return state.items
    .filter(i => state.byId.has(i.id))
    .filter(i => tab === 'wish' ? i.wish : !i.wish && (state.byId.get(i.id).type === 'STH') === (tab === 'sth'))
    .map(i => state.byId.get(i.id))
    .sort((a, b) => a.num.localeCompare(b.num) || a.id.localeCompare(b.id));
}

function shopCard(car) {
  const hint = sthReminder(car);
  const mark = car.type
    ? `<span class="mark ${car.type.toLowerCase()}"><img src="img/${car.type.toLowerCase()}.svg" alt="${typeLabel(car.type)}"></span>`
    : hint ? `<span class="mark sth"><img src="img/sth.svg" alt="Also comes as a Super Treasure Hunt"></span>` : '';
  return `<li><button type="button" class="shop-card${car.type === 'STH' ? ' sth' : ''}" data-open="${esc(car.id)}" aria-label="#${esc(car.num)} ${esc(car.name)}">
    <span class="pic">${photo(car)}<span class="num">${esc(car.num)}</span>${mark}</span>
    <span class="txt"><b>${esc(car.name)}</b><small>${esc(car.series)} · ${esc(car.sn)}</small></span>
  </button></li>`;
}

const SHOP_TIPS = {
  sth: ['sth', 'Spectraflame paint, rubber tires and a gold flame logo on the card.'],
  th: ['th', 'A silver flame logo in a circle behind the car.']
};
function renderShop() {
  if (!state.shop.open) return;
  const tabs = { wish: shopCars('wish'), sth: shopCars('sth'), th: shopCars('th') };
  $('#shopWishCount').textContent = tabs.wish.length;
  $('#shopSthCount').textContent = tabs.sth.length;
  $('#shopThCount').textContent = tabs.th.length;
  const cars = tabs[state.shop.tab] || tabs.wish;
  const tip = cars.length && SHOP_TIPS[state.shop.tab];
  $('#shopGrid').innerHTML = (tip ? `<p class="shop-tip ${tip[0]}"><img src="img/${tip[0]}.svg" alt="">${tip[1]}</p>` : '') +
    `<ul class="shop-grid">${cars.map(shopCard).join('')}</ul>`;
  const empty = $('#shopEmpty');
  empty.hidden = cars.length > 0;
  empty.textContent = { wish: 'Nothing left on your wishlist. Nice hunting!', sth: 'No Super Treasure Hunts left to look for.', th: 'No Treasure Hunts left to look for.' }[state.shop.tab];
  document.querySelectorAll('[data-shop-tab]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.shopTab === state.shop.tab)));
  $('#shop').classList.toggle('compact', state.shop.compact);
  const dens = $('#shopDensity');
  dens.setAttribute('aria-pressed', String(state.shop.compact));
  dens.setAttribute('aria-label', state.shop.compact ? 'Show bigger photos' : 'Show more cars at once');
  renderShopStatus();
}

function renderShopStatus() {
  const el = $('#shopStatus');
  const parts = [];
  if (state.wakeLock) parts.push('Screen stays on');
  parts.push(navigator.onLine ? (navigator.serviceWorker?.controller ? 'works offline' : 'online') : 'offline, saved list');
  el.textContent = parts.join(' · ').replace(/^./, c => c.toUpperCase());
  el.classList.toggle('off', !navigator.onLine);
}

async function keepAwake() {
  if (!state.shop.open || document.hidden || !('wakeLock' in navigator)) return;
  try {
    state.wakeLock = await navigator.wakeLock.request('screen');
    state.wakeLock.addEventListener('release', () => { state.wakeLock = null; renderShopStatus(); });
  } catch (e) { state.wakeLock = null; }
  renderShopStatus();
}

function setShopOpen(open) {
  if (state.shop.open === open) return;
  state.shop.open = open;
  $('#shop').hidden = !open;
  document.body.classList.toggle('shop-open', open);
  if (open) {
    renderShop();
    $('#shop .shop-scroll').scrollTop = 0;
    keepAwake();
    cacheShopPhotos();
  } else {
    state.wakeLock?.release();
    state.wakeLock = null;
  }
}
window.addEventListener('online', renderShopStatus);
window.addEventListener('offline', renderShopStatus);
$('#shopClose').addEventListener('click', e => { e.preventDefault(); goBack(); });
$('#shopDensity').addEventListener('click', () => {
  state.shop.compact = !state.shop.compact;
  store.set(LS.shopCompact, state.shop.compact ? '1' : '0');
  renderShop();
});

// Ask the service worker to keep the photos of everything I'm hunting, so the shop works without signal.
function cacheShopPhotos() {
  const urls = ['wish', 'sth', 'th'].flatMap(shopCars).map(c => c.image).filter(Boolean);
  navigator.serviceWorker?.controller?.postMessage({ type: 'cache-photos', urls });
}

// ---------- Check one number ----------
function verdictFor(car) {
  const item = state.items.find(i => i.id === car.id);
  if (inCollection(carKey(YEAR, car.id))) return { cls: 'got', label: 'You already have it' };
  if (item?.wish) return { cls: 'wish', label: 'On your wishlist!' };
  if (car.type) return { cls: 'chase', label: `${typeLabel(car.type)}!` };
  return { cls: 'none', label: 'Not on your list' };
}

function openCheck() {
  openSheet('Check a number', `
    <div class="field">
      <label for="checkNum">Number on the front of the card</label>
      <div class="big-num"><span>#</span><input id="checkNum" inputmode="numeric" pattern="[0-9]*" maxlength="3" autocomplete="off" placeholder="63"><small>/ 250</small></div>
    </div>
    <div class="check-result" id="checkResult"><p class="hint">The answer shows up while you type.</p></div>
  `);
  const input = $('#checkNum');
  input.addEventListener('input', () => renderCheck(input.value));
  setTimeout(() => input.focus(), 350);
}

function renderCheck(value) {
  const box = $('#checkResult');
  const digits = value.replace(/\D/g, '');
  if (!digits) { box.innerHTML = '<p class="hint">The answer shows up while you type.</p>'; return; }
  const num = digits.padStart(3, '0');
  const hits = state.catalog.filter(c => c.num === num);
  if (!hits.length) { box.innerHTML = `<div class="status-line">No ${YEAR} car with #${esc(digits)}.</div>`; return; }
  const rank = { wish: 0, chase: 1, got: 2, none: 3 };
  box.innerHTML = hits.map(c => ({ c, v: verdictFor(c) })).sort((a, b) => rank[a.v.cls] - rank[b.v.cls]).map(({ c, v }) => {
    const same = v.cls === 'none' ? sameCasting(c) : null;
    return `<button type="button" class="verdict ${v.cls}" data-open="${esc(c.id)}">
      <span class="thumb">${photo(c)}</span>
      <span class="info"><span class="label">${v.label}</span><span class="name" style="white-space:normal">${esc(c.name)}</span><span class="meta">${esc(c.series)} · ${esc(c.sn)}</span>
      ${same ? `<span class="same-casting">You have this casting (${esc(same.e.year)})</span>` : ''}</span>
    </button>`;
  }).join('');
}
$('#shopCheck').addEventListener('click', openCheck);

// ---------- Navigation ----------
// Views live in the URL hash: '' wishlist, '#shop', '#collection', '#collection/2025'.
function navigate(hash) {
  if (location.hash !== hash) history.pushState({ inApp: true }, '', hash || location.pathname + location.search);
  route();
}
function goBack(fallback) {
  if (history.state?.inApp) history.back();
  else { history.replaceState(null, '', fallback || location.pathname + location.search); route(); }
}
function route() {
  const h = location.hash;
  const m = h.match(/^#collection(?:\/(\w+))?$/);
  setShopOpen(h === '#shop');
  setCollOpen(!!m, [...CATALOG_YEARS.map(String), 'older'].includes(m?.[1]) ? m[1] : null);
  const active = h === '#shop' ? '#shop' : m ? '#collection' : '';
  document.querySelectorAll('[data-nav]').forEach(a => {
    if (a.dataset.nav === active) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
}
window.addEventListener('popstate', route);
window.addEventListener('hashchange', route);

// ---------- Collection: data ----------
const carKey = (year, id) => `${year}/${id}`;
const today = () => new Date().toLocaleDateString('sv-SE'); // local date as 2026-12-31

function addCatalog(year, cars) {
  state.years[year] = cars.map(c => ({ ...c, year }));
  for (const c of state.years[year]) state.cars.set(carKey(year, c.id), c);
}
async function fetchJSON(path, opts) {
  const res = await fetch(path, opts);
  if (!res.ok) throw new Error(`${res.status} for ${path}`);
  return res.json();
}
const catalogLoads = {};
const catalogFailed = new Set(); // not loaded (offline); tried again when back online
function loadCatalog(year) {
  if (state.years[year]) return Promise.resolve(state.years[year]);
  if (!CATALOG_YEARS.includes(Number(year))) return Promise.resolve([]);
  catalogLoads[year] ??= fetchJSON(`data/catalog-${year}.json`)
    .then(d => { addCatalog(Number(year), d.cars); catalogFailed.delete(Number(year)); return state.years[year]; })
    .catch(() => { delete catalogLoads[year]; catalogFailed.add(Number(year)); return []; });
  return catalogLoads[year];
}

// Everything I own.
const collectionEntries = () => owned.items;
function carFor(entry) {
  if (entry.manual) return { name: entry.name, series: entry.series || '', sn: '', num: '', type: '', tags: [], image: null, year: entry.year };
  // Not in the catalog (not loaded, or gone from the wiki): still mine, so still show it.
  return state.cars.get(entry.key) || { name: `Toy ${entry.id}`, series: '', sn: '', num: '', type: '', tags: [], image: null, year: entry.year };
}
const collYearGroup = e => (CATALOG_YEARS.includes(e.year) ? String(e.year) : 'older');

function applyOwnedOps(items, ops) {
  let list = items.slice();
  for (const o of ops) {
    if (o.op === 'own' && !list.some(i => i.key === o.item.key)) list.push(o.item);
    if (o.op === 'unown') list = list.filter(i => i.key !== o.key);
  }
  return list;
}
function cacheOwned() {
  store.set(LS.owned, JSON.stringify({ items: owned.items, pending: owned.pending }));
}
const queueOwned = op => enqueue(ownedSync, op);
function describeOwnedOp(o) {
  const e = o.item || owned.items.find(i => i.key === o.key) || { key: o.key };
  const car = e.manual ? e : state.cars.get(e.key);
  const label = car ? `${car.num ? '#' + car.num + ' ' : ''}${car.name} (${e.year ?? car.year})` : o.key;
  return `${o.op === 'own' ? 'add' : 'remove'} ${label}`;
}
// Found it: into the collection, and off the wishlist if it was on there.
// Returns a function that puts everything back, for Undo.
function addToCollection(year, id) {
  const key = carKey(year, id);
  const item = year === YEAR && state.items.find(i => i.id === id);
  queueOwned({ op: 'own', item: { key, year, id, added: today(), ...(item ? { list: item.wish ? 'wish' : 'bonus' } : {}) } });
  if (item) queue({ op: 'remove', id });
  return () => {
    queueOwned({ op: 'unown', key });
    if (item) queue({ op: 'add', id, wish: item.wish });
  };
}
function removeFromCollection(entry) {
  queueOwned({ op: 'unown', key: entry.key });
}
const inCollection = key => owned.items.some(e => e.key === key);

// ---------- Collection: views ----------
function setCollOpen(open, year) {
  const changed = state.coll.open !== open || state.coll.year !== year;
  state.coll.open = open;
  state.coll.year = year;
  $('#coll').hidden = !open;
  document.body.classList.toggle('coll-open', open);
  if (open && changed) {
    renderColl();
    $('#coll .coll-scroll').scrollTop = 0;
  }
}

function collRow(entry) {
  const car = carFor(entry);
  if (!car) return '';
  const meta = entry.manual ? [entry.series, entry.year].filter(Boolean).join(' · ') : [car.series, car.sn].filter(Boolean).join(' · ');
  return `<li class="row">
    <button type="button" class="row-main" data-coll="${esc(entry.key)}" aria-label="Details for ${esc(car.name)}">
      ${car.num ? `<span class="num">${esc(car.num)}</span>` : `<span class="num muted-num">${esc(String(entry.year).slice(-2))}</span>`}
      <span class="thumb">${photo(car)}</span>
      <span class="info"><span class="name">${esc(car.name)}</span><span class="meta">${esc(meta)}</span></span>
      ${car.type ? typeBadge(car.type) : ''}
    </button>
  </li>`;
}

function sortEntries(list) {
  return list.slice().sort((a, b) => {
    const ca = carFor(a) || {}, cb = carFor(b) || {};
    return (ca.num || '999').localeCompare(cb.num || '999') || String(ca.name).localeCompare(String(cb.name));
  });
}

function renderColl() {
  if (!state.coll.open) return;
  $('#collAdd').hidden = !state.canEdit;
  const entries = collectionEntries();
  // Make sure every year I own cars from is loaded before drawing.
  const missing = [...new Set(entries.filter(e => !e.manual && !state.cars.has(e.key)).map(e => e.year))]
    .filter(y => !state.years[y] && !catalogFailed.has(y) && CATALOG_YEARS.includes(y));
  if (missing.length) {
    $('#collBody').innerHTML = '<p class="empty">Loading your collection…</p>';
    Promise.all(missing.map(loadCatalog)).then(renderColl);
    return;
  }
  const known = entries.filter(e => carFor(e));
  const th = known.filter(e => carFor(e).type === 'TH').length;
  const sth = known.filter(e => carFor(e).type === 'STH').length;
  $('#collTotal').textContent = known.length;
  $('#collTh').textContent = th;
  $('#collSth').textContent = sth;

  const body = $('#collBody');
  const q = state.coll.query.trim().toLowerCase();
  $('#collOverview').hidden = !!state.coll.year;
  $('#collYearHead').hidden = !state.coll.year;

  if (state.coll.year) {
    const year = state.coll.year;
    const list = known.filter(e => collYearGroup(e) === year);
    $('#collYearTitle').textContent = year === 'older' ? 'Older' : year;
    $('#collYearCount').textContent = `${list.length} car${list.length === 1 ? '' : 's'}`;
    document.querySelectorAll('[data-coll-sort]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.collSort === state.coll.sort)));
    if (!list.length) { body.innerHTML = '<p class="empty">No cars from this year yet.</p>'; return; }
    if (state.coll.sort === 'number' || year === 'older') {
      body.innerHTML = `<ul class="list">${sortEntries(list).map(collRow).join('')}</ul>`;
      return;
    }
    // "4 of 10": the size of a series is the part after the slash in the catalog's "2/10".
    const seriesSize = es => es.map(e => carFor(e).sn?.split('/')[1]).find(Boolean) || '';
    const groups = new Map();
    for (const e of sortEntries(list)) {
      const s = carFor(e).series || 'Other';
      if (!groups.has(s)) groups.set(s, []);
      groups.get(s).push(e);
    }
    body.innerHTML = [...groups].sort((a, b) => a[0].localeCompare(b[0])).map(([series, es]) =>
      `<h3 class="coll-group">${esc(series)}<small>${es.length}${seriesSize(es) ? ` of ${seriesSize(es)}` : ''}</small></h3><ul class="list">${es.map(collRow).join('')}</ul>`).join('');
    return;
  }

  if (q) {
    const hits = known.filter(e => {
      const c = carFor(e);
      return `${c.num} ${c.name} ${c.series} ${e.year}`.toLowerCase().includes(q.replace(/^#/, ''));
    });
    body.innerHTML = hits.length
      ? `<ul class="list">${sortEntries(hits).map(collRow).join('')}</ul>`
      : '<p class="empty">No cars in your collection match this search.</p>';
    return;
  }

  if (!known.length) {
    body.innerHTML = `<p class="empty">No cars yet.${state.canEdit ? ' Tap + to add the ones you have.' : ''}</p>`;
    return;
  }
  const byYear = new Map();
  for (const e of known) {
    const g = collYearGroup(e);
    if (!byYear.has(g)) byYear.set(g, []);
    byYear.get(g).push(e);
  }
  const order = [...CATALOG_YEARS.map(String), 'older'].filter(g => byYear.has(g));
  body.innerHTML = `<h3 class="coll-group">By year</h3><div class="year-cards">${order.map((g, i) => {
    const es = byYear.get(g);
    const cars = es.map(carFor);
    const series = new Set(cars.map(c => c.series).filter(Boolean)).size;
    const chase = cars.filter(c => c.type).length;
    const sub = g === 'older'
      ? (() => { const ys = es.map(e => e.year).filter(Boolean); const lo = Math.min(...ys), hi = Math.max(...ys); return !ys.length ? '' : lo === hi ? `${lo}` : `${lo} – ${hi}`; })()
      : [`${series} series`, chase ? `${chase} TH/STH` : ''].filter(Boolean).join(' · ');
    return `<button type="button" class="year-card" data-coll-year="${g}">
      <span class="year-plate${i === 0 ? ' hot' : ''}">${g === 'older' ? 'Older' : g}</span>
      <span class="info"><span class="name">${es.length} car${es.length === 1 ? '' : 's'}</span><span class="meta">${esc(sub)}</span></span>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5l7 7-7 7"></path></svg>
    </button>`;
  }).join('')}</div>`;
}

function openCollDetail(key) {
  const entry = collectionEntries().find(e => e.key === key);
  if (!entry) return;
  const car = carFor(entry);
  const wiki = car.wiki ? `https://hotwheels.fandom.com/wiki/${encodeURIComponent(car.wiki.replace(/ /g, '_'))}` : null;
  openSheet(car.num ? `#${car.num}` : String(entry.year), `
    <div class="detail-photo">${photo(car)}</div>
    <div class="detail-title">
      ${car.num ? `<span class="num">${esc(car.num)}</span>` : ''}
      ${car.type ? typeBadge(car.type, true) : ''}
    </div>
    <div class="name" style="font-size:20px;white-space:normal">${esc(car.name)}</div>
    <dl class="facts">
      <dt>Year</dt><dd>${esc(entry.year)}</dd>
      ${car.series ? `<dt>Series</dt><dd>${esc(car.series)}${car.sn ? ' · ' + esc(car.sn) : ''}</dd>` : ''}
      ${car.num ? `<dt>Collection #</dt><dd>${esc(car.num)}</dd>` : ''}
      ${entry.id ? `<dt>Toy #</dt><dd>${esc(entry.id)}</dd>` : ''}
      ${entry.list ? `<dt>From</dt><dd>${entry.list === 'wish' ? 'Your wishlist' : 'Your bonus list'}</dd>` : ''}
      ${entry.added ? `<dt>Added</dt><dd>${esc(entry.added)}</dd>` : ''}
    </dl>
    ${wiki ? `<div class="actions"><a class="btn light" href="${esc(wiki)}" target="_blank" rel="noopener">Wiki page</a></div>` : ''}
    ${state.canEdit ? `<button type="button" class="btn danger" data-coll-remove="${esc(key)}">Remove from collection</button>` : ''}
  `);
}

function openCollAdd() {
  const years = [...CATALOG_YEARS.map(String), 'older'];
  openSheet('Add to collection', `
    <div class="field">
      <span class="label">Year on the card</span>
      <div class="year-chips" role="group" aria-label="Year">${years.map(y =>
        `<button type="button" class="chip" data-coll-add-year="${y}" aria-pressed="${String(y === String(state.coll.addYear))}">${y === 'older' ? 'Older' : y}</button>`).join('')}</div>
    </div>
    <div id="collAddForm"></div>
  `);
  renderCollAddForm();
}

function renderCollAddForm() {
  const box = $('#collAddForm');
  if (!box) return;
  document.querySelectorAll('[data-coll-add-year]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.collAddYear === String(state.coll.addYear))));
  if (state.coll.addYear === 'older') {
    box.innerHTML = `
      <form class="manual-form" id="manualForm">
        <p class="hint">Cars older than ${CATALOG_YEARS.at(-1)} aren't in the catalog. Add them by hand.</p>
        <div class="field"><label for="mName">Name</label><input id="mName" class="text-input" required autocomplete="off" placeholder="Twin Mill"></div>
        <div class="field-row">
          <div class="field"><label for="mYear">Year</label><input id="mYear" class="text-input" inputmode="numeric" required pattern="(19|20)[0-9]{2}" maxlength="4" placeholder="2012"></div>
          <div class="field"><label for="mSeries">Series <small>(optional)</small></label><input id="mSeries" class="text-input" autocomplete="off"></div>
        </div>
        <button type="submit" class="btn">Add</button>
      </form>`;
    $('#manualForm').addEventListener('submit', e => {
      e.preventDefault();
      const name = $('#mName').value.trim(), year = Number($('#mYear').value), series = $('#mSeries').value.trim();
      if (!name || !(year >= 1968 && year <= CATALOG_YEARS[0])) { toast(!name ? 'Fill in a name.' : `The year must be between 1968 and ${CATALOG_YEARS[0]}.`); return; }
      queueOwned({ op: 'own', item: { key: `m-${Date.now().toString(36)}`, year, name, series, manual: true, added: today() } });
      toast(`${name} (${year}) added`);
      e.target.reset();
      $('#mName').focus();
    });
    return;
  }
  const year = Number(state.coll.addYear);
  const byName = state.coll.addByName;
  box.innerHTML = `
    <div class="field">
      <label for="collAddInput">${byName ? 'Name or series' : 'Collection number'}</label>
      <div class="big-num">${byName
        ? '<input id="collAddInput" autocomplete="off" placeholder="Supra">'
        : '<span>#</span><input id="collAddInput" inputmode="numeric" pattern="[0-9]*" maxlength="3" autocomplete="off" placeholder="87">'}</div>
      <button type="button" class="btn light small" id="collAddMode">${byName ? 'Search by number' : 'Search by name'}</button>
    </div>
    <div id="collAddResults" class="check-result"><p class="hint">Loading ${year}…</p></div>`;
  const input = $('#collAddInput');
  input.addEventListener('input', () => renderCollAddResults(input.value));
  $('#collAddMode').addEventListener('click', () => {
    state.coll.addByName = !byName;
    renderCollAddForm();
    $('#collAddInput').focus(); // within the tap, so mobile opens the keyboard
  });
  loadCatalog(year).then(() => { if (Number(state.coll.addYear) === year) renderCollAddResults(input.value); });
  setTimeout(() => input.focus(), 350);
}

function renderCollAddResults(value) {
  const box = $('#collAddResults');
  if (!box) return;
  const year = Number(state.coll.addYear);
  const cars = state.years[year];
  if (!cars) { if (catalogFailed.has(year)) box.innerHTML = `<div class="status-line err">Could not load ${year}. Check your connection and pick the year again.</div>`; return; }
  const q = value.trim().toLowerCase().replace(/^#/, '');
  if (!q) { box.innerHTML = `<p class="hint">${state.coll.addByName ? 'Type part of the name or series.' : 'Type the number from the front of the card.'}</p>`; return; }
  const hits = !state.coll.addByName && /^\d+$/.test(q)
    ? cars.filter(c => c.num === q.padStart(3, '0'))
    : q.length < 2 ? [] : cars.filter(c => `${c.name} ${c.series}`.toLowerCase().includes(q)).slice(0, 30);
  if (!hits.length) { box.innerHTML = `<div class="status-line">No ${year} car matches “${esc(value.trim())}”.</div>`; return; }
  box.innerHTML = (hits.length > 1 ? `<p class="hint">${hits.length} cars. Pick the one you have.</p>` : '') + hits.map(c => {
    const key = carKey(year, c.id);
    const have = inCollection(key);
    return `<div class="variant">
      <span class="thumb">${photo(c)}</span>
      <span class="info">
        <span class="name" style="white-space:normal">#${esc(c.num)} ${esc(c.name)}</span>
        <span class="meta">${esc(c.series)} · ${esc(c.sn)}</span>
        ${c.type ? `<span>${typeBadge(c.type, true)}</span>` : ''}
      </span>
      <button type="button" class="btn small${have ? ' light' : ''}" data-coll-add="${esc(key)}" ${have ? 'disabled' : ''}>${have ? 'Have it' : 'Add'}</button>
    </div>`;
  }).join('');
}

// Same casting (wiki page) in my collection from another year, for the shop check.
function sameCasting(car) {
  if (!car.wiki) return null;
  return collectionEntries().map(e => ({ e, c: carFor(e) })).find(({ e, c }) => c && c.wiki === car.wiki && e.key !== carKey(YEAR, car.id)) || null;
}

$('#collSearch').addEventListener('input', e => { state.coll.query = e.target.value; renderColl(); });
$('#collAdd').addEventListener('click', openCollAdd);
$('#collBack').addEventListener('click', e => { e.preventDefault(); goBack('#collection'); });

// ---------- Events ----------
document.addEventListener('click', async e => {
  const t = e.target.closest('[data-open],[data-add],[data-remove],[data-got],[data-sheet-add],[data-wish],[data-view],[data-shop-tab],[data-nav],[data-coll],[data-coll-year],[data-coll-sort],[data-coll-add],[data-coll-add-year],[data-coll-remove]');
  if (!t) return;
  const d = t.dataset;
  if (d.nav !== undefined) {
    e.preventDefault();
    navigate(d.nav);
  } else if (d.coll) {
    openCollDetail(d.coll);
  } else if (d.collYear) {
    navigate(`#collection/${d.collYear}`);
  } else if (d.collSort) {
    state.coll.sort = d.collSort;
    store.set(LS.collSort, d.collSort);
    renderColl();
  } else if (d.collAddYear) {
    state.coll.addYear = d.collAddYear === 'older' ? 'older' : Number(d.collAddYear);
    renderCollAddForm();
  } else if (d.collAdd && state.canEdit) {
    const [year, id] = d.collAdd.split('/');
    addToCollection(Number(year), id);
    const car = state.cars.get(d.collAdd);
    toast(`#${car.num} ${car.name} added`);
    renderCollAddResults($('#collAddInput')?.value || '');
  } else if (d.collRemove && state.canEdit) {
    const entry = collectionEntries().find(x => x.key === d.collRemove);
    const car = entry && carFor(entry);
    if (!car) return;
    const yes = await ask({ title: 'Remove from collection?', text: `${car.name} (${entry.year})`, ok: 'Remove', danger: true });
    if (yes) { removeFromCollection(entry); closeDialog(sheet); }
  } else if (d.got && state.canEdit) {
    const car = state.byId.get(d.got);
    const undo = addToCollection(YEAR, d.got);
    closeDialog(sheet);
    toast(`#${car.num} ${car.name} is in your collection`, { label: 'Undo', run: undo });
  } else if (d.sheetAdd && state.canEdit) {
    queue({ op: 'add', id: d.sheetAdd });
    const car = state.byId.get(d.sheetAdd);
    toast(`#${car.num} ${car.name} added`);
    openDetail(d.sheetAdd);
  } else if (d.wish && state.canEdit) {
    const item = state.items.find(i => i.id === d.wish);
    if (!item) return;
    queue({ op: 'wish', id: d.wish, wish: !item.wish });
    openDetail(d.wish);
  } else if (d.open) {
    openDetail(d.open);
  } else if (d.add && state.canEdit) {
    queue({ op: 'add', id: d.add });
    const car = state.byId.get(d.add);
    toast(`#${car.num} ${car.name} added${car.type ? " as bonus" : ""}`);
    renderAddResults($('#addNum').value);
  } else if (d.remove && state.canEdit) {
    const car = state.byId.get(d.remove);
    const yes = await ask({ title: `Remove #${car.num}?`, text: `${car.name} will be taken off your list.`, ok: 'Remove', danger: true });
    if (yes) {
      queue({ op: 'remove', id: d.remove });
      closeDialog(sheet);
    }
  } else if (d.shopTab) {
    state.shop.tab = d.shopTab;
    renderShop();
    $('#shop .shop-scroll').scrollTop = 0;
  } else if (d.view) {
    state.view = d.view;
    document.querySelectorAll('[data-view]').forEach(b => b.setAttribute('aria-pressed', String(b === t)));
    render();
  }
});
$('#search').addEventListener('input', e => { state.query = e.target.value; render(); });
$('#addBtn').addEventListener('click', openAdd);
$('#settingsBtn').addEventListener('click', openSettings);
document.addEventListener('visibilitychange', () => { if (!document.hidden) keepAwake(); });
let lastSync = 0;
function backAgain() {
  if (document.hidden || !started || Date.now() - lastSync < 15000) return; // GitHub allows visitors 60 requests an hour
  lastSync = Date.now();
  syncAll();
}
document.addEventListener('visibilitychange', backAgain);
window.addEventListener('online', () => { catalogFailed.clear(); state.fails = owned.fails = 0; lastSync = 0; backAgain(); });
window.addEventListener('offline', render);

// ---------- Start ----------
let started = false;
async function start() {
  const catalog = await fetchJSON(`data/catalog-${YEAR}.json`);
  addCatalog(YEAR, catalog.cars);
  state.catalog = catalog.cars;
  state.byId = new Map(catalog.cars.map(c => [c.id, c]));
  state.catalogDate = new Date(catalog.fetchedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  $('#catalogDate').textContent = `Updated ${state.catalogDate}.`;

  const load = async (key, path) => store.list(key)
    || { items: (await fetchJSON(path, { cache: 'no-store' }).catch(() => null))?.items || [], pending: [] };
  const [wish, own] = await Promise.all([load(LS.cache, REPO.path), load(LS.owned, OWNED_PATH)]);
  state.items = wish.items.map(withWish);
  state.pending = wish.pending.filter(o => o.op !== 'set'); // 'set' was the old got/need tick
  owned.items = own.items;
  owned.pending = own.pending;
  route();
  render();

  started = true;
  lastSync = Date.now();
  await syncAll();
  // Load the years I own cars from, so the shop check can spot a casting I already have.
  [...new Set(owned.items.filter(o => !o.manual).map(o => o.year))].forEach(y => loadCatalog(y));
}

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').then(() => navigator.serviceWorker.ready).then(() => { renderShopStatus(); if (state.shop.open) cacheShopPhotos(); }).catch(() => {});
  navigator.serviceWorker.addEventListener('controllerchange', () => { renderShopStatus(); if (state.shop.open) cacheShopPhotos(); });
}

start().catch(() => {
  const notice = $('#notice');
  notice.hidden = false;
  notice.textContent = 'Could not load the car list. Check your connection and open the app again.';
});
