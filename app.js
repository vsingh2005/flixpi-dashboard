'use strict';
const $ = id => document.getElementById(id);
const POLL_MS = 20000, TIMEOUT_MS = 8000;
const ORDER = ['Action', 'Animation', 'Comedy', 'Crime & Thriller', 'Documentary', 'Drama', 'Fantasy & Adventure', 'Horror', 'Romance', 'Science Fiction'];
const COLORS = ['#5b3a63', '#7a3f3a', '#28566a', '#3f5a46', '#6d5426', '#3c4582', '#7b3b57'];
const store = {
  get: k => { try { return localStorage.getItem('flixpi.' + k); } catch { return null; } },
  set: (k, v) => { try { v == null ? localStorage.removeItem('flixpi.' + k) : localStorage.setItem('flixpi.' + k, v); } catch {} }
};
let demo = new URLSearchParams(location.search).get('demo');   // ?demo or ?demo=off
let server = store.get('server'), token = store.get('token');
let items = [], serverId = '', category = '', misses = 0, quickTimer = 0, checking = false;
if (!store.get('device')) store.set('device', Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, '0')).join(''));

const screen = () => document.body.dataset.screen;
function show(name) {
  document.body.dataset.screen = name;
  if (name !== 'login') clearTimeout(quickTimer);
  if (name !== 'home') document.querySelectorAll('dialog[open]').forEach(d => d.close());
}
function el(tag, props = {}, ...kids) {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids.filter(k => k != null));
  return n;
}

/* ---------- Jellyfin ---------- */
async function api(path, { method = 'GET', body, timeout = TIMEOUT_MS } = {}) {
  const auth = `MediaBrowser Client="Flixpi", Device="Browser", DeviceId="${store.get('device') || 'browser'}", Version="1.0"` + (token ? `, Token="${token}"` : '');
  const headers = { Authorization: auth };
  if (body) headers['Content-Type'] = 'application/json';
  const r = await fetch(server + path, { method, headers, body: body && JSON.stringify(body), signal: AbortSignal.timeout(timeout), cache: 'no-store' });
  if (!r.ok) throw Object.assign(new Error('HTTP ' + r.status), { status: r.status });
  return r.status === 204 ? null : r.json();
}
async function ping() {
  if (demo === 'off') throw new Error('demo');
  if (demo != null) return { ServerName: 'sample library', Id: '' };
  const r = await fetch(server + '/System/Info/Public', { signal: AbortSignal.timeout(TIMEOUT_MS), cache: 'no-store' });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const info = await r.json();
  if (!info.Id) throw new Error('Not a Jellyfin server');
  return info;
}
async function check(manual) {
  if (checking || (!server && demo == null)) return;
  checking = true;
  try {
    const info = await ping();
    misses = 0; serverId = info.Id;
    $('foot').textContent = `Connected to ${info.ServerName}`;
    if (screen() === 'off' || screen() === 'loading') await enter();
  } catch (e) {
    misses++;
    // One missed check while browsing may be a blip; two in a row means it's gone.
    if (screen() !== 'home' && screen() !== 'login' || misses > 1) {
      if (screen() !== 'setup') show('off');
    }
    $('offNote').textContent = `${manual ? 'Still no answer. ' : ''}Last checked ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })}`;
  } finally { checking = false; }
}
async function enter() {
  if (demo == null && !token) return startLogin();
  try {
    items = demo != null ? sample() : shape((await api('/Items?Recursive=true&IncludeItemTypes=Movie,Series&Fields=Genres,Overview,Path&SortBy=SortName&EnableTotalRecordCount=false', { timeout: 45000 })).Items);
  } catch (e) {
    if (e.status === 401 || e.status === 403) { setToken(null); return startLogin(); }
    throw e;
  }
  show('home'); render();
}
function setToken(t) { token = t; store.set('token', t); }

