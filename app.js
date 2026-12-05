// Hot Wheels Wishlist — static app for GitHub Pages.
// Everyone can view. Only someone with a GitHub token that can write to the repo can edit;
// edits are saved as commits to data/collection.json, so every device sees the same list.

const REPO = { owner: 'mptrs', repo: 'hot-wheels-wishlist', branch: 'main', path: 'data/collection.json' };
const YEAR = 2026;
const API = `https://api.github.com/repos/${REPO.owner}/${REPO.repo}`;
const LS = { token: 'hw.token', cache: 'hw.collection' };

const $ = sel => document.querySelector(sel);
const state = {
  catalog: [], byId: new Map(),
  items: [],            // [{id, owned, wish}] wish=false: bonus TH/STH, only listed in case I find one
  sha: null,            // sha of collection.json on GitHub
  token: localStorage.getItem(LS.token) || '',
  canEdit: false,
  view: 'wish', status: null, query: '',
  pending: [],          // edits not yet saved: {op:'set'|'add'|'remove'|'wish', id, owned, wish}
  saving: false, saveTimer: null
};

const CAR_SVG = '<svg width="42" height="20" viewBox="0 0 64 30" fill="none" aria-hidden="true"><path d="M4 22c0-4 2-6 6-7l8-6c2-2 5-3 8-3h10c3 0 6 1 8 3l6 6c5 0 9 2 10 6v2H4z" fill="#8A8880"></path><circle cx="16" cy="23" r="5" fill="#fff" stroke="#5F5E58" stroke-width="3"></circle><circle cx="48" cy="23" r="5" fill="#fff" stroke="#5F5E58" stroke-width="3"></circle></svg>';
const CHECK_SVG = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"></path></svg>';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Row badge: just the real mark (silver TH circle, gold "TH" for STH). Detail sheets add the name.
const typeBadge = (t, withName = false) => withName
  ? `<span class="badge ${t} named"><img src="img/${t.toLowerCase()}.svg" alt="">${typeLabel(t)}</span>`
  : `<span class="badge ${t}" title="${typeLabel(t)}"><img src="img/${t.toLowerCase()}.svg" alt="${typeLabel(t)}"></span>`;
const STH_HINT = '<span class="sth-hint" title="Also comes as a Super Treasure Hunt"><img src="img/sth.svg" alt="Also comes as a Super Treasure Hunt"></span>';
const typeLabel = t => t === 'STH' ? 'Super Treasure Hunt' : t === 'TH' ? 'Treasure Hunt' : '';
const photo = car => car?.image
  ? `<img src="${esc(car.image)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.replaceWith(document.createRange().createContextualFragment(window.__carSvg))">`
  : CAR_SVG;
window.__carSvg = CAR_SVG;

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), 2600);
}

// ---------- GitHub ----------
function ghHeaders(extra = {}) {
  const h = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...extra };
  if (state.token) h.Authorization = `Bearer ${state.token}`;
  return h;
}
const b64decode = b64 => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\n/g, '')), c => c.charCodeAt(0)));
const b64encode = str => {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  bytes.forEach(b => { bin += String.fromCharCode(b); });
  return btoa(bin);
};

async function fetchRemoteCollection() {
  const res = await fetch(`${API}/contents/${REPO.path}?ref=${REPO.branch}&t=${Date.now()}`, { headers: ghHeaders(), cache: 'no-store' });
  if (!res.ok) throw new Error(`GitHub ${res.status}`);
  const file = await res.json();
  return { data: JSON.parse(b64decode(file.content)), sha: file.sha };
}

async function checkAccess() {
  if (!state.token) { state.canEdit = false; return { ok: false, reason: 'No token' }; }
  try {
    const res = await fetch(API, { headers: ghHeaders(), cache: 'no-store' });
    if (res.status === 401) return { ok: false, reason: 'This token is not valid (expired or mistyped).' };
    if (!res.ok) return { ok: false, reason: `GitHub answered ${res.status}. Does the token have access to ${REPO.owner}/${REPO.repo}?` };
    const repo = await res.json();
    state.canEdit = !!repo.permissions?.push;
    return state.canEdit ? { ok: true } : { ok: false, reason: 'The token can read but not write. Give it "Contents: Read and write" on this repo.' };
  } catch (e) {
    return { ok: false, reason: 'Could not reach GitHub. Check your connection.' };
  }
}