/* Folder names decide the category; Jellyfin's genre is the fallback. */
function shape(raw) {
  const out = [], shows = new Map();
  for (const i of raw) {
    const path = (i.Path || '').replace(/\\/g, '/');
    if (/\/Video Games/i.test(path)) continue;
    const show = path.match(/\/shows\/([^/]+)\//i);
    const it = {
      id: i.Id, title: i.Name, year: i.ProductionYear, text: i.Overview || '', genres: i.Genres || [],
      mins: Math.round((i.RunTimeTicks || 0) / 6e8), rating: i.OfficialRating,
      poster: i.ImageTags?.Primary, back: i.BackdropImageTags?.[0],
      seen: i.UserData?.PlayedPercentage || 0, last: i.UserData?.LastPlayedDate || ''
    };
    if (show && i.Type !== 'Series') {
      const s = shows.get(show[1]) || { id: i.Id, title: show[1], text: '', genres: [], cat: 'Shows', eps: [] };
      it.title = path.split('/').pop().replace(/\.\w{2,4}$/, '').replace(/\[[^\]]*\]/g, '').trim() || i.Name;
      s.eps.push(it); shows.set(show[1], s); continue;
    }
    it.cat = i.Type === 'Series' ? 'Shows' : (path.match(/\/movies\/([^/]+)\/[^/]+$/i)?.[1] || it.genres[0] || 'Other');
    out.push(it);
  }
  for (const s of shows.values()) s.eps.sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }));
  return [...out, ...shows.values()];
}

/* ---------- Sign in ---------- */
async function startLogin() {
  show('login'); $('loginError').textContent = ''; $('quickBox').hidden = false; $('quickCode').textContent = '······';
  $('quickNote').textContent = 'Waiting for approval…';
  if (!$('quickBox').open) return;   // only ask for a code when someone wants one
  try {
    const q = await api('/QuickConnect/Initiate', { method: 'POST' });
    $('quickCode').textContent = q.Code;
    const poll = async () => {
      if (screen() !== 'login') return;
      try {
        const s = await api('/QuickConnect/Connect?secret=' + encodeURIComponent(q.Secret));
        if (s.Authenticated) return finishLogin(await api('/Users/AuthenticateWithQuickConnect', { method: 'POST', body: { Secret: q.Secret } }));
      } catch (e) {
        if (e.status) { $('quickNote').textContent = 'That code expired. Getting a new one…'; quickTimer = setTimeout(startLogin, 2000); return; }
      }
      quickTimer = setTimeout(poll, 3000);
    };
    quickTimer = setTimeout(poll, 3000);
  } catch { $('quickCode').textContent = ''; $('quickNote').textContent = 'Codes are turned off on this server. Use your password.'; }
}
async function finishLogin(r) {
  setToken(r.AccessToken); $('passInput').value = '';
  try { await enter(); } catch { check(); }
}

/* ---------- Rendering ---------- */
const img = (i, kind, tag, size) => `${server}/Items/${i.id}/Images/${kind}?${size}&quality=85&tag=${encodeURIComponent(tag)}`;
const backdrop = i => i.back && demo == null ? `url("${img(i, 'Backdrop/0', i.back, 'maxWidth=1600')}")` : '';
const hue = t => COLORS[[...t].reduce((a, c) => a + c.charCodeAt(0), 0) % COLORS.length];
const length = m => !m ? '' : m < 60 ? `${m} min` : `${Math.floor(m / 60)} hr ${m % 60} min`;
const meta = i => i.eps ? `${i.eps.length} episode${i.eps.length === 1 ? '' : 's'}` : [i.year, length(i.mins), i.rating, i.genres.slice(0, 3).join(', ')].filter(Boolean).join('  ·  ');

function tile(i) {
  const p = el('div', { className: 'poster' }, el('span', { textContent: i.title }));
  p.style.setProperty('--c', hue(i.title));
  if (i.poster && demo == null) {
    const im = el('img', { loading: 'lazy', alt: '', src: img(i, 'Primary', i.poster, 'fillWidth=360&fillHeight=540') });
    im.onerror = () => im.remove(); p.append(im);
  }
  if (i.seen) { const bar = el('i'); bar.style.width = i.seen + '%'; p.append(bar); }
  return el('button', { className: 'tile', onclick: () => openDetail(i) }, p, el('b', { textContent: i.title }), el('small', { textContent: i.eps ? meta(i) : i.year || '' }));
}
function shelf(name, list, link) {
  const head = el('div', { className: 'shelfHead' }, el('h3', { textContent: name }), link ? el('button', { textContent: `See all ${list.length}`, ariaLabel: `See all ${list.length} in ${name}`, onclick: () => go(name) }) : null);
  return el('section', { className: 'shelf' }, head, el('div', { className: 'track' }, ...list.slice(0, 40).map(tile)));
}
function categories() {
  const have = [...new Set(items.map(i => i.cat))], rank = c => c === 'Shows' ? -1 : ORDER.includes(c) ? ORDER.indexOf(c) : 99;
  return have.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}
function go(c) { category = c; $('search').value = ''; render(); scrollTo(0, 0); }
function render() {
  const cats = categories(), q = $('search').value.trim().toLowerCase(), main = $('main');
  $('cats').replaceChildren(...['', ...cats].map(c => { const b = el('button', { textContent: c || 'Home', onclick: () => go(c) }); if (c === category && !q) b.setAttribute('aria-current', 'true'); return b; }));
  if (q || category) {
    const list = items.filter(i => q ? (i.title + ' ' + (i.eps || []).map(e => e.title).join(' ')).toLowerCase().includes(q) : i.cat === category);
    main.replaceChildren(el('h2', { className: 'pageTitle', textContent: q ? `Results for “${$('search').value.trim()}”` : category }),
      list.length ? el('div', { className: 'grid' }, ...list.map(tile)) : el('p', { className: 'empty', textContent: q ? 'No titles match. Try fewer letters.' : 'Nothing here yet.' }));
    return;
  }
  if (!items.length) return main.replaceChildren(el('p', { className: 'empty', textContent: 'Your library is empty, or Jellyfin is still scanning it.' }));
  const pool = items.filter(i => i.back), pick = (pool.length ? pool : items)[Math.floor(Math.random() * (pool.length || items.length))];
  const hero = el('section', { className: 'hero' }, el('div', {}, el('h2', { textContent: pick.title }), el('p', { className: 'meta', textContent: meta(pick) }), el('p', { className: 'text', textContent: pick.text }), el('div', {}, el('button', { className: 'btn primary', textContent: 'Details', onclick: () => openDetail(pick) }))));
  hero.style.backgroundImage = backdrop(pick);
  const going = items.flatMap(i => i.eps || [i]).filter(i => i.seen > 0 && i.seen < 95).sort((a, b) => b.last.localeCompare(a.last));
  main.replaceChildren(hero, ...(going.length ? [shelf('Continue watching', going)] : []), ...cats.map(c => shelf(c, items.filter(i => i.cat === c), true)));
}
const watchUrl = i => demo != null ? null : `${server}/web/#/details?id=${i.id}&serverId=${serverId}`;
function openDetail(i) {
  $('dTitle').textContent = i.title; $('dMeta').textContent = meta(i); $('dText').textContent = i.text;
  $('dArt').style.backgroundImage = backdrop(i); $('dArt').style.backgroundColor = hue(i.title);
  $('dEps').replaceChildren(...(i.eps || []).map(e => { const a = el('a', { textContent: e.title, target: '_blank', rel: 'noopener' }); if (watchUrl(e)) a.href = watchUrl(e); return a; }));
  $('dPlay').hidden = !!i.eps || demo != null; $('dPlay').style.display = $('dPlay').hidden ? 'none' : '';
  if (watchUrl(i)) $('dPlay').href = watchUrl(i);
  $('detail').showModal(); $('detail').scrollTop = 0;
}