// TH and STH are bonus cars unless I put them on the wishlist on purpose.
const defaultWish = id => !state.byId.get(id)?.type;
const withWish = i => ({ ...i, wish: i.wish ?? defaultWish(i.id) });

function applyOps(items, ops) {
  let list = items.map(withWish);
  for (const o of ops) {
    if (o.op === 'add' && !list.some(i => i.id === o.id)) list.push({ id: o.id, owned: false, wish: defaultWish(o.id) });
    if (o.op === 'remove') list = list.filter(i => i.id !== o.id);
    if (o.op === 'set') list.forEach(i => { if (i.id === o.id) i.owned = o.owned; });
    if (o.op === 'wish') list.forEach(i => { if (i.id === o.id) i.wish = o.wish; });
  }
  return list;
}

function queue(op) {
  state.pending.push(op);
  state.items = applyOps(state.items, [op]);
  cacheLocal();
  render();
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(save, 900);
}

async function save(attempt = 0) {
  state.saveTimer = null;
  if (state.saving || !state.pending.length) return;
  state.saving = true;
  const ops = state.pending.slice();
  try {
    // Always build on the latest version, so edits from another device are kept.
    const remote = await fetchRemoteCollection();
    const items = applyOps(remote.data.items || [], ops);
    const body = JSON.stringify({ ...remote.data, version: 1, items }, null, 1) + '\n';
    const summary = ops.length === 1 ? describeOp(ops[0]) : `${ops.length} changes`;
    const res = await fetch(`${API}/contents/${REPO.path}`, {
      method: 'PUT',
      headers: ghHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ message: `Wishlist: ${summary}`, content: b64encode(body), sha: remote.sha, branch: REPO.branch })
    });
    if (res.status === 409 || res.status === 422) {
      state.saving = false;
      if (attempt < 3) return save(attempt + 1);
      throw new Error('conflict');
    }
    if (!res.ok) throw new Error(`GitHub ${res.status}`);
    const out = await res.json();
    state.sha = out.content.sha;
    state.pending = state.pending.slice(ops.length);
    state.items = applyOps(items, state.pending);
    cacheLocal();
    render();
  } catch (e) {
    toast('Not saved yet. Will retry.');
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(save, 8000);
  } finally {
    state.saving = false;
    if (state.pending.length && !state.saveTimer) state.saveTimer = setTimeout(save, 900);
  }
}

function describeOp(o) {
  const car = state.byId.get(o.id);
  const label = car ? `#${car.num} ${car.name}` : o.id;
  if (o.op === 'set') return `${o.owned ? 'got' : 'need'} ${label}`;
  if (o.op === 'wish') return `${o.wish ? 'wishlist' : 'bonus'} ${label}`;
  return `${o.op} ${label}`;
}

function cacheLocal() {
  localStorage.setItem(LS.cache, JSON.stringify({ items: state.items, pending: state.pending }));
}

// ---------- Rendering ----------
// A normal car whose number also comes as an STH gets a reminder to look out for it,
// unless that STH is on the wishlist itself (it then shows up there) or already found.
function sthReminder(car) {
  if (car.type) return null;
  const sth = state.catalog.find(c => c.type === 'STH' && c.num === car.num);
  if (!sth) return null;
  const item = state.items.find(i => i.id === sth.id);
  return item && (item.wish || item.owned) ? null : sth;
}