/* ---------- Events ---------- */
const actions = {
  retry: () => check(true), home: () => go(''), close: e => e.target.closest('dialog').close(),
  demo: () => { demo = ''; check(); show('loading'); },
  change: () => { demo = null; $('serverInput').value = server || ''; show('setup'); },
  signout: async () => { if (demo != null) { demo = null; return server ? enterFresh() : show('setup'); } try { await api('/Sessions/Logout', { method: 'POST' }); } catch {} setToken(null); items = []; category = ''; startLogin(); }
};
function enterFresh() { show('loading'); check(); }
document.addEventListener('click', e => {
  const a = e.target.closest('[data-act]'); if (a) { e.preventDefault(); actions[a.dataset.act](e); }
  if (e.target.tagName === 'DIALOG') e.target.close();
});
function cleanUrl(v) { const u = new URL(v.trim()); if (!/^https?:$/.test(u.protocol)) throw 0; return (u.origin + u.pathname).replace(/\/(web\/?.*)?$/, ''); }
$('setupForm').onsubmit = async e => {
  e.preventDefault(); const err = $('setupError'); err.textContent = '';
  let next; try { next = cleanUrl($('serverInput').value); } catch { err.textContent = 'Enter a full address, starting with https://'; return; }
  if (location.protocol === 'https:' && next.startsWith('http:')) { err.textContent = 'Browsers block http:// servers on this page. Use your https:// Tailscale address.'; return; }
  if (next !== server) setToken(null);
  server = next; demo = null;
  try { await ping(); } catch { err.textContent = "No Jellyfin server answered there. Check the address, that the Pi is on, and that this device is on Tailscale."; return; }
  store.set('server', server); enterFresh();
};
$('loginForm').onsubmit = async e => {
  e.preventDefault(); $('loginError').textContent = '';
  try { await finishLogin(await api('/Users/AuthenticateByName', { method: 'POST', body: { Username: $('userInput').value, Pw: $('passInput').value } })); }
  catch (x) { $('loginError').textContent = x.status === 401 ? `That didn't work. Check the password, and that Jellyfin has a user named ${$('userInput').value}.` : "Couldn't sign in. Try again."; }
};
$('quickBox').ontoggle = () => { clearTimeout(quickTimer); if ($('quickBox').open && screen() === 'login') startLogin(); };
$('search').oninput = render;
$('viewStore').onclick = () => { const s = store.get('store'); if (s) location.href = s; else $('storeInfo').showModal(); };
$('storeForm').onsubmit = e => { e.preventDefault(); try { const u = cleanUrl($('storeInput').value); store.set('store', u); location.href = u; } catch {} };
document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });

/* ---------- Extras ---------- */
// Wide windows show the whole cinema; tall ones fill the space instead.
new ResizeObserver(([e]) => { const { width: w, height: h } = e.contentRect; if (h) $('cinema').setAttribute('preserveAspectRatio', 'xMidYMax ' + (w / h > 1.875 ? 'meet' : 'slice')); }).observe($('cinema'));
for (let i = 0; i < 88; i++) {
  const top = i < 44, c = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
  c.setAttribute('cx', 262 + (i % 44) * 15.7); c.setAttribute('cy', top ? 270 : 372); c.setAttribute('r', 4); $('bulbs').append(c);
}
function sample() {
  const S = { Horror: ['Night of the Living Dead 1968', 'Carnival of Souls 1962', 'House on Haunted Hill 1959', 'Nosferatu 1922'], 'Science Fiction': ['Metropolis 1927', 'The Last Man on Earth 1964', 'A Trip to the Moon 1902'], Comedy: ['His Girl Friday 1940', 'The General 1926', 'Sherlock Jr. 1924', 'The Little Shop of Horrors 1960'], 'Crime & Thriller': ['Charade 1963', 'Detour 1945', 'D.O.A. 1950'], Animation: ['Big Buck Bunny 2008', 'Sintel 2010', 'Spring 2019', 'Sprite Fright 2021', 'Cosmos Laundromat 2015'], Drama: ['All Quiet on the Western Front 1930'] };
  let n = 0;
  const list = Object.entries(S).flatMap(([cat, t]) => t.map(x => ({ id: 's' + n++, title: x.slice(0, -5), year: +x.slice(-4), cat, genres: [cat], mins: 60 + n * 3, text: 'A sample title, shown so you can see how the page looks without a server.', seen: n === 3 ? 45 : 0, last: '' })));
  list.push({ id: 'show', title: 'Sample Show', cat: 'Shows', genres: [], text: '', eps: [1, 2, 3].map(k => ({ id: 'e' + k, title: 'Episode ' + k, seen: 0, last: '', genres: [] })) });
  return list;
}
if (!server && demo == null) show('setup'); else check();
setInterval(() => { if (!document.hidden) check(); }, POLL_MS);