function visibleCars() {
  const q = state.query.trim().toLowerCase().replace(/^#/, '');
  const qNum = /^\d+$/.test(q) ? q.padStart(3, '0') : null;
  return state.items
    .map(i => ({ ...state.byId.get(i.id), owned: i.owned, wish: i.wish }))
    .filter(c => c.id)
    .filter(c => state.view === 'all' || (state.view === 'wish' ? c.wish : !c.wish))
    .filter(c => !state.status || (state.status === 'need' ? !c.owned : c.owned))
    .filter(c => !q || (qNum ? c.num === qNum || c.num.startsWith(q) : `${c.num} ${c.name} ${c.series} ${c.id}`.toLowerCase().includes(q)))
    .sort((a, b) => a.num.localeCompare(b.num) || a.id.localeCompare(b.id));
}

function render() {
  const all = state.items.filter(i => state.byId.has(i.id));
  const wish = all.filter(i => i.wish);
  const owned = wish.filter(i => i.owned).length;
  $('#ownedCount').textContent = owned;
  $('#totalCount').textContent = wish.length;
  $('#bar').style.width = wish.length ? `${Math.round(owned / wish.length * 100)}%` : '0';
  const bonusFound = all.filter(i => !i.wish && i.owned).length;
  $('#bonusCount').textContent = bonusFound ? `+${bonusFound} bonus` : '';
  $('#addBtn').hidden = !state.canEdit;
  $('#settingsBtn').classList.toggle('on', state.canEdit);

  const cars = visibleCars();
  $('#empty').hidden = cars.length > 0;
  $('#list').innerHTML = cars.map(c => {
    const label = `${c.owned ? 'Got' : 'Need'} #${c.num} ${c.name}`;
    const check = state.canEdit
      ? `<button type="button" class="check${c.owned ? ' on' : ''}" data-toggle="${esc(c.id)}" aria-pressed="${c.owned}" aria-label="${esc(label)}">${CHECK_SVG}</button>`
      : `<span class="check${c.owned ? ' on' : ''}" role="img" aria-label="${esc(label)}">${CHECK_SVG}</span>`;
    return `<li class="row${c.owned ? ' owned' : ''}">
      <button type="button" class="row-main" data-open="${esc(c.id)}" aria-label="Details for #${esc(c.num)} ${esc(c.name)}">
        <span class="num">${esc(c.num)}</span>
        <span class="thumb">${photo(c)}</span>
        <span class="info"><span class="name">${esc(c.name)}</span><span class="meta">${esc(c.series)} · ${esc(c.sn)}</span></span>
        ${c.type ? typeBadge(c.type) : ''}
        ${sthReminder(c) ? STH_HINT : ''}
      </button>
      ${check}
    </li>`;
  }).join('');

  const notice = $('#notice');
  if (state.pending.length && state.canEdit) { notice.hidden = false; notice.textContent = 'Saving…'; }
  else notice.hidden = true;
}

// ---------- Sheets ----------
const sheet = $('#sheet');
function openSheet(title, html) {
  $('#sheetTitle').textContent = title;
  $('#sheetBody').innerHTML = html;
  if (!sheet.open) sheet.showModal();
}
$('#sheetClose').addEventListener('click', () => sheet.close());
sheet.addEventListener('click', e => { if (e.target === sheet) sheet.close(); });

function openDetail(id) {
  const car = state.byId.get(id);
  const item = state.items.find(i => i.id === id);
  if (!car) return;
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
      <dt>List</dt><dd>${item?.wish ? 'Wishlist' : 'Bonus (in case I find it)'}</dd>
      <dt>Status</dt><dd>${item?.owned ? 'Got it' : 'Still looking'}</dd>
    </dl>
    <div class="actions">
      ${state.canEdit ? `<button type="button" class="btn" data-sheet-toggle="${esc(id)}">${item?.owned ? 'Mark as need' : 'Got it!'}</button>` : ''}
      ${wiki ? `<a class="btn light" href="${esc(wiki)}" target="_blank" rel="noopener">Wiki page</a>` : ''}
    </div>
    ${state.canEdit && item ? `<button type="button" class="btn light" data-wish="${esc(id)}">${item.wish ? 'Move to bonus' : 'Put on wishlist'}</button>` : ''}
    ${state.canEdit ? `<button type="button" class="btn danger" data-remove="${esc(id)}">Remove from list</button>` : ''}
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
      const onList = state.items.some(i => i.id === c.id);
      return `<div class="variant">
        <span class="thumb">${photo(c)}</span>
        <span class="info">
          <span class="name" style="white-space:normal">${esc(c.name)}</span>
          <span class="meta">${esc(c.series)} · ${esc(c.sn)}</span>
          ${c.type ? `<span>${typeBadge(c.type, true)}</span>` : ''}
        </span>
        <button type="button" class="btn small" data-add="${esc(c.id)}" ${onList ? 'disabled' : ''}>${onList ? 'On list' : 'Add'}</button>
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
      <input id="tokenInput" class="text-input" type="password" autocomplete="off" spellcheck="false" placeholder="github_pat_…" value="${esc(state.token)}">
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
    state.token = $('#tokenInput').value.trim();
    const status = $('#tokenStatus');
    status.innerHTML = `<div class="status-line">Checking…</div>`;
    const r = await checkAccess();
    if (r.ok) {
      localStorage.setItem(LS.token, state.token);
      status.innerHTML = `<div class="status-line ok">Signed in. You can edit now.</div>`;
      await refreshRemote();
      render();
      setTimeout(() => sheet.close(), 700);
    } else {
      state.canEdit = false;
      status.innerHTML = `<div class="status-line err">${esc(r.reason)}</div>`;
      render();
    }
  });
  $('#tokenClear')?.addEventListener('click', () => {
    localStorage.removeItem(LS.token);
    state.token = '';
    state.canEdit = false;
    render();
    sheet.close();
    toast('Signed out on this device.');
  });
}

// ---------- Events ----------
document.addEventListener('click', e => {
  const t = e.target.closest('[data-toggle],[data-open],[data-add],[data-remove],[data-sheet-toggle],[data-wish],[data-status],[data-view]');
  if (!t) return;
  const d = t.dataset;
  if (d.toggle && state.canEdit) {
    const item = state.items.find(i => i.id === d.toggle);
    queue({ op: 'set', id: d.toggle, owned: !item.owned });
  } else if (d.sheetToggle) {
    const item = state.items.find(i => i.id === d.sheetToggle);
    queue({ op: 'set', id: d.sheetToggle, owned: !item.owned });
    openDetail(d.sheetToggle);
  } else if (d.wish && state.canEdit) {
    const item = state.items.find(i => i.id === d.wish);
    queue({ op: 'wish', id: d.wish, wish: !item.wish });
    openDetail(d.wish);
  } else if (d.open) {
    openDetail(d.open);
  } else if (d.add) {
    queue({ op: 'add', id: d.add });
    const car = state.byId.get(d.add);
    toast(`#${car.num} ${car.name} added${car.type ? " as bonus" : ""}`);
    renderAddResults($('#addNum').value);
  } else if (d.remove) {
    const car = state.byId.get(d.remove);
    if (confirm(`Remove #${car.num} ${car.name} from your list?`)) {
      queue({ op: 'remove', id: d.remove });
      sheet.close();
    }
  } else if (d.view) {
    state.view = d.view;
    document.querySelectorAll('[data-view]').forEach(b => b.setAttribute('aria-pressed', String(b === t)));
    render();
  } else if (d.status) {
    state.status = state.status === d.status ? null : d.status;
    document.querySelectorAll('[data-status]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.status === state.status)));
    render();
  }
});
$('#search').addEventListener('input', e => { state.query = e.target.value; render(); });
$('#addBtn').addEventListener('click', openAdd);
$('#settingsBtn').addEventListener('click', openSettings);
document.addEventListener('visibilitychange', () => { if (!document.hidden && !state.pending.length) refreshRemote().then(render); });

// ---------- Start ----------
async function refreshRemote() {
  try {
    const remote = await fetchRemoteCollection();
    state.sha = remote.sha;
    state.items = applyOps(remote.data.items || [], state.pending);
    cacheLocal();
  } catch (e) {
    // Offline or rate-limited: keep what we have.
  }
}

async function start() {
  const catalog = await fetch(`data/catalog-${YEAR}.json`).then(r => r.json());
  state.catalog = catalog.cars;
  state.byId = new Map(catalog.cars.map(c => [c.id, c]));
  state.catalogDate = new Date(catalog.fetchedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  $('#catalogDate').textContent = `Updated ${state.catalogDate}.`;

  const cached = JSON.parse(localStorage.getItem(LS.cache) || 'null');
  if (cached) {
    state.items = cached.items.map(withWish);
    state.pending = cached.pending || [];
  } else {
    const local = await fetch('data/collection.json', { cache: 'no-store' }).then(r => r.json()).catch(() => ({ items: [] }));
    state.items = local.items.map(withWish);
  }
  render();

  await Promise.all([refreshRemote(), checkAccess()]);
  render();
  if (state.pending.length && state.canEdit) save();
}

start();
