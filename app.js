/* Zanterra: consultazione delle note del vault dal telefono.
   Legge (e, se sbloccata, modifica) le note della repository GitHub privata con un token salvato
   solo su questo dispositivo. Nessun server, nessuna copia delle note altrove. */
(() => {
'use strict';

/* ---------- configurazione ---------- */
const EXCLUDE_DIRS = ['Party/', 'Sessioni/', 'One-shot/', '.obsidian/', '.git/', '.trash/', '.chronicler-cache/'];
const EXCLUDE_FILES = ['Cose utili/Ambiance Music Links!.md'];
const TABLE_NOTE = 'Cronologia di Zanterra.md';
const IMG = /\.(png|jpe?g|gif|webp|svg)$/i;
const CATS = ['Creazione', 'Storia', 'Religione', 'Politica', 'Tecnica', 'Ambiente', 'Scienza', 'Magia'];
const COL = { Creazione: '#b4529a', Storia: '#d0541c', Religione: '#c08a0a', Politica: '#2f6fe0', Tecnica: '#6b7480', Ambiente: '#5f8a1e', Scienza: '#0e98a6', Magia: '#18a862' };
const MONTHS = ['Iterio', 'Florio', 'Viridio', 'Emaranio', 'Kalisio', 'Alebris', 'Ardesio', 'Dalisio', 'Edanel', 'Piria', 'Cenere', 'Brumo', 'Arancio', 'Metario', 'Austero', 'Pruno', 'Argenio', 'Silenio', 'Irimel', 'Tanato'];
const CERT = { certo: 'Documentato', tradizione: 'Tradizione', leggenda: 'Leggenda' };

const $ = s => document.querySelector(s);
const view = $('#view');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const base = p => p.split('/').pop().replace(/\.md$/i, '');
const store = {
  get(k, d) { try { const v = localStorage.getItem('zt.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('zt.' + k, JSON.stringify(v)); } catch { } }
};

/* ---------- IndexedDB: cache delle note per l'uso offline ---------- */
let dbp;
function db() {
  if (!dbp) dbp = new Promise((res, rej) => { const r = indexedDB.open('zanterra', 1); r.onupgradeneeded = () => { r.result.createObjectStore('blobs'); r.result.createObjectStore('meta'); }; r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  return dbp;
}
async function idb(store_, mode, fn) { const d = await db(); return new Promise((res, rej) => { const t = d.transaction(store_, mode); const s = t.objectStore(store_); const r = fn(s); t.oncomplete = () => res(r && r.result); t.onerror = () => rej(t.error); }); }
const getB = k => idb('blobs', 'readonly', s => s.get(k));
const putB = (k, v) => idb('blobs', 'readwrite', s => s.put(v, k));
const getM = k => idb('meta', 'readonly', s => s.get(k));
const putM = (k, v) => idb('meta', 'readwrite', s => s.put(v, k));
const clearAll = async () => { await idb('blobs', 'readwrite', s => s.clear()); await idb('meta', 'readwrite', s => s.clear()); };

/* ---------- GitHub ---------- */
function cfg() { return store.get('cfg', { repo: 'bertoJK23/zanterra-notes', branch: 'main', token: '' }); }
async function gh(path) {
  const c = cfg();
  const r = await fetch(`https://api.github.com/repos/${c.repo}/${path}`, { headers: { Authorization: `Bearer ${c.token}`, Accept: 'application/vnd.github+json' } });
  if (r.status === 401) throw new Error('Il token non è valido o è scaduto.');
  if (r.status === 404) throw new Error('Repository non trovata, oppure il token non ha accesso a questa repository.');
  if (r.status === 403) throw new Error('GitHub ha rifiutato la richiesta (limite di richieste o permessi del token).');
  if (!r.ok) throw new Error('Errore di GitHub: ' + r.status);
  return r.json();
}
function b64bytes(b) { const s = atob(b.replace(/\n/g, '')); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; }
const allowed = p => !EXCLUDE_DIRS.some(d => p.startsWith(d)) && !EXCLUDE_FILES.includes(p);

/* ---------- stato ---------- */
const S = { tree: [], notes: new Map(), byName: new Map(), imgs: new Map(), hidden: new Set(), links: new Map(), syncing: false };

function parseFM(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/); if (!m) return { fm: {}, body: text };
  const fm = {}; let last = null;
  for (const line of m[1].split(/\r?\n/)) {
    const li = line.match(/^\s+-\s+(.*)$/);
    if (li && last) { if (!Array.isArray(fm[last])) fm[last] = []; fm[last].push(li[1].replace(/^["']|["']$/g, '')); continue; }
    const kv = line.match(/^([\w\-àèéìòù]+):\s*(.*)$/i); if (!kv) continue;
    last = kv[1]; let v = kv[2].trim();
    if (v === '') { fm[last] = ''; continue; }
    if (/^\[.*\]$/.test(v)) v = v.slice(1, -1).split(',').map(x => x.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
    else if (/^(true|false|si|sì|no)$/i.test(v)) v = /^(true|si|sì)$/i.test(v);
    else v = v.replace(/^["']|["']$/g, '');
    fm[last] = v;
  }
  return { fm, body: text.slice(m[0].length) };
}

function buildIndex(texts) {
  S.notes.clear(); S.byName.clear(); S.hidden.clear(); S.links.clear(); S.imgs.clear();
  for (const e of S.tree) if (IMG.test(e.path)) S.imgs.set(norm(e.path.split('/').pop()), e);
  for (const e of S.tree) {
    if (!/\.md$/i.test(e.path)) continue;
    const text = texts.get(e.sha) || '';
    const { fm, body } = parseFM(text);
    if (fm.app === false || norm(fm.app) === 'no' || norm(fm.app) === 'false') { S.hidden.add(e.path); continue; }
    const n = { path: e.path, title: base(e.path), fm, body, text: norm(body), size: e.size };
    S.notes.set(e.path, n);
    const k = norm(n.title); if (!S.byName.has(k)) S.byName.set(k, e.path);
    for (const a of [].concat(fm.aliases || fm.alias || [])) if (a && !S.byName.has(norm(a))) S.byName.set(norm(a), e.path);
  }
  for (const n of S.notes.values()) {
    for (const m of n.body.matchAll(/\[\[([^\]|#]+)/g)) { const t = resolve(m[1]); if (t && t !== n.path) { if (!S.links.has(t)) S.links.set(t, new Set()); S.links.get(t).add(n.path); } }
  }
}
function resolve(name) {
  name = String(name).trim(); if (!name) return null;
  const direct = name.endsWith('.md') ? name : name + '.md';
  if (S.notes.has(direct)) return direct;
  return S.byName.get(norm(name.split('/').pop().replace(/\.md$/i, ''))) || null;
}

async function loadCache() {
  const tree = await getM('tree'); if (!tree) return false;
  S.tree = tree; const texts = new Map();
  await Promise.all(tree.filter(e => /\.md$/i.test(e.path)).map(async e => { const t = await getB(e.sha); if (t != null) texts.set(e.sha, t); }));
  buildIndex(texts); return true;
}

async function sync(showProgress) {
  if (S.syncing) return; S.syncing = true; $('#sync').style.opacity = .4;
  try {
    const c = cfg();
    const t = await gh(`git/trees/${encodeURIComponent(c.branch)}?recursive=1`);
    const tree = t.tree.filter(e => e.type === 'blob' && allowed(e.path) && (/\.md$/i.test(e.path) || IMG.test(e.path))).map(e => ({ path: e.path, sha: e.sha, size: e.size }));
    const md = tree.filter(e => /\.md$/i.test(e.path)); const texts = new Map(); const todo = [];
    for (const e of md) { const v = await getB(e.sha); if (v != null) texts.set(e.sha, v); else if (e.size === 0) texts.set(e.sha, ''); else todo.push(e); }
    let done = 0; const total = todo.length; const tick = () => { if (showProgress) { const p = $('#prog i'); if (p) p.style.width = (100 * done / Math.max(1, total)) + '%'; const l = $('#progl'); if (l) l.textContent = `${done} di ${total} note scaricate`; } };
    tick();
    const worker = async () => { while (todo.length) { const e = todo.shift(); const b = await gh(`git/blobs/${e.sha}`); const txt = new TextDecoder().decode(b64bytes(b.content)); await putB(e.sha, txt); texts.set(e.sha, txt); done++; tick(); } };
    await Promise.all(Array.from({ length: Math.min(6, total) }, worker));
    S.tree = tree; await putM('tree', tree); store.set('lastSync', Date.now());
    buildIndex(texts);
    return true;
  } finally { S.syncing = false; $('#sync').style.opacity = 1; }
}

async function imageURL(entry) {
  let b64 = await getB(entry.sha);
  if (b64 == null) { const b = await gh(`git/blobs/${entry.sha}`); b64 = b.content.replace(/\n/g, ''); await putB(entry.sha, b64); }
  const ext = entry.path.split('.').pop().toLowerCase(); const mime = ext === 'svg' ? 'image/svg+xml' : ext === 'jpg' ? 'image/jpeg' : 'image/' + ext;
  return URL.createObjectURL(new Blob([b64bytes(b64)], { type: mime }));
}

/* ---------- rendering delle note ---------- */
function preprocess(body) {
  let s = body;
  s = s.replace(/%%[\s\S]*?%%/g, '');
  s = s.replace(/!\[\[([^\]|\\]+?)\\?(?:\|(\d+)(?:x\d+)?)?\]\]/g, (m, f, w) => { /* anche ![[img\|20]] dentro le tabelle */
    const img = S.imgs.get(norm(f.split('/').pop()));
    /* sintassi markdown e non <img>: un tag HTML da solo su una riga farebbe saltare tabelle e titoli successivi */
    if (img) return `![${base(f).replace(/[\[\]]/g, '')}](zimg/${encodeURIComponent(img.path)}${w ? '?w=' + w : ''})`;
    const t = resolve(f.split('#')[0]); return t ? `<a class="int" href="#n/${encodeURIComponent(t)}">↪ ${esc(base(t))}</a>` : '';
  });
  s = s.replace(/\[\[([^\]\n]*?)\\\|/g, '[[$1|'); /* [[nota\|alias]] dentro le tabelle */
  s = s.replace(/\[([^\]]*)\]\(obsidian:\/\/open\?[^)]*?file=([^)&]+)[^)]*\)/g, (m, txt, f) => `[[${decodeURIComponent(f)}|${txt}]]`);
  s = s.replace(/\[\[([^\]|#]*)(#[^\]|]*)?(?:\|([^\]]+))?\]\]/g, (m, f, h, alias) => {
    const label = alias || (f ? base(f) : (h || '').slice(1)); const t = f ? resolve(f) : null;
    if (t) return `<a class="int" href="#n/${encodeURIComponent(t)}">${esc(label)}</a>`;
    return `<a class="dead" title="Nota non disponibile nell'app">${esc(label)}</a>`;
  });
  s = s.replace(/==([^=\n]+)==/g, '<mark>$1</mark>');
  return s;
}
function renderMD(body) {
  const html = marked.parse(preprocess(body), { gfm: true, breaks: true });
  const clean = DOMPurify.sanitize(html, { ADD_ATTR: ['data-img', 'target'] });
  const div = document.createElement('div'); div.innerHTML = clean;
  /* callout di Obsidian: > [!tipo] titolo  (l'infobox diventa la tabellina laterale) */
  div.querySelectorAll('blockquote').forEach(bq => {
    const p = bq.firstElementChild; if (!p || p.tagName !== 'P') return;
    const m = p.innerHTML.match(/^\s*\[!([\w-]+)\][+-]?\s*([^<]*)/); if (!m) return;
    const type = m[1].toLowerCase(), title = m[2].trim();
    p.innerHTML = p.innerHTML.slice(m[0].length).replace(/^\s*<br>\s*/, ''); if (!p.textContent.trim() && !p.querySelector('img')) p.remove();
    const box = document.createElement('div');
    if (type === 'infobox') box.className = bq.querySelector('table, img') ? 'infobox' : 'infobox camp'; /* senza tabelle: riquadro delle fasi, centrato */
    else { box.className = 'callout'; box.dataset.callout = type; if (title) { const h = document.createElement('div'); h.className = 'ctitle'; h.textContent = title; box.appendChild(h); } }
    while (bq.firstChild) box.appendChild(bq.firstChild); bq.replaceWith(box);
  });
  /* nell'infobox, una tabella senza etichette in grassetto nella prima colonna è a due lati (schieramenti, comandanti…) */
  div.querySelectorAll('.infobox table').forEach(t => { const f = [...t.querySelectorAll('tbody td:first-child')]; if (f.length && f.every(td => !td.firstElementChild || td.firstElementChild.tagName !== 'STRONG' || td.childNodes.length > 1 && td.textContent.trim() !== td.firstElementChild.textContent.trim())) t.classList.add('due'); });
  div.querySelectorAll('table').forEach(t => { const w = document.createElement('div'); w.className = 'tw'; t.replaceWith(w); w.appendChild(t); });
  div.querySelectorAll('img[src^="zimg/"]').forEach(im => { const m = im.getAttribute('src').match(/^zimg\/([^?]*)(?:\?w=(\d+))?/); im.dataset.img = decodeURIComponent(m[1]); if (m[2]) im.setAttribute('width', m[2]); im.removeAttribute('src'); });
  div.querySelectorAll('a[href^="http"]').forEach(a => { a.target = '_blank'; a.rel = 'noopener'; });
  return div.innerHTML;
}
async function hydrateImages(root) {
  for (const img of root.querySelectorAll('img[data-img]')) {
    const e = S.tree.find(x => x.path === img.dataset.img); if (!e) continue;
    imageURL(e).then(u => { img.src = u; }).catch(() => { img.alt = 'Immagine non disponibile offline'; });
  }
}


/* ---------- visualizzatore immagini: tocca per aprire, pizzica o doppio tocco per zoomare ---------- */
function openViewer(src, alt) {
  const lb = document.createElement('div'); lb.className = 'lb';
  lb.innerHTML = `<img alt="${esc(alt || '')}" draggable="false"><button class="lbx" aria-label="Chiudi">✕</button>`;
  const im = lb.querySelector('img'); im.src = src; document.body.appendChild(lb); document.body.style.overflow = 'hidden';
  let s = 1, tx = 0, ty = 0; const pts = new Map(); let g = null, moved = false, lastTap = 0;
  const apply = () => { im.style.transform = `translate(-50%,-50%) translate(${tx}px,${ty}px) scale(${s})`; };
  const rel = (x, y) => ({ x: x - innerWidth / 2, y: y - innerHeight / 2 });
  const clampT = () => { const w = im.offsetWidth * s, h = im.offsetHeight * s; const mx = Math.max(0, (w - innerWidth) / 2), my = Math.max(0, (h - innerHeight) / 2); tx = Math.min(mx, Math.max(-mx, tx)); ty = Math.min(my, Math.max(-my, ty)); };
  const zoomAt = (ns, px, py) => { ns = Math.min(8, Math.max(1, ns)); const p = rel(px, py); tx = p.x - (p.x - tx) * ns / s; ty = p.y - (p.y - ty) * ns / s; s = ns; if (s === 1) { tx = 0; ty = 0; } clampT(); apply(); };
  const close = () => { if (!lb.isConnected) return; lb.remove(); document.body.style.overflow = ''; removeEventListener('popstate', onPop); };
  const onPop = () => close();
  history.pushState({ lb: 1 }, ''); addEventListener('popstate', onPop);
  const back = () => { if (history.state && history.state.lb) history.back(); else close(); };
  lb.querySelector('.lbx').onclick = back;
  lb.addEventListener('pointerdown', e => { if (e.target.closest('.lbx')) return; lb.setPointerCapture(e.pointerId); pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); moved = false;
    const v = [...pts.values()]; g = v.length === 2 ? { d: Math.hypot(v[0].x - v[1].x, v[0].y - v[1].y), s, cx: (v[0].x + v[1].x) / 2, cy: (v[0].y + v[1].y) / 2, tx, ty } : { x: e.clientX, y: e.clientY, tx, ty }; });
  lb.addEventListener('pointermove', e => { if (!pts.has(e.pointerId)) return; pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); const v = [...pts.values()];
    if (v.length === 2 && g.d) { const d = Math.hypot(v[0].x - v[1].x, v[0].y - v[1].y); const cx = (v[0].x + v[1].x) / 2, cy = (v[0].y + v[1].y) / 2; s = g.s; tx = g.tx + (cx - g.cx); ty = g.ty + (cy - g.cy); zoomAt(g.s * d / g.d, cx, cy); moved = true; }
    else if (v.length === 1 && g.x != null) { const dx = e.clientX - g.x, dy = e.clientY - g.y; if (Math.abs(dx) + Math.abs(dy) > 6) moved = true; if (s > 1) { tx = g.tx + dx; ty = g.ty + dy; clampT(); apply(); } } });
  const up = e => { const was = pts.size; pts.delete(e.pointerId); if (pts.size === 1) { const v = [...pts.values()][0]; g = { x: v.x, y: v.y, tx, ty }; return; } if (pts.size) return;
    if (was === 1 && !moved) { const now = Date.now(); if (now - lastTap < 300) { zoomAt(s > 1 ? 1 : 2.5, e.clientX, e.clientY); lastTap = 0; } else { lastTap = now; if (s === 1 && e.target === lb) setTimeout(() => { if (lastTap === now) back(); }, 300); } } };
  lb.addEventListener('pointerup', up); lb.addEventListener('pointercancel', up);
  lb.addEventListener('wheel', e => { e.preventDefault(); zoomAt(s * (e.deltaY < 0 ? 1.25 : 0.8), e.clientX, e.clientY); }, { passive: false });
  addEventListener('keydown', function k(e) { if (e.key === 'Escape') { removeEventListener('keydown', k); back(); } });
  im.onload = apply; apply();
}
view.addEventListener('click', e => { const im = e.target.closest('.note img'); if (!im || !im.src || im.closest('a') || (im.closest('td') && +im.getAttribute('width') <= 32)) return; e.preventDefault(); openViewer(im.src, im.alt); });

/* ---------- viste ---------- */
function setTab(t) { view.classList.remove('wide'); document.body.classList.remove('editing'); const fb = document.getElementById('fab'); if (fb) fb.remove(); document.querySelectorAll('nav.tabs a').forEach(a => a.classList.toggle('on', a.dataset.t === t)); }
function recent(path) { const r = store.get('recent', []).filter(p => p !== path); r.unshift(path); store.set('recent', r.slice(0, 12)); }
function plain(b) { return b.replace(/!\[\[[^\]]*\]\]/g, '').replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, '$2').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`=]+/g, '').replace(/[>#|]/g, ' ').replace(/\s+/g, ' ').trim(); }
/* testo per le anteprime: senza infobox e altri callout, tabelle, commenti %% %%, titoli e immagini */
function prose(b) {
  const out = []; let skip = false;
  for (const l of b.replace(/%%[\s\S]*?%%/g, '').split('\n')) {
    const t = l.trim();
    if (/^>\s*\[!/.test(t)) { skip = true; continue; }
    if (skip && t.startsWith('>')) continue; skip = false;
    if (t.startsWith('|') || /^#+\s/.test(t) || /^-{3,}$/.test(t) || /^!\[/.test(t)) continue;
    out.push(l);
  }
  return out.join('\n');
}
function noteType(n) { const m = n.body.match(/^>\s*#{6}\s*(.+)$/m); return m ? m[1].trim() : ''; }
function snippet(n) { const t = plain(prose(n.body)); return t.length > 120 ? t.slice(0, 118) + '…' : t; }
function noteItem(n, extra) { const ty = n.size ? noteType(n) : ''; return `<li><a href="#n/${encodeURIComponent(n.path)}"${n.size === 0 ? ' class="empty"' : ''}><span class="nt">${esc(n.title)}</span><small>${ty ? `<span class="pill">${esc(ty)}</span>` : ''}${extra ?? (n.size === 0 ? 'Nota ancora vuota' : esc(snippet(n)))}</small></a></li>`; }

function vHome() {
  setTab('home');
  const rec = store.get('recent', []).map(p => S.notes.get(p)).filter(Boolean);
  const legg = [...S.notes.values()].filter(n => /^(leggenda|mito|la testa)/i.test(n.title)).sort((a, b) => a.title.localeCompare(b.title));
  const full = [...S.notes.values()].filter(n => n.size > 0).length;
  const last = store.get('lastSync', 0);
  view.innerHTML = `<h1>Zanterra</h1>
  <p class="small">${S.notes.size} note consultabili, ${full} con contenuto. ${last ? 'Ultimo aggiornamento: ' + new Date(last).toLocaleString('it-IT', { dateStyle: 'medium', timeStyle: 'short' }) + '.' : ''}</p>
  ${rec.length ? `<h2>Aperte di recente</h2><ul class="list">${rec.slice(0, 6).map(n => noteItem(n)).join('')}</ul>` : ''}
  <h2>Leggende e miti</h2><ul class="list">${legg.map(n => noteItem(n)).join('') || '<li class="small">Nessuna</li>'}</ul>
  <h2>Da dove cominciare</h2><div class="card"><a href="#esplora">Esplora tutte le cartelle</a> · <a href="#cronologia">Apri la cronologia</a></div>`;
}

function vNote(path) {
  setTab('');
  const n = S.notes.get(path);
  if (!n) { view.innerHTML = `<h1>Nota non disponibile</h1><p class="small">Questa nota non esiste più oppure è esclusa dall'app.</p><a href="#">Torna all'inizio</a>`; return; }
  recent(path);
  const folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : 'Cartella principale';
  const back = [...(S.links.get(path) || [])].map(p => S.notes.get(p)).filter(Boolean).sort((a, b) => a.title.localeCompare(b.title));
  view.innerHTML = `<div class="crumb">${esc(folder)}</div><h1>${esc(n.title)}</h1>
  <article class="note">${n.size === 0 || !n.body.trim() ? '<p class="vuota">Questa nota è ancora vuota.</p>' : renderMD(n.body)}</article>
  ${back.length ? `<h2>Citata in</h2><ul class="list">${back.map(b => noteItem(b, '')).join('')}</ul>` : ''}`;
  hydrateImages(view); window.scrollTo(0, 0);
  const fb = document.createElement('button'); fb.id = 'fab'; fb.className = 'fab'; fb.setAttribute('aria-label', 'Modifica la nota'); fb.innerHTML = '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M14 6l4 4"/></svg>'; fb.onclick = () => startEdit(path); document.body.appendChild(fb);
}

function vSearch(q) {
  setTab('');
  const t = norm(q); if (!t) { location.hash = ''; return; }
  const words = t.split(/\s+/).filter(Boolean);
  const res = [];
  for (const n of S.notes.values()) {
    const tt = norm(n.title); let score = 0;
    if (words.every(w => tt.includes(w))) score += 10 + (tt === t ? 10 : 0);
    if (words.every(w => n.text.includes(w))) score += 1 + words.reduce((a, w) => a + Math.min(5, n.text.split(w).length - 1), 0) / 10;
    if (score) res.push({ n, score });
  }
  res.sort((a, b) => b.score - a.score || a.n.title.localeCompare(b.n.title));
  const snip = n => { const i = n.text.indexOf(words[0]); if (i < 0) return esc(snippet(n)); const raw = plain(prose(n.body)); const nt = norm(raw); const j = Math.max(0, nt.indexOf(words[0]) - 50); let s = raw.slice(j, j + 140); s = esc(s); for (const w of words) s = s.replace(new RegExp('(' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'ig'), '<mark class="hit">$1</mark>'); return (j ? '…' : '') + s + '…'; };
  view.innerHTML = `<h1>Ricerca</h1><p class="small">${res.length} risultati per «${esc(q)}»</p><ul class="list">${res.slice(0, 80).map(r => noteItem(r.n, snip(r.n))).join('')}</ul>`;
}

function vExplore() {
  setTab('esplora');
  const root = { dirs: new Map(), notes: [] };
  for (const n of S.notes.values()) { const parts = n.path.split('/'); let cur = root; for (const p of parts.slice(0, -1)) { if (!cur.dirs.has(p)) cur.dirs.set(p, { dirs: new Map(), notes: [] }); cur = cur.dirs.get(p); } cur.notes.push(n); }
  const count = d => d.notes.length + [...d.dirs.values()].reduce((a, x) => a + count(x), 0);
  const draw = (d, depth) => [...d.dirs.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([k, v]) => `<details${depth === 0 && k === 'ZANTERRA' ? ' open' : ''}><summary>${esc(k)} <span class="small">(${count(v)})</span></summary><ul>${draw(v, depth + 1)}</ul></details>`).join('') +
    `<ul class="list">${d.notes.sort((a, b) => a.title.localeCompare(b.title)).map(n => noteItem(n, n.size === 0 ? 'Nota ancora vuota' : '')).join('')}</ul>`;
  view.innerHTML = `<h1>Esplora</h1>${ED.unlocked ? '<p><button class="btn sm" id="nn">+ Nuova nota</button></p>' : ''}${draw(root, 0)}`;
  const nb = $('#nn'); if (nb) nb.onclick = () => newNote('');
}

/* ---------- cronologia ---------- */
const TL = { cats: new Set(CATS), certs: new Set(Object.keys(CERT)), serie: '', q: '' };
function parseDate(str) {
  if (str == null) return null; const s = String(str).trim(); if (!s) return null; if (/^mito$/i.test(s)) return { era: 'M' };
  const m = s.match(/^(?:(\d{1,2})\s+)?(?:([A-Za-zÀ-ÿ]+)\s+)?(-?\d+)\s+([0-9]*[A-Za-z]+)$/); if (!m) return null;
  let mo = null; if (m[2]) { const i = MONTHS.findIndex(x => norm(x) === norm(m[2])); if (i < 0) return null; mo = i + 1; }
  return { era: m[4].toUpperCase(), y: +m[3], m: mo, g: m[1] ? +m[1] : null };
}
function splitRow(l) { const s = l.replace(/\[\[[^\]]*\]\]/g, x => x.replace(/\|/g, '\u0001')); return s.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim().replace(/\u0001/g, '|')); }
function tableUnder(text, h) {
  const L = text.split('\n'); const i = L.findIndex(l => new RegExp('^#+\\s*' + h, 'i').test(l.trim())); if (i < 0) return [];
  const rows = []; let st = false; for (let j = i + 1; j < L.length; j++) { const l = L[j].trim(); if (/^#/.test(l)) break; if (l.startsWith('|')) { st = true; rows.push(splitRow(l)); } else if (st && l) break; }
  return rows.filter(r => !r.every(c => /^:?-{2,}:?$/.test(c) || c === '')).slice(1);
}
function cronoData() {
  const tn = S.notes.get(TABLE_NOTE); let eras = [], ev = [];
  if (tn) {
    eras = tableUnder(tn.body, 'Ere').map(r => ({ id: r[0].toUpperCase(), nome: r[1] || r[0], len: parseInt(r[2], 10) || 300, stima: /stima/i.test(r[2] || '') }));
    for (const r of tableUnder(tn.body, 'Eventi')) {
      const [ini, fine, t, tema, fonte, serie, nota, d] = r; const a = parseDate(ini); if (!t || !a) continue; const b = parseDate(fine);
      const f = norm(fonte); ev.push({ t, a, b, c: CATS.find(c => norm(c) === norm(tema)) || 'Storia', cert: f.startsWith('doc') ? 'certo' : f.startsWith('legg') ? 'leggenda' : 'tradizione', appr: f.includes('approssim'), serie: serie || '', nota: (nota.match(/\[\[([^\]|#]+)/) || [])[1] || '', d: d || '' });
    }
  }
  for (const n of S.notes.values()) {
    if (n.fm.cronologia == null) continue; const a = parseDate(n.fm.cronologia); if (!a) continue; const f = norm(n.fm.fonte || '');
    const e = { t: n.fm.evento || n.title, a, b: parseDate(n.fm.cronologia_fine), c: CATS.find(c => norm(c) === norm(n.fm.tema)) || 'Storia', cert: f.startsWith('doc') ? 'certo' : f.startsWith('legg') ? 'leggenda' : 'tradizione', appr: f.includes('approssim') || n.fm.approssimata === true, serie: n.fm.serie || '', nota: n.path, d: n.fm.descrizione || '' };
    const i = ev.findIndex(x => norm(x.t) === norm(e.t)); if (i >= 0) ev[i] = e; else ev.push(e);
  }
  if (!eras.length) eras = [['M', 60], ['VD', 100], ['1E', 300], ['2E', 400], ['3E', 300], ['4E', 300], ['5E', 300], ['6E', 650]].map(([id, len]) => ({ id, nome: id, len, stima: id !== 'VD' }));
  eras.forEach(e => { if (e.id === 'VD') e.start = -e.len; });
  const ei = Object.fromEntries(eras.map((e, i) => [e.id, i]));
  ev = ev.filter(e => e.a.era in ei);
  const key = e => (e.a.y ?? 0) + ((e.a.m || 1) - 1) / 20 + ((e.a.g || 1) - 1) / 420;
  ev.forEach((e, i) => { e.i = i; });
  ev.sort((x, y) => ei[x.a.era] - ei[y.a.era] || (x.a.era === 'M' ? x.i - y.i : key(x) - key(y)));
  const my = ev.filter(e => e.a.era === 'M'); my.forEach((e, i) => { e.p = (i + 0.5) / my.length; });
  ev.forEach((e, i) => { e.id = i; });
  return { eras, ev, ei };
}
function dstr(d) { if (!d) return ''; if (d.era === 'M') return 'Tempo mitico'; if (d.era === 'VD') return d.y === 0 ? "Anno 0, l'Ascesa" : `${Math.abs(d.y)} anni prima dell'Ascesa`; return `${d.g ? d.g + ' ' : ''}${d.m ? MONTHS[d.m - 1] + ' ' : ''}${d.y} ${d.era}`; }
/* ---------- linea del tempo orizzontale ---------- */
const LV = { k: 1, tx: 0, equal: true, sel: null, cmpA: '', cmpB: '', align: false };
function lineView(host, eras, all, items, ei) {
  const R = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII', 'XIII'];
  const short = e => e.id === 'M' ? 'Mito' : e.id === 'VD' ? 'Veri Dei' : ((m => m ? (R[+m[1]] || m[1]) + ' Era' : e.id)(e.id.match(/^(\d+)E$/)));
  const widths = () => eras.map(e => LV.equal ? 100 : e.len);
  const cum = () => { let c = 0; return widths().map(x => { const r = c; c += x; return r; }); };
  const total = () => widths().reduce((a, b) => a + b, 0);
  const fr = d => (d.y ?? 0) + ((d.m ? d.m - 1 : 0) * 21 + (d.g ? d.g - 1 : 0)) / 420;
  const endD = e => e.b && e.b.era === e.a.era ? e.b : e.a;
  const fIn = (e, end) => { const er = eras[ei[e.a.era]]; if (e.a.era === 'M') return e.p; return Math.max(0, Math.min(1, (fr(end ? endD(e) : e.a) - (er.start ?? 0)) / er.len)); };
  const U = (e, end) => { const i = ei[e.a.era]; return cum()[i] + fIn(e, end) * widths()[i]; };
  const absY = (e, end) => { const i = ei[e.a.era]; if (e.a.era === 'M') return null; let s = 0; for (let j = 1; j < i; j++) s += eras[j].len; return s + fr(end ? endD(e) : e.a) - (eras[i].start ?? 0); };
  const isSpan = e => e.b && e.b.era === e.a.era && fr(e.b) !== fr(e.a);
  const niceStep = px => [1, 2, 5, 10, 20, 25, 50, 100, 200, 500].find(s => s * px >= 70) || 1000;
  host.innerHTML = `<div class="lvbar"><div class="grp"><button class="btn sm" id="lzo" aria-label="Riduci zoom">−</button><button class="btn sm" id="lzi" aria-label="Aumenta zoom">+</button><button class="btn sm" id="lzr">Tutto</button></div>
   <div class="grp"><button class="btn sm" id="lse" aria-pressed="${LV.equal}">Ere uguali</button><button class="btn sm" id="lsp" aria-pressed="${!LV.equal}">Proporzionale</button></div></div>
   <div class="chips" id="ler">${eras.map((e, i) => `<button class="chip" data-era="${i}">${esc(short(e))}</button>`).join('')}</div>
   <div class="lfig" id="lfig"><svg id="lsvg"></svg></div>
   <p class="small">Trascina per scorrere, pizzica o usa +/− per lo zoom, tocca un evento. Le ere senza durata definita usano una stima; il bordo tratteggiato indica una data indicativa. In orizzontale si vede meglio.</p>
   <div id="ldet"></div>
   <h2>Confronta</h2>
   <label>Primo evento o serie<select id="lca"></select></label><label>Secondo evento o serie<select id="lcb"></select></label>
   <div class="grp"><button class="btn sm" id="lal0" aria-pressed="${!LV.align}">Stessa scala</button><button class="btn sm" id="lal1" aria-pressed="${LV.align}">Allinea gli inizi</button></div>
   <div class="lfig" id="lcw" style="margin-top:10px"><svg id="lcmp"></svg></div><div class="lstats" id="lst"></div><p class="small" id="lcn"></p>`;
  const fig = host.querySelector('#lfig'), svg = host.querySelector('#lsvg');
  const LG = () => fig.clientWidth < 520 ? 78 : 100;
  const plotW = () => Math.max(100, fig.clientWidth - LG() - 8);
  const X = u => LG() + (u / total()) * plotW() * LV.k + LV.tx;
  const clamp = () => { const w = plotW(); LV.tx = Math.min(0, Math.max(w - w * LV.k, LV.tx)); };
  const setK = (nk, px, u) => { nk = Math.max(1, Math.min(400, nk)); if (u == null) u = (px - LG() - LV.tx) / (plotW() * LV.k); LV.k = nk; LV.tx = px - LG() - u * plotW() * nk; clamp(); draw(); };
  const zoomTo = (u0, u1) => { const w = plotW(); LV.k = Math.max(1, Math.min(400, total() / Math.max(u1 - u0, 1e-6) * 0.92)); LV.tx = -(u0 / total()) * w * LV.k + w * 0.04; clamp(); draw(); };
  /* Eventi che fanno parte di qualcosa: in ogni serie l'evento con la durata più lunga fa da contenitore,
     e gli eventi della stessa serie che cominciano durante il suo arco vengono disegnati al suo interno.
     Da lontano compaiono come piccoli segni sotto la barra; quando il contenitore è abbastanza largo
     si apre e mostra gli eventi interni con il loro nome. */
  const key = (e, end) => { const d = end ? endD(e) : e.a; return ei[d.era] * 1e5 + fr(d) + 5e4; };
  const prec = d => d.m ? (d.g ? 1 / 420 : 1 / 20) : 1;
  const groups = new Map(), inner = new Set();
  { const bySer = new Map(); for (const e of items) if (e.serie && e.a.era !== 'M') { if (!bySer.has(e.serie)) bySer.set(e.serie, []); bySer.get(e.serie).push(e); }
    for (const es of bySer.values()) { const sp = es.filter(isSpan); if (!sp.length || es.length < 2) continue;
      const par = sp.reduce((a, b) => key(b, true) - key(b) > key(a, true) - key(a) ? b : a), p0 = key(par), p1 = key(par, true);
      const kids = es.filter(e => e !== par && key(e) <= p1 && key(e) + prec(e.a) > p0); if (!kids.length) continue;
      groups.set(par.id, kids); kids.forEach(k => inner.add(k.id)); } }
  function draw() {
    const W = fig.clientWidth; if (!W) return; const lg = LG(), TOP = 44, ROW = 24, OPEN = 240;
    const lanes = []; let y = TOP + 6; const placed = [];
    const mk = e => { const x0 = X(U(e)), x1 = Math.max(X(U(e, true)), x0); return { e, x0, x1, lw: Math.min(220, e.t.length * 6.3 + 12) }; };
    for (const c of CATS.filter(c => TL.cats.has(c))) {
      const its = items.filter(e => e.c === c && !inner.has(e.id)).map(e => {
        const it = mk(e), kids = groups.get(e.id);
        it.k = 1; it.gx0 = it.x0; it.gx1 = it.x1; it.end0 = it.x1 + (it.x1 - it.x0 > it.lw ? 0 : it.lw);
        if (kids) {
          it.kids = kids.map(mk); it.gx0 = Math.min(it.x0, ...it.kids.map(k => k.x0)); it.gx1 = Math.max(it.x1, ...it.kids.map(k => k.x1));
          it.open = it.gx1 - it.gx0 > OPEN;
          if (it.open) { const se = []; for (const k of it.kids.sort((a, b) => a.x0 - b.x0)) { let r = se.findIndex(v => v < k.x0 - 6); if (r < 0 && se.length < 16) { r = se.length; se.push(-1e9); } if (r < 0) { r = se.indexOf(Math.min(...se)); k.hide = true; } k.sub = r; se[r] = Math.max(se[r], k.x1 + (k.hide || k.x1 - k.x0 > k.lw ? 0 : k.lw)); }
            it.k = 1 + se.length; it.subEnds = se; }
        }
        return it; }).filter(it => it.gx1 + it.lw >= lg - 2 && it.gx0 <= W + 2).sort((a, b) => a.gx0 - b.gx0);
      const ends = [];
      for (const it of its) {
        const free = r => { for (let j = r; j < r + it.k; j++) if ((ends[j] ?? -1e9) >= it.gx0 - 6) return false; return true; };
        let r = -1; for (let t = 0; t <= ends.length; t++) if (free(t)) { r = t; break; }
        if (r + it.k > 10 && it.k === 1) { const m = Math.min(...ends); r = ends.indexOf(m); it.hide = true; }
        it.row = r;
        for (let j = 0; j < it.k; j++) { const v = j === 0 ? Math.max(it.gx1, it.hide ? it.x1 : it.end0) : Math.max(it.gx1, it.subEnds[j - 1]); ends[r + j] = Math.max(ends[r + j] ?? -1e9, v); }
      }
      const rows = Math.max(1, ends.length); lanes.push({ c, y, h: rows * ROW + 8 });
      its.forEach(it => { it.top = y + 6 + it.row * ROW; it.y = it.top + ROW / 2; placed.push(it); }); y += rows * ROW + 8;
    }
    const H = Math.max(y + 10, 200); svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.style.height = H + 'px';
    const cu = cum(), wd = widths(); let o = '';
    eras.forEach((er, i) => {
      const x0 = X(cu[i]), x1 = X(cu[i] + wd[i]); if (x1 < lg || x0 > W) return; const a = Math.max(x0, lg), b = Math.min(x1, W);
      o += `<rect x="${a}" y="0" width="${Math.max(0, b - a)}" height="${H}" class="${i % 2 ? 'le2' : 'le1'}"/><line x1="${x0}" x2="${x0}" y1="0" y2="${H}" class="lel"/>`;
      if (b - a > 54) o += `<text x="${Math.max(a + 5, Math.min((a + b) / 2 - 36, b - 80))}" y="18" class="len">${esc(b - a > 150 ? er.nome : short(er))}</text>`;
      if (er.id !== 'M') { const ppy = (x1 - x0) / er.len, st = niceStep(ppy); if (ppy * st < x1 - x0) { const s0 = er.start ?? 0; for (let v = Math.ceil(s0 / st) * st; v <= s0 + er.len; v += st) { const tx = x0 + (v - s0) * ppy; if (tx < lg + 4 || tx > W - 4) continue; o += `<line x1="${tx}" x2="${tx}" y1="26" y2="${H}" class="ltk"/><text x="${tx + 3}" y="36" class="ltl">${v}</text>`; } } }
    });
    lanes.forEach(l => { o += `<line x1="${lg}" x2="${W}" y1="${l.y}" y2="${l.y}" class="ltk"/>`; });
    const evg = (it, sm) => {
      const e = it.e, col = COL[e.c], sel = LV.sel === e.id, op = TL.serie && e.serie !== TL.serie ? .18 : 1, dash = e.appr ? 'stroke-dasharray="3 2"' : '', h = sm ? 10 : 12, r = h / 2;
      let g = `<g data-id="${e.id}" opacity="${op}">`;
      g += it.x1 - it.x0 > 3 ? `<rect x="${it.x0}" y="${it.y - r}" width="${it.x1 - it.x0}" height="${h}" rx="${r}" fill="${col}" fill-opacity="${e.cert === 'certo' ? .95 : .55}" stroke="${sel ? 'var(--ink)' : col}" stroke-width="${sel ? 2 : 1}" ${dash}/>`
        : `<rect x="${it.x0 - r}" y="${it.y - r}" width="${h}" height="${h}" transform="rotate(45 ${it.x0} ${it.y})" fill="${col}" fill-opacity="${e.cert === 'certo' ? 1 : .6}" stroke="${sel ? 'var(--ink)' : col}" stroke-width="${sel ? 2.5 : 1}" ${dash}/>`;
      g += `<rect x="${it.x0 - 12}" y="${it.y - 12}" width="${Math.max(24, it.x1 - it.x0 + 24)}" height="24" fill="transparent"/>`;
      if (!it.hide) { const inside = it.x1 - it.x0 > it.lw; g += `<text x="${inside ? it.x0 + 8 : it.x1 + 10}" y="${it.y + 4}" class="${inside ? 'lin' : 'lout'}${sm ? ' lsm' : ''}"${sel ? ' font-weight="700"' : ''}>${esc(e.t)}</text>`; }
      return g + '</g>';
    };
    for (const it of placed) {
      const col = COL[it.e.c], op = TL.serie && it.e.serie !== TL.serie ? .18 : 1;
      if (it.kids && it.open) {
        o += `<rect x="${it.gx0 - 6}" y="${it.top + 1}" width="${it.gx1 - it.gx0 + 12}" height="${it.k * ROW - 2}" rx="9" fill="${col}" fill-opacity=".09" stroke="${col}" stroke-opacity=".45" opacity="${op}"/>`;
        o += evg(it);
        for (const k of it.kids) { k.y = it.top + ROW * (1 + k.sub) + ROW / 2; o += evg(k, true); }
      } else {
        o += evg(it);
        if (it.kids) for (const k of it.kids) { const kc = COL[k.e.c], ky = it.y + 9, kop = TL.serie && k.e.serie !== TL.serie ? .18 : 1;
          o += `<g data-id="${k.e.id}" opacity="${kop}">` + (k.x1 - k.x0 > 3 ? `<rect x="${k.x0}" y="${ky - 2}" width="${k.x1 - k.x0}" height="4" rx="2" fill="${kc}"/>` : `<rect x="${k.x0 - 3}" y="${ky - 3}" width="6" height="6" transform="rotate(45 ${k.x0} ${ky})" fill="${kc}" stroke="var(--bg)" stroke-width="1"/>`) + `<rect x="${k.x0 - 6}" y="${ky - 6}" width="${Math.max(12, k.x1 - k.x0 + 12)}" height="12" fill="transparent"/></g>`; }
      }
    }
    o += `<rect x="0" y="0" width="${lg}" height="${H}" fill="var(--bg)"/><line x1="${lg}" x2="${lg}" y1="0" y2="${H}" class="ltk"/>`;
    lanes.forEach(l => { o += `<circle cx="13" cy="${l.y + l.h / 2}" r="5" fill="${COL[l.c]}"/><text x="23" y="${l.y + l.h / 2 + 4}" class="lln">${l.c}</text>`; });
    if (!lanes.length) o += `<text x="${lg + 16}" y="${TOP + 36}" class="ltl">Nessun tema selezionato.</text>`;
    svg.innerHTML = o;
  }
  function detail() {
    const d = host.querySelector('#ldet'); if (LV.sel == null || !all[LV.sel]) { d.innerHTML = ''; return; }
    const e = all[LV.sel], tgt = e.nota ? resolve(e.nota) : null;
    d.innerHTML = `<div class="card"><span class="tag" style="--c:${COL[e.c]}">${e.c}</span><h3 style="margin:6px 0">${esc(e.t)}</h3>
     <p class="small" style="margin:0">${esc(dstr(e.a))}${isSpan(e) ? ' → ' + esc(dstr(e.b)) : ''} · ${CERT[e.cert]}${e.appr ? ', data indicativa' : ''}${e.serie ? ' · ' + esc(e.serie) : ''}</p>
     ${e.d ? `<p>${esc(e.d)}</p>` : ''}${groups.has(e.id) ? `<p class="small" style="margin:8px 0 4px">Eventi al suo interno (${groups.get(e.id).length}), avvicina lo zoom per vederli con il nome:</p><ul class="list evl lin-k">${groups.get(e.id).map(k => `<li><span data-k="${k.id}"><span class="dot" style="--c:${COL[k.c]}"></span><b>${esc(k.t)}</b><small>${esc(dstr(k.a))}${isSpan(k) ? ' → ' + esc(dstr(k.b)) : ''}</small></span></li>`).join('')}</ul>` : ''}${[...groups].some(([, ks]) => ks.includes(e)) ? `<p class="small" style="margin:6px 0">Fa parte di: <b>${esc(all[[...groups].find(([, ks]) => ks.includes(e))[0]].t)}</b></p>` : ''}<div class="grp">${tgt ? `<a class="btn pri sm" href="#n/${encodeURIComponent(tgt)}">Apri nota</a>` : ''}<button class="btn sm" data-c="a">Confronta come primo</button><button class="btn sm" data-c="b">come secondo</button><button class="btn sm" data-c="x">Chiudi</button></div></div>`;
    d.querySelectorAll('[data-k]').forEach(n => { n.style.cursor = 'pointer'; n.onclick = () => { LV.sel = +n.dataset.k; draw(); detail(); }; });
    d.querySelector('.grp').onclick = ev => { const b = ev.target.closest('[data-c]'); if (!b) return; const c = b.dataset.c; if (c === 'x') { LV.sel = null; draw(); detail(); return; } const v = 'e:' + e.id; if (c === 'a') LV.cmpA = v; else LV.cmpB = v; fillCmp(); cmp(); host.querySelector('#lca').scrollIntoView({ block: 'center', behavior: 'smooth' }); };
  }
  const series = [...new Set(all.map(e => e.serie).filter(Boolean))];
  function fillCmp() {
    const o = '<option value="">Scegli…</option><optgroup label="Serie">' + series.map(s => `<option value="s:${esc(s)}">${esc(s)}</option>`).join('') + '</optgroup><optgroup label="Eventi">' + all.filter(e => e.a.era !== 'M').map(e => `<option value="e:${e.id}">${esc(e.t)}</option>`).join('') + '</optgroup>';
    for (const [id, k] of [['#lca', 'cmpA'], ['#lcb', 'cmpB']]) { const s = host.querySelector(id); s.innerHTML = o; s.value = LV[k]; }
  }
  function span(v) {
    if (!v) return null;
    if (v.startsWith('s:')) { const s = v.slice(2), es = all.filter(e => e.serie === s && e.a.era !== 'M'); if (!es.length) return null; return { name: s, a: Math.min(...es.map(e => absY(e))), b: Math.max(...es.map(e => absY(e, true))), es, est: es.some(e => e.appr) }; }
    const e = all[+v.slice(2)]; return e ? { name: e.t, a: absY(e), b: absY(e, true), es: [e], est: !!e.appr } : null;
  }
  function cmp() {
    const s = host.querySelector('#lcmp'), W = host.querySelector('#lcw').clientWidth; if (!W) return;
    const fmt = n => { n = Math.abs(n); return n < 1 ? Math.round(n * 420) + ' giorni' : (n < 10 ? n.toFixed(1).replace('.', ',') : Math.round(n)) + ' anni'; };
    const lab = v => { let a = 0; for (let j = 1; j < eras.length; j++) { const L2 = eras[j].len; if (v <= a + L2 || j === eras.length - 1) { const y = Math.round(v - a + (eras[j].start ?? 0)); return eras[j].id === 'VD' ? String(y) : short(eras[j]).replace(' Era', '') + '·' + y; } a += L2; } return ''; };
    const A = span(LV.cmpA), B = span(LV.cmpB);
    if (!A || !B) { s.setAttribute('viewBox', `0 0 ${W} 60`); s.style.height = '60px'; s.innerHTML = `<text x="12" y="34" class="ltl">Scegli due eventi o due serie.</text>`; host.querySelector('#lst').innerHTML = ''; host.querySelector('#lcn').textContent = ''; return; }
    const sets = [A, B].map(x => ({ ...x, o: LV.align ? x.a : 0 })); const lo = Math.min(...sets.map(x => x.a - x.o)), hi = Math.max(...sets.map(x => x.b - x.o)), pad = Math.max((hi - lo) * .06, .5);
    const L = 12, Rr = W - 12, sx = v => L + (v - (lo - pad)) / ((hi + pad) - (lo - pad)) * (Rr - L), H = 170; let o = '';
    const st = niceStep((Rr - L) / ((hi - lo + 2 * pad) || 1) * 1.4);
    for (let v = Math.ceil((lo - pad) / st) * st; v <= hi + pad; v += st) { const x = sx(v); o += `<line x1="${x}" x2="${x}" y1="10" y2="${H - 22}" class="ltk"/><text x="${x}" y="${H - 6}" text-anchor="middle" class="ltl">${LV.align ? '+' + Math.round(v) : esc(lab(v))}</text>`; }
    sets.forEach((x, i) => { const y = 34 + i * 58, c = i ? '#18a862' : '#c99210', x0 = sx(x.a - x.o), x1 = sx(x.b - x.o);
      o += `<text x="12" y="${y - 12}" class="lln">${esc(x.name)}</text>` + (x1 - x0 > 3 ? `<rect x="${x0}" y="${y - 7}" width="${x1 - x0}" height="14" rx="7" fill="${c}"/>` : `<rect x="${x0 - 6}" y="${y - 6}" width="12" height="12" transform="rotate(45 ${x0} ${y})" fill="${c}"/>`);
      x.es.forEach(e => { const ex = sx(absY(e) - x.o); o += `<line x1="${ex}" x2="${ex}" y1="${y + 9}" y2="${y + 16}" stroke="${c}" stroke-width="2"/>`; }); });
    s.setAttribute('viewBox', `0 0 ${W} ${H}`); s.style.height = H + 'px'; s.innerHTML = o;
    const dA = A.b - A.a, dB = B.b - B.a, gap = B.a - A.a, ov = Math.max(0, Math.min(A.b, B.b) - Math.max(A.a, B.a));
    host.querySelector('#lst').innerHTML = `<div><span>Durata · ${esc(A.name)}</span><b>${dA ? fmt(dA) : 'un giorno'}</b></div><div><span>Durata · ${esc(B.name)}</span><b>${dB ? fmt(dB) : 'un giorno'}</b></div><div><span>Tra i due inizi</span><b>${gap ? fmt(gap) : 'stesso momento'}</b></div><div><span>${ov > 0 ? 'Sovrapposizione' : 'Rapporto di durata'}</span><b>${ov > 0 ? fmt(ov) : (dA && dB ? (Math.max(dA, dB) / Math.min(dA, dB)).toFixed(1).replace('.', ',') + '×' : '—')}</b></div>`;
    let est = A.est || B.est; { const l = Math.min(A.a, B.a), h = Math.max(A.a, B.a); let a = 0; for (let j = 1; j < eras.length; j++) { const e0 = a, e1 = a + eras[j].len; if (e1 > l && e0 < h && eras[j].stima && !(l >= e0 && h <= e1)) est = true; a = e1; } }
    host.querySelector('#lcn').textContent = (gap > 0 ? `«${B.name}» comincia ${fmt(gap)} dopo «${A.name}». ` : gap < 0 ? `«${B.name}» comincia ${fmt(gap)} prima di «${A.name}». ` : '') + (est ? 'Il calcolo attraversa ere di durata stimata o date indicative: prendilo come orientativo.' : '');
  }
  /* gesti */
  const pts = new Map(); let g0 = null, moved = false;
  let downT = null;
  svg.addEventListener('pointerdown', ev => { downT = pts.size ? null : ev.target.closest('[data-id]'); svg.setPointerCapture(ev.pointerId); pts.set(ev.pointerId, ev.clientX); moved = false;
    const xs = [...pts.values()], r = svg.getBoundingClientRect();
    g0 = xs.length === 1 ? { x: xs[0], tx: LV.tx } : { d: Math.abs(xs[0] - xs[1]) || 1, k: LV.k, mid: (xs[0] + xs[1]) / 2 - r.left, u: ((xs[0] + xs[1]) / 2 - r.left - LG() - LV.tx) / (plotW() * LV.k) }; });
  svg.addEventListener('pointermove', ev => { if (!pts.has(ev.pointerId) || !g0) return; pts.set(ev.pointerId, ev.clientX); const xs = [...pts.values()];
    if (xs.length >= 2 && g0.d) { moved = true; setK(g0.k * Math.abs(xs[0] - xs[1]) / g0.d, g0.mid, g0.u); }
    else if (xs.length === 1 && g0.x != null) { const dx = xs[0] - g0.x; if (Math.abs(dx) > 4) moved = true; LV.tx = g0.tx + dx; clamp(); draw(); } });
  const up = ev => { if (ev.type === 'pointerup' && pts.size === 1 && !moved && downT) { LV.sel = +downT.dataset.id; draw(); detail(); host.querySelector('#ldet').scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } pts.delete(ev.pointerId); const xs = [...pts.values()]; g0 = xs.length === 1 ? { x: xs[0], tx: LV.tx } : null; };
  svg.addEventListener('pointerup', up); svg.addEventListener('pointercancel', up);
  fig.addEventListener('wheel', ev => { ev.preventDefault(); const r = svg.getBoundingClientRect(); if (Math.abs(ev.deltaX) > Math.abs(ev.deltaY)) { LV.tx -= ev.deltaX; clamp(); draw(); } else setK(LV.k * (ev.deltaY < 0 ? 1.25 : .8), ev.clientX - r.left); }, { passive: false });
  host.querySelector('#lzi').onclick = () => setK(LV.k * 1.6, plotW() / 2 + LG());
  host.querySelector('#lzo').onclick = () => setK(LV.k / 1.6, plotW() / 2 + LG());
  host.querySelector('#lzr').onclick = () => { LV.k = 1; LV.tx = 0; draw(); };
  const scale = eq => { LV.equal = eq; LV.k = 1; LV.tx = 0; host.querySelector('#lse').setAttribute('aria-pressed', eq); host.querySelector('#lsp').setAttribute('aria-pressed', !eq); draw(); };
  host.querySelector('#lse').onclick = () => scale(true); host.querySelector('#lsp').onclick = () => scale(false);
  host.querySelector('#ler').onclick = ev => { const b = ev.target.closest('[data-era]'); if (!b) return; const i = +b.dataset.era, cu = cum(), w = widths(); zoomTo(cu[i], cu[i] + w[i]); };
  host.querySelector('#lca').onchange = ev => { LV.cmpA = ev.target.value; cmp(); };
  host.querySelector('#lcb').onchange = ev => { LV.cmpB = ev.target.value; cmp(); };
  host.querySelector('#lal0').onclick = () => { LV.align = false; host.querySelector('#lal0').setAttribute('aria-pressed', true); host.querySelector('#lal1').setAttribute('aria-pressed', false); cmp(); };
  host.querySelector('#lal1').onclick = () => { LV.align = true; host.querySelector('#lal0').setAttribute('aria-pressed', false); host.querySelector('#lal1').setAttribute('aria-pressed', true); cmp(); };
  if (!LV.cmpA && series.includes('Guerra elfica')) LV.cmpA = 's:Guerra elfica';
  if (!LV.cmpB && series.includes('Grande Guerra')) LV.cmpB = 's:Grande Guerra';
  fillCmp();
  if (lineView.ro) lineView.ro.disconnect();
  lineView.ro = new ResizeObserver(() => { clamp(); draw(); cmp(); }); lineView.ro.observe(fig);
  return { focusSerie(s) { const es = all.filter(e => e.serie === s); if (!es.length) return; const u0 = Math.min(...es.map(e => U(e))), u1 = Math.max(...es.map(e => U(e, true))); const p = Math.max((u1 - u0) * .15, total() / 400); zoomTo(u0 - p, u1 + p); }, redraw() { draw(); detail(); cmp(); } };
}

/* ---------- calendario: vista a mese e a giorno, con lune, soli ed eventi ---------- */
/* Anno di 20 mesi da 21 giorni (3 settimane da 7), 5 mesi per stagione; l'anno comincia in primavera.
   Soli: Edan e Irime orbitano l'uno attorno all'altro in 52,5 giorni, nello stesso verso in cui Èon gira attorno a
   entrambi (420 giorni). Visti da Èon si allineano in media ogni 30 giorni, alternando chi sta davanti; l'orbita è
   appena inclinata, quindi solo gli allineamenti vicini al 5 Alebris (Edan copre Irime) e al 5 Pruno (Irime passa
   davanti a Edan, anello d'oro) possono essere eclissi. Verde Vespro solo nei mesi centrali dell'inverno (Argenio, Silenio, Irimel).
   Lune: si leggono dalla tabella "Lune" della nota "Cose utili/Calendario.md". */
const CAL_NOTE = 'Cose utili/Calendario.md';
const SEASONS = ['Primavera', 'Estate', 'Autunno', 'Inverno'];
/* rif: giorno dell'anno del nodo estivo (5 Alebris). Gli allineamenti oscillano di ±amp giorni attorno alla
   data media con un periodo di per anni (risonanza tra i soli e l'orbita di Èon); l'eclissi avviene solo se
   l'allineamento cade entro ±fin giorni dal nodo, altrimenti quell'anno i soli si sfiorano soltanto. */
const SOLI = { allin: 30, rif: 110, deriva: 1000, amp: 4, per: 13, fin: 3, presente: { era: '6E', y: 620 } };
const CAL_DEF = {
  lune: [{ nome: 'Kalistra', ciclo: 640, sf: 210, col: '#7a6e8a' }, { nome: 'Emara', ciclo: 22.4, sf: 5, col: '#d39a92' }, { nome: 'Argena', ciclo: 25.7, sf: 13, col: '#d3e3f0' }], prova: true
};
const CAL = { era: null, y: null, m: 1, d: 1, view: 'mese' };
/* Eclissi di sole causate dalle lune: possibili solo alla luna nuova e vicino ai nodi dell'orbita della luna,
   che si ripresentano ogni mezzo "anno delle eclissi" (ecl) con una finestra di ±fin giorni.
   Kalistra (la prima luna, grande e lenta) può coprire del tutto Irime ma non Edan; le lune piccole fanno
   eclissi parziali su Irime e quasi impercettibili su Edan. */
const MOON_ECL = [{ ecl: 600, fin: 30, irime: 'totale', edan: 'parziale' }, { ecl: 380, fin: 6, irime: 'parziale', edan: 'quasi impercettibile' }, { ecl: 395, fin: 6, irime: 'parziale', edan: 'quasi impercettibile' }];
function calCfg() {
  const n = S.notes.get(CAL_NOTE); if (!n) return CAL_DEF;
  const lune = tableUnder(n.body, 'Lune').map(r => ({ nome: r[0].replace(/\s*\(.*\)\s*$/, ''), ciclo: parseFloat(String(r[1]).replace(',', '.')), sf: parseFloat(String(r[2] || 0).replace(',', '.')) || 0, col: (r[3] || '').match(/#[0-9a-f]{3,8}/i)?.[0] || '#d8dde6', marea: parseFloat(String(r[4] || '').replace(',', '.')) || null })).filter(l => l.nome && l.ciclo > 0);
  const feste = calFeste(n.body);
  return lune.length ? { lune, prova: false, feste } : { ...CAL_DEF, feste };
}
/* Tabella "Feste" della nota Calendario: Festa | Data | Culto | Descrizione.
   Data: "10 Iterio", "1-10 Iterio", solo il mese (data variabile) oppure "eclissi dei soli". */
function calFeste(body) {
  const clean = t => String(t || '').replace(/\[\[([^\]|]+)(?:\\?\|([^\]]+))?\]\]/g, (_, a, b) => b || a).trim();
  return tableUnder(body, 'Feste').map(r => {
    const nome = clean(r[0]), data = clean(r[1]), f = { nome, data, culto: clean(r[2]), desc: clean(r[3]), tipo: null };
    if (!nome) return null;
    if (/eclissi/i.test(data)) { f.tipo = 'eclissi'; return f; }
    const mi = MONTHS.findIndex(mn => new RegExp('(^|[^\\p{L}])' + mn + '($|[^\\p{L}])', 'iu').test(data)); if (mi < 0) return null;
    f.m = mi + 1; const rg = data.match(/(\d+)\s*[-–]\s*(\d+)/), one = data.match(/(\d+)/);
    if (rg) Object.assign(f, { tipo: 'giorni', g1: +rg[1], g2: +rg[2] }); else if (one) Object.assign(f, { tipo: 'giorni', g1: +one[1], g2: +one[1] }); else f.tipo = 'mese';
    return f;
  }).filter(Boolean);
}
const PHASES = ['Luna nuova', 'Falce crescente', 'Primo quarto', 'Gibbosa crescente', 'Luna piena', 'Gibbosa calante', 'Ultimo quarto', 'Falce calante'];
function phaseOf(age, ciclo) { const p = ((age % ciclo) + ciclo) % ciclo / ciclo; return { p, fase: PHASES[Math.round(p * 8) % 8], luce: Math.round((1 - Math.cos(2 * Math.PI * p)) / 2 * 100) }; }
function moonSVG(p, col, size) {
  const r = 10, k = Math.cos(2 * Math.PI * p), rx = Math.abs(k) * r; let d;
  if (p < 0.5) d = `M0,${-r}A${r},${r} 0 0 1 0,${r}A${rx},${r} 0 0 ${p < 0.25 ? 0 : 1} 0,${-r}Z`;
  else d = `M0,${-r}A${r},${r} 0 0 0 0,${r}A${rx},${r} 0 0 ${p < 0.75 ? 0 : 1} 0,${-r}Z`;
  const lit = p > 0.47 && p < 0.53 ? `<circle r="${r}" fill="${col}"/>` : (p < 0.03 || p > 0.97 ? '' : `<path d="${d}" fill="${col}"/>`);
  return `<svg class="moon" width="${size}" height="${size}" viewBox="-11 -11 22 22" aria-hidden="true"><circle r="${r}" class="mdark" stroke="${col}" stroke-opacity=".7" stroke-width="1.2"/>${lit}</svg>`;
}
/* sfondo: 'irime' (disco verde), 'edan' (Irime nascosta: disco d'oro), 'anello' (anello d'oro con Irime al centro) */
function moonEclSVG(col, tot, size, sfondo = 'irime') {
  const bg = sfondo === 'edan' ? '<circle cx="12" cy="12" r="10" fill="#c99210"/>' : sfondo === 'anello' ? '<circle cx="12" cy="12" r="10" fill="#c99210"/><circle cx="12" cy="12" r="6.3" fill="#18a862"/>' : '<circle cx="12" cy="12" r="9" fill="#18a862"/>';
  const mo = sfondo === 'edan' ? `<circle cx="${tot ? 15 : 19}" cy="${tot ? 9 : 6}" r="${tot ? 7.5 : 3.5}" fill="${col}" stroke="#0006" stroke-width="1"/>`
    : sfondo === 'anello' ? (tot ? `<circle cx="12" cy="12" r="6.6" fill="#15121a"/>` : `<circle cx="14.5" cy="10" r="3.6" fill="${col}" stroke="#0006" stroke-width="1"/>`)
    : `<circle cx="${tot ? 12 : 16}" cy="${tot ? 12 : 9}" r="${tot ? 9.6 : 6.5}" fill="${col}" stroke="#0006" stroke-width="1"/>`;
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true">${bg}${mo}</svg>`;
}
function lunarEclSVG(tipo, size) {
  const sv = b => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true">${b}</svg>`;
  if (tipo === 'tot') return sv('<circle cx="12" cy="12" r="9.5" fill="#5a2a22"/><path d="M12 2.5a9.5 9.5 0 0 0 0 19" fill="none" stroke="#18a862" stroke-width="2"/><path d="M12 2.5a9.5 9.5 0 0 1 0 19" fill="none" stroke="#c99210" stroke-width="2"/>');
  if (tipo === 'separata') return sv('<circle cx="12" cy="12" r="9.5" fill="#c99210"/><path d="M12 2.5a9.5 9.5 0 0 0 0 19z" fill="#18a862"/>');
  return sv('<circle cx="12" cy="12" r="9.5" fill="#c99210"/><path d="M12 2.5a9.5 9.5 0 0 0 0 19z" fill="#18a862"/><rect x="9" y="2.5" width="6" height="19" fill="#2a2430"/>');
}
function tideSVG(tipo, size) {
  const c = tipo === 'grande' ? '#d23c2a' : tipo === 'pericolosa' ? '#2f6fe0' : tipo === 'viva' ? '#3a9bd8' : '#8fb3cc';
  const w = tipo === 'grande' ? 'M2 14c3-5 5-5 7 0s5 5 7 0 5-5 6 0M2 20c3-4 5-4 7 0s5 4 7 0 5-4 6 0M2 8c3-5 5-5 7 0s5 5 7 0 5-5 6 0' : tipo === 'pericolosa' || tipo === 'viva' ? 'M2 11c3-5 5-5 7 0s5 5 7 0 5-5 6 0M2 18c3-4 5-4 7 0s5 4 7 0 5-4 6 0' : 'M2 14c3-2 5-2 7 0s5 2 7 0 5-2 6 0';
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true"><path d="${w}" fill="none" stroke="${c}" stroke-width="2.4" stroke-linecap="round"/></svg>`;
}
function sunSVG(tipo, size) {
  const sv = b => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true">${b}</svg>`;
  if (tipo === 'Edan') return sv('<circle cx="12" cy="12" r="10" fill="#c99210"/><circle cx="12" cy="12" r="6.3" fill="#18a862"/>'); /* anello d'oro */
  if (tipo === 'Irime') return sv('<circle cx="12" cy="12" r="10.5" fill="#18a862" opacity=".35"/><circle cx="12" cy="12" r="9.5" fill="#c99210"/>'); /* Irime nascosta */
  if (tipo === 'avv') return sv('<circle cx="9" cy="12" r="7.5" fill="#c99210"/><circle cx="18.5" cy="12" r="5" fill="#18a862"/>');
  if (tipo === 'vespro') return sv('<circle cx="12" cy="12" r="7" fill="none" stroke="#18a862" stroke-width="3"/><circle cx="12" cy="12" r="3" fill="#18a862"/>');
  return sv('<circle cx="8" cy="12" r="6.5" fill="#c99210"/><circle cx="19" cy="10" r="4.3" fill="#18a862"/>');
}
function calView(host, eras, items, all) {
  const cfg = calCfg();
  const cal = eras.filter(e => e.id !== 'M' && e.id !== 'VD');
  if (!cal.length) { host.innerHTML = '<p class="small">Nessuna era con calendario.</p>'; return; }
  const yearsOf = er => { const ys = all.filter(e => e.a.era === er.id).map(e => e.a.y || 0); return Math.max(er.len || 1, ...ys, 1); };
  if (!CAL.era || !cal.some(e => e.id === CAL.era)) {
    const s = store.get('cal', null);
    if (s && cal.some(e => e.id === s.era)) Object.assign(CAL, s);
    else { const last = [...all].reverse().find(e => cal.some(c => c.id === e.a.era)); const er = last ? last.a.era : cal[cal.length - 1].id; Object.assign(CAL, { era: er, y: last ? last.a.y : 1, m: last?.a.m || 1, d: last?.a.g || 1 }); }
  }
  const save = () => store.set('cal', { era: CAL.era, y: CAL.y, m: CAL.m, d: CAL.d, view: CAL.view });
  /* giorno assoluto dall'inizio della Prima Era, per il moto delle lune */
  const absDay = (era, y, m, g) => { let n = 0; for (const e of cal) { if (e.id === era) break; n += yearsOf(e) * 420; } return n + (y - 1) * 420 + (m - 1) * 21 + (g - 1); };
  const moons = (y, m, g) => cfg.lune.map(l => ({ ...l, ...phaseOf(absDay(CAL.era, y, m, g) + l.sf, l.ciclo) }));
  const absYear = (era, y) => { let n = 0; for (const e of cal) { if (e.id === era) break; n += yearsOf(e); } return n + y; };
  const solOff = y => { const ay = absYear(CAL.era, y), ap = absYear(SOLI.presente.era, SOLI.presente.y); return { shift: Math.round((ap - ay) / SOLI.deriva), off: Math.round(SOLI.amp * Math.sin(2 * Math.PI * (ay - ap) / SOLI.per)) }; };
  const suns = (y, m, g) => { const r = suns0(y, m, g); const k = (m - 1) * 21 + g - (SOLI.rif + solOff(y).shift + solOff(y).off); const tt = ((k % 60) + 60) % 60; r.dist = Math.min(tt % 30, 30 - tt % 30); return r; };
  const suns0 = (y, m, g) => {
    const doy = (m - 1) * 21 + g, { shift, off } = solOff(y), ecl = Math.abs(off) <= SOLI.fin;
    const k = doy - (SOLI.rif + shift + off), t = ((k % 60) + 60) % 60, vv = m >= 17 && m <= 19;
    const nodo = x => (((x % 420) + 420) % 420) === 0;
    if (t === 0) return nodo(k) ? (ecl ? { tipo: 'Irime', nome: 'Eclissi di Irime', nota: 'Edan passa davanti a Irime e la copre del tutto.' } : { tipo: 'avv', nome: 'Edan e Irime si sfiorano', nota: 'È il periodo dell\'eclissi d\'estate, ma quest\'anno i soli non si allineano abbastanza: Edan sfiora Irime senza coprirla.' }) : { tipo: 'avv', nome: 'Edan e Irime si sfiorano', nota: 'Edan passa davanti a Irime senza coprirla.' };
    if (t === 30) return nodo(k - 210) ? (ecl ? { tipo: 'Edan', nome: 'Eclissi di Edan', nota: 'Irime passa davanti a Edan: resta un anello d\'oro attorno al disco verde.' } : { tipo: 'avv', nome: 'Edan e Irime si sfiorano', nota: 'È il periodo dell\'eclissi d\'inverno, ma quest\'anno i soli non si allineano abbastanza: Irime sfiora Edan senza coprirlo.' }) : { tipo: 'avv', nome: 'Edan e Irime si sfiorano', nota: 'Irime passa davanti a Edan senza coprirlo.' };
    if (t > 30) return vv ? { tipo: 'vespro', nome: 'Verde Vespro', nota: 'Irime sorge e tramonta dopo Edan: la sera il mondo si tinge di verde.' } : { tipo: null, nome: 'Irime segue Edan', nota: 'Irime sorge e tramonta dopo Edan' + (m >= 16 ? ', ma il cielo non è ancora abbastanza scuro per il Verde Vespro.' : '.') };
    return { tipo: null, nome: 'Irime precede Edan', nota: 'Irime sorge e tramonta prima di Edan.' };
  };
  const season = m => SEASONS[Math.floor((m - 1) / 5)];
  const moonEcl = (y, m, g) => cfg.lune.map((l, i) => {
    const d = absDay(CAL.era, y, m, g), a = (((d + l.sf) % l.ciclo) + l.ciclo) % l.ciclo, pe = MOON_ECL[Math.min(i, MOON_ECL.length - 1)];
    if (!(a < 0.5 || a > l.ciclo - 0.5)) return null; const half = pe.ecl / 2, n = ((d + i * 97) % half + half) % half;
    if (Math.min(n, half - n) > pe.fin) return null;
    const su = suns(y, m, g), tot = pe.irime === 'totale';
    /* il giorno dell'eclissi di Irime, Irime è già nascosta dietro Edan: la luna può intaccare solo Edan */
    if (su.tipo === 'Irime') return { luna: l.nome, col: l.col, tot, sfondo: 'edan', titolo: `${l.nome} intacca Edan`, testo: `Irime è nascosta dietro Edan; ${l.nome} passa sul disco d'oro e ne copre ${tot ? 'una parte' : 'appena un margine, in modo quasi impercettibile'}.` };
    /* il giorno dell'eclissi di Edan, Irime sta davanti a Edan: la luna copre Irime al centro dell'anello */
    if (su.tipo === 'Edan') return { luna: l.nome, col: l.col, tot, sfondo: 'anello', titolo: tot ? `${l.nome} nasconde Irime dentro l'anello` : `${l.nome} copre in parte Irime dentro l'anello`, testo: tot ? `Irime passa davanti a Edan e ${l.nome} davanti a Irime: resta solo un anello d'oro attorno a un disco nero.` : `Irime passa davanti a Edan e ${l.nome} ne copre una parte: l'anello d'oro ha una macchia scura al centro.` };
    return { luna: l.nome, col: l.col, tot, sfondo: 'irime', titolo: tot ? `${l.nome} copre Irime` : `${l.nome} copre in parte Irime`, testo: `${l.nome} passa davanti ai soli: eclissi ${pe.irime} di Irime, ${pe.edan} di Edan.` };
  }).filter(Boolean);
  /* eclissi delle lune: alla luna piena, vicino ai nodi. Èon proietta due ombre, una per sole, sfasate quanto
     sono lontani i soli in cielo: nell'ombra di Edan la luna resta illuminata solo da Irime (verde), in quella
     di Irime solo da Edan (dorata), e dove le ombre si sovrappongono si oscura. */
  const lunarEcl = (y, m, g) => cfg.lune.map((l, i) => {
    const d = absDay(CAL.era, y, m, g), a = (((d + l.sf) % l.ciclo) + l.ciclo) % l.ciclo, pe = MOON_ECL[Math.min(i, MOON_ECL.length - 1)];
    if (Math.abs(a - l.ciclo / 2) > 0.5) return null; const half = pe.ecl / 2, n = ((d + i * 97) % half + half) % half;
    if (Math.min(n, half - n) > pe.fin) return null;
    const dist = suns(y, m, g).dist, scura = i === 0 ? ' Kalistra, già scura di suo, quasi scompare dal cielo.' : '';
    if (dist <= 4) return { luna: l.nome, col: l.col, tipo: 'tot', titolo: `Eclissi totale di ${l.nome}`, testo: `I soli sono vicini in cielo e le due ombre di Èon quasi si sovrappongono: ${l.nome} si oscura del tutto, scura e rossastra, con un orlo verde da un lato e dorato dall'altro.${scura}` };
    if (dist <= 10) return { luna: l.nome, col: l.col, tipo: 'doppia', titolo: `Eclissi doppia di ${l.nome}`, testo: `${l.nome} attraversa le due ombre di Èon: dove la copre solo l'ombra di Edan si tinge di verde, dove la copre solo quella di Irime si fa dorata, e al centro, dove le ombre si sovrappongono, si oscura.${scura}` };
    return { luna: l.nome, col: l.col, tipo: 'separata', titolo: `Eclissi doppia di ${l.nome}`, testo: `I soli sono lontani e le due ombre di Èon non si toccano: ${l.nome} passa prima in un'ombra e poi nell'altra, tingendosi a tratti di verde e a tratti d'oro, senza mai oscurarsi del tutto.${scura}` };
  }).filter(Boolean);
  /* maree: forza di ogni corpo ∝ densità × (dimensione apparente)^3; le lune tirano nella loro direzione, con
     simmetria doppia (luna nuova e piena valgono uguale). I soli insieme 0,5, una luna piccola 1, Kalistra 3. */
  const MAREA_SOLI = 0.5, MAREA_DEF = [3, 1, 1];
  const tideF = cfg.lune.map((l, i) => l.marea ?? MAREA_DEF[Math.min(i, 2)]);
  const tideMax = MAREA_SOLI + tideF.reduce((a, b) => a + b, 0);
  const tide = (y, m, g) => {
    const d = absDay(CAL.era, y, m, g); let re = MAREA_SOLI, im = 0;
    cfg.lune.forEach((l, i) => { const p = (((d + l.sf) % l.ciclo) + l.ciclo) % l.ciclo / l.ciclo; re += tideF[i] * Math.cos(4 * Math.PI * p); im += tideF[i] * Math.sin(4 * Math.PI * p); });
    const f = Math.hypot(re, im) / tideMax;
    const k0 = cfg.lune[0], a0 = (((d + k0.sf) % k0.ciclo) + k0.ciclo) % k0.ciclo, dk = Math.min(a0, Math.abs(a0 - k0.ciclo / 2), k0.ciclo - a0);
    const stagione = cfg.lune.length && tideF[0] >= 2 && dk <= 23;
    const liv = f >= 0.99 ? { tipo: 'grande', nome: 'Grande Marea', nota: 'Lune e soli sono tutti allineati: la marea più alta possibile, che allaga le coste basse. Nessuna nave esce in mare.' }
      : f >= 0.95 ? { tipo: 'pericolosa', nome: 'Marea pericolosa', nota: 'Maree violente: i porti non fanno partire le navi.' }
      : f >= 0.7 ? { tipo: 'viva', nome: 'Marea viva', nota: 'Maree più ampie del solito.' }
      : f >= 0.4 ? { tipo: null, nome: 'Maree normali', nota: '' } : { tipo: null, nome: 'Maree deboli', nota: 'Le lune tirano in direzioni diverse e si compensano.' };
    return { ...liv, f: Math.round(f * 100), stagione: stagione ? `Stagione delle grandi maree: ${cfg.lune[0].nome} è ${a0 < k0.ciclo / 4 || a0 > k0.ciclo * 3 / 4 ? 'nuova' : 'piena'}.` : '' };
  };
  const inEra = items.filter(e => e.a.era === CAL.era);
  const onDay = (y, m, g) => inEra.filter(e => e.a.y === y && e.a.m === m && e.a.g === g);
  const key = d => ((d.y ?? 0) * 20 + ((d.m || 1) - 1)) * 21 + ((d.g || 1) - 1);
  const ongoing = (y, m, g) => { const k = ((y * 20) + (m - 1)) * 21 + (g - 1); return inEra.filter(e => e.b && e.b.era === e.a.era && key(e.a) < k && key(e.b) >= k); };
  const evLink = e => { const t = e.nota ? resolve(e.nota) : null; const inner = `<span class="dot" style="--c:${COL[e.c]}"></span><b>${esc(e.t)}</b><small>${esc(dstr(e.a))}${e.b ? ' → ' + esc(dstr(e.b)) : ''} · ${CERT[e.cert]}${e.appr ? ', data indicativa' : ''}</small>`; return `<li>${t ? `<a href="#n/${encodeURIComponent(t)}">${inner}</a>` : `<span>${inner}</span>`}</li>`; };
  const era = () => cal.find(e => e.id === CAL.era);
  const clampY = () => { CAL.y = Math.max(1, Math.min(yearsOf(era()), CAL.y || 1)); };
  const step = (dm) => { let m = CAL.m + dm, y = CAL.y; while (m < 1) { m += 20; y--; } while (m > 20) { m -= 20; y++; } if (y < 1 || y > yearsOf(era())) return; CAL.m = m; CAL.y = y; };
  const stepDay = dd => { let g = CAL.d + dd; if (g < 1) { const om = CAL.m, oy = CAL.y; step(-1); if (om === CAL.m && oy === CAL.y) return; g = 21; } if (g > 21) { const om = CAL.m, oy = CAL.y; step(1); if (om === CAL.m && oy === CAL.y) return; g = 1; } CAL.d = g; };
  function draw() {
    clampY(); save();
    const nav = `<div class="calnav"><select id="cer" aria-label="Era">${cal.map(e => `<option value="${esc(e.id)}"${e.id === CAL.era ? ' selected' : ''}>${esc(e.nome)}</option>`).join('')}</select>
      <div class="grp"><button class="btn sm" id="cyp" aria-label="Anno precedente">−</button><label class="yr">Anno<input id="cyr" type="number" inputmode="numeric" min="1" max="${yearsOf(era())}" value="${CAL.y}"></label><button class="btn sm" id="cyn" aria-label="Anno successivo">+</button></div></div>
      <div class="seg cv"><button data-v="mese" aria-pressed="${CAL.view === 'mese'}">Mese</button><button data-v="giorno" aria-pressed="${CAL.view === 'giorno'}">Giorno</button></div>
      ${cfg.prova ? `<p class="small">Le lune usano valori predefiniti: si modificano nella tabella "Lune" della nota <a href="#n/${encodeURIComponent(CAL_NOTE)}">Calendario</a>.</p>` : ''}`;
    host.innerHTML = nav + (CAL.view === 'mese' ? month() : day());
    host.querySelector('#cer').onchange = e => { CAL.era = e.target.value; CAL.y = 1; CAL.m = 1; CAL.d = 1; draw(); };
    host.querySelector('#cyr').onchange = e => { CAL.y = parseInt(e.target.value, 10) || 1; draw(); };
    host.querySelector('#cyp').onclick = () => { CAL.y--; draw(); };
    host.querySelector('#cyn').onclick = () => { CAL.y++; draw(); };
    host.querySelector('.cv').onclick = e => { const b = e.target.closest('[data-v]'); if (!b) return; CAL.view = b.dataset.v; draw(); };
    const q = s => host.querySelector(s);
    if (q('#cmp')) { q('#cmp').onclick = () => { step(-1); draw(); }; q('#cmn').onclick = () => { step(1); draw(); }; q('#cmo').onchange = e => { CAL.m = +e.target.value; draw(); };
      q('#cgr').onclick = e => { const b = e.target.closest('[data-g]'); if (!b) return; CAL.d = +b.dataset.g; CAL.view = 'giorno'; draw(); window.scrollTo(0, 0); }; }
    if (q('#cdp')) { q('#cdp').onclick = () => { stepDay(-1); draw(); }; q('#cdn').onclick = () => { stepDay(1); draw(); }; }
  }
  const feste = cfg.feste || [];
  const festeDay = (y, m, g) => { const su = suns(y, m, g), ecl = su.tipo === 'Edan' || su.tipo === 'Irime'; return feste.filter(f => (f.tipo === 'giorni' && f.m === m && g >= f.g1 && g <= f.g2) || (f.tipo === 'eclissi' && ecl)).map(f => f.tipo === 'eclissi' ? { ...f, ecl: su.tipo } : f); };
  /* le feste sono eventi ricorrenti: compaiono negli elenchi come gli altri eventi, senza icone proprie */
  const festLi = (f, quando) => { const t = f.culto ? resolve(f.culto) : null; const inner = `<span class="dot" style="--c:var(--mute)"></span><b>${esc(f.nome)}</b><small>Ricorrente · ${esc(quando)}${f.culto ? ' · ' + esc(f.culto) : ''}${f.desc ? ' · ' + esc(f.desc) : ''}</small>`; return `<li>${t ? `<a href="#n/${encodeURIComponent(t)}">${inner}</a>` : `<span>${inner}</span>`}</li>`; };
  const festWhen = (f, m, g) => f.tipo === 'eclissi' ? `${g} ${MONTHS[m - 1]}, eclissi di ${f.ecl}` : f.tipo === 'mese' ? `data variabile, ${f.data}` : f.g1 === f.g2 ? `${f.g1} ${MONTHS[m - 1]}` : `dal ${f.g1} al ${f.g2} ${MONTHS[m - 1]}`;
  function month() {
    const y = CAL.y, m = CAL.m;
    let cells = '';
    for (let g = 1; g <= 21; g++) {
      const evs = onDay(y, m, g), mo = moons(y, m, g), su = suns(y, m, g), me = moonEcl(y, m, g), le = lunarEcl(y, m, g), td = tide(y, m, g), nf = festeDay(y, m, g).length, ne = evs.length + nf;
      const dots = evs.slice(0, 4).map(e => `<i style="--c:${COL[e.c]}"></i>`).join('') + (nf && evs.length < 4 ? '<i style="--c:var(--mute)"></i>' : '') + (ne > 4 ? `<em>+${ne - 4}</em>` : '');
      const ico = (su.tipo ? sunSVG(su.tipo, su.tipo === 'vespro' ? 12 : 16) : '') + me.map(x => moonEclSVG(x.col, x.tot, 16, x.sfondo)).join('') + le.map(x => lunarEclSVG(x.tipo, 16)).join('') + (td.tipo === 'grande' || td.tipo === 'pericolosa' ? tideSVG(td.tipo, 16) : '');
      cells += `<button class="cday${evs.length ? ' has' : ''}${g === CAL.d ? ' sel' : ''}${su.tipo === 'vespro' ? ' vv' : ''}${su.tipo === 'Edan' || su.tipo === 'Irime' ? ' ecl' : ''}" data-g="${g}" aria-label="${g} ${MONTHS[m - 1]}${ne ? ', ' + ne + ' eventi' : ''}"><span class="ctop"><span class="cn">${g}</span>${ico ? `<span class="cico">${ico}</span>` : ''}</span><span class="cmo">${mo.map(l => moonSVG(l.p, l.col, 11)).join('')}</span><span class="cev">${dots}</span></button>`;
    }
    const mon = inEra.filter(e => e.a.y === y && e.a.m === m).sort((a, b) => (a.a.g || 0) - (b.a.g || 0));
    const withDay = mon.filter(e => e.a.g), noDay = mon.filter(e => !e.a.g), yearOnly = inEra.filter(e => e.a.y === y && !e.a.m);
    const fDay = [], seen = new Set(); for (let g = 1; g <= 21; g++) for (const f of festeDay(y, m, g)) if (!seen.has(f.nome)) { seen.add(f.nome); fDay.push({ g, li: festLi(f, festWhen(f, m, g)) }); }
    const fMese = feste.filter(f => f.tipo === 'mese' && f.m === m).map(f => festLi(f, festWhen(f, m)));

        return `<div class="calbar"><button class="btn sm" id="cmp" aria-label="Mese precedente">‹</button><select id="cmo" aria-label="Mese">${MONTHS.map((n, i) => `<option value="${i + 1}"${i + 1 === m ? ' selected' : ''}>${i + 1}. ${n}</option>`).join('')}</select><button class="btn sm" id="cmn" aria-label="Mese successivo">›</button></div>
      <p class="small calsub">${season(m)} · anno ${y} ${esc(CAL.era)}</p>
      <div class="cgrid" id="cgr">${cells}</div>
      <div class="cleg small">${cfg.lune.map(l => `<span>${moonSVG(0.5, l.col, 12)} ${esc(l.nome)}</span>`).join('')}<span>${sunSVG('Edan', 13)} Eclissi di Edan</span><span>${sunSVG('Irime', 13)} Eclissi di Irime</span><span>${sunSVG('avv', 13)} I soli si sfiorano</span><span>${sunSVG('vespro', 11)} Verde Vespro</span><span>${moonEclSVG('#7a6e8a', true, 13)} Una luna copre i soli</span><span>${lunarEclSVG('doppia', 13)} Eclissi di una luna</span><span>${tideSVG('pericolosa', 13)} Marea pericolosa</span><span>${tideSVG('grande', 13)} Grande Marea</span></div>
      <h2>Eventi di ${MONTHS[m - 1]}</h2>${withDay.length ? `<ul class="list evl">${withDay.map(evLink).join('')}</ul>` : '<p class="small">Nessun evento con il giorno indicato in questo mese.</p>'}
      ${noDay.length ? `<h3>Nel mese, senza giorno preciso</h3><ul class="list evl">${noDay.map(evLink).join('')}</ul>` : ''}
      ${yearOnly.length ? `<h3>Nell'anno ${y}, senza mese preciso</h3><ul class="list evl">${yearOnly.map(evLink).join('')}</ul>` : ''}
      ${fDay.length || fMese.length ? `<h2>Feste di ${MONTHS[m - 1]}</h2><ul class="list evl">${fDay.map(x => x.li).join('')}${fMese.join('')}</ul>` : ''}`;
  }
  function day() {
    const y = CAL.y, m = CAL.m, g = CAL.d; const mo = moons(y, m, g), su = suns(y, m, g);
    const evs = onDay(y, m, g), ong = ongoing(y, m, g), fe = festeDay(y, m, g).map(f => festLi(f, festWhen(f, m, g)));
    const ann = items.filter(e => e.a.m === m && e.a.g === g && !(e.a.era === CAL.era && e.a.y === y));
    const wd = ((g - 1) % 7) + 1, wk = Math.floor((g - 1) / 7) + 1;
    return `<div class="calbar"><button class="btn sm" id="cdp" aria-label="Giorno precedente">‹</button><div class="cdt"><b>${g} ${MONTHS[m - 1]} ${y} ${esc(CAL.era)}</b><span class="small">${season(m)} · settimana ${wk}, giorno ${wd} · mese ${m} di 20</span></div><button class="btn sm" id="cdn" aria-label="Giorno successivo">›</button></div>
      <div class="cpanel"><h3>Le lune</h3>${mo.map(l => `<div class="crow">${moonSVG(l.p, l.col, 30)}<div><b>${esc(l.nome)}</b><span class="small">${esc(l.fase)} · ${l.luce}% illuminata</span></div></div>`).join('')}${lunarEcl(y, m, g).map(x => `<div class="crow">${lunarEclSVG(x.tipo, 30)}<div><b>${esc(x.titolo)}</b><span class="small">${esc(x.testo)}</span></div></div>`).join('')}</div>
      <div class="cpanel"><h3>Il mare</h3>${(td => `<div class="crow">${tideSVG(td.tipo || 'calma', 30)}<div><b>${esc(td.nome)}</b><span class="small">${td.f}% della marea massima.${td.nota ? ' ' + esc(td.nota) : ''}${td.stagione ? ' ' + esc(td.stagione) : ''}</span></div></div>`)(tide(y, m, g))}</div><div class="cpanel"><h3>I soli</h3><div class="crow">${sunSVG(su.tipo, 30)}<div><b>${esc(su.nome)}</b><span class="small">${esc(su.nota)}</span></div></div>${moonEcl(y, m, g).map(x => `<div class="crow">${moonEclSVG(x.col, x.tot, 30, x.sfondo)}<div><b>Eclissi: ${esc(x.titolo)}</b><span class="small">${esc(x.testo)}</span></div></div>`).join('')}</div>
      <h2>Eventi di questo giorno</h2>${evs.length ? `<ul class="list evl">${evs.map(evLink).join('')}</ul>` : '<p class="small">Nessun evento registrato in questo giorno.</p>'}
      ${ong.length ? `<h3>In corso</h3><ul class="list evl">${ong.map(evLink).join('')}</ul>` : ''}
      ${ann.length ? `<details><summary>Lo stesso giorno in altri anni (${ann.length})</summary><ul class="list evl">${ann.map(evLink).join('')}</ul></details>` : ''}
      ${fe.length ? `<h2>Feste di questo giorno</h2><ul class="list evl">${fe.join('')}</ul>` : ''}`;
  }
  draw();
}

function vCrono() {
  setTab('cronologia');
  const mode = store.get('cronoMode', 'elenco');
  view.classList.add('wide');
  const { eras, ev, ei } = cronoData(); const series = [...new Set(ev.map(e => e.serie).filter(Boolean))];
  const vis = e => TL.cats.has(e.c) && TL.certs.has(e.cert) && (mode === 'linea' || !TL.serie || e.serie === TL.serie);
  const items = ev.filter(vis);
  view.innerHTML = `<h1>Cronologia</h1>
  <div class="seg s3"><button data-m="elenco" aria-pressed="${mode === 'elenco'}">Elenco</button><button data-m="linea" aria-pressed="${mode === 'linea'}">Linea del tempo</button><button data-m="calendario" aria-pressed="${mode === 'calendario'}">Calendario</button></div>
  <div class="chips" id="tc">${CATS.map(c => `<button class="chip" data-c="${c}" aria-pressed="${TL.cats.has(c)}" style="--c:${COL[c]}"><i></i>${c}</button>`).join('')}</div>
  <div class="chips" id="tf">${Object.entries(CERT).map(([k, v]) => `<button class="chip" data-f="${k}" aria-pressed="${TL.certs.has(k)}" style="--c:var(--mute)"><i></i>${v}</button>`).join('')}
  <select id="ts" aria-label="Serie"><option value="">${mode === 'linea' ? 'Evidenzia una serie' : 'Tutte le serie'}</option>${series.map(s => `<option${s === TL.serie ? ' selected' : ''}>${esc(s)}</option>`).join('')}</select></div>
  <p class="small">${items.length} di ${ev.length} eventi.${mode === 'elenco' ? ' Tocca un evento per aprire la sua nota.' : mode === 'calendario' ? ' Tocca un giorno per vederne i dettagli.' : ''}</p>
  <div id="cbody"></div>`;
  const cb = $('#cbody'); let lv = null;
  if (mode === 'linea') lv = lineView(cb, eras, ev, items, ei);
  else if (mode === 'calendario') calView(cb, eras, items, ev);
  else {
    let body = '';
    for (const er of eras) { const es = items.filter(e => e.a.era === er.id); if (!es.length) continue;
      body += `<div class="era">${esc(er.nome)}</div>` + es.map(e => { const tgt = e.nota ? resolve(e.nota) : null; const inner = `<time>${esc(dstr(e.a))}${e.b && (e.b.y !== e.a.y || e.b.m !== e.a.m) ? ' → ' + esc(dstr(e.b)) : ''} · ${CERT[e.cert]}${e.appr ? ', data indicativa' : ''}</time><b>${esc(e.t)}</b>${e.d ? `<p>${esc(e.d)}</p>` : ''}`;
        return `<div class="ev${e.appr ? ' appr' : ''}" style="--c:${COL[e.c]}">${tgt ? `<a href="#n/${encodeURIComponent(tgt)}">${inner}</a>` : inner}</div>`; }).join(''); }
    cb.innerHTML = `<div class="tl">${body || '<p class="small">Nessun evento con questi filtri.</p>'}</div>`;
  }
  view.querySelector('.seg').onclick = e => { const b = e.target.closest('[data-m]'); if (!b) return; store.set('cronoMode', b.dataset.m); vCrono(); };
  $('#tc').onclick = e => { const b = e.target.closest('[data-c]'); if (!b) return; const c = b.dataset.c; TL.cats.has(c) ? TL.cats.delete(c) : TL.cats.add(c); vCrono(); };
  $('#tf').onclick = e => { const b = e.target.closest('[data-f]'); if (!b) return; const c = b.dataset.f; TL.certs.has(c) ? TL.certs.delete(c) : TL.certs.add(c); vCrono(); };
  $('#ts').onchange = e => { TL.serie = e.target.value; if (TL.serie && store.get('cronoMode', 'elenco') === 'linea') LV._focus = TL.serie; vCrono(); };
  if (lv && LV._focus) { const f = LV._focus; LV._focus = null; requestAnimationFrame(() => lv.focusSerie(f)); }
}

/* ---------- impostazioni e primo avvio ---------- */
function vSettings(first, msg) {
  setTab('impostazioni'); const c = cfg();
  view.innerHTML = `<h1>${first ? 'Benvenuto' : 'Impostazioni'}</h1>
  ${first ? '<p>Per leggere le note serve un token di GitHub di sola lettura, valido solo per la repository del vault. Resta salvato su questo dispositivo e non viene inviato a nessun altro servizio.</p>' : ''}
  ${msg ? `<p class="err">${esc(msg)}</p>` : ''}
  <form id="f">
   <label>Repository<input id="repo" value="${esc(c.repo)}" autocapitalize="off" autocorrect="off" spellcheck="false"></label>
   <label>Ramo<input id="branch" value="${esc(c.branch)}" autocapitalize="off"></label>
   <label>Token di GitHub<input id="token" type="password" value="${esc(c.token)}" placeholder="github_pat_…" autocapitalize="off" autocorrect="off" spellcheck="false"></label>
   <button class="btn pri" type="submit">${first ? 'Collega e scarica le note' : 'Salva e aggiorna'}</button>
  </form>
  <div id="pw" hidden><div class="prog" id="prog"><i></i></div><p class="small" id="progl"></p></div>
  ${first ? '' : `<h2>Modifica delle note</h2><p class="small">Per modificare le note dall'app (matita in basso a destra in ogni nota) il token deve avere anche il permesso di scrittura: su GitHub, nelle impostazioni del token, imposta "Contents" su "Read and write". Le modifiche vengono salvate direttamente nella repository e Obsidian le riceve alla prossima sincronizzazione.</p>`}
  ${first ? '' : `<h2>Dati sul dispositivo</h2><p class="small">Le note scaricate restano su questo telefono per l'uso offline.</p><button class="btn" id="wipe">Cancella note e token da questo dispositivo</button>`}
  <h2>Note escluse</h2><p class="small">Non vengono nemmeno scaricate: ${EXCLUDE_DIRS.slice(0, 3).map(esc).join(', ')} e i link musicali. Per nascondere una singola nota aggiungi nelle sue proprietà <code>app: false</code>.</p>`;
  $('#f').onsubmit = async ev => {
    ev.preventDefault();
    store.set('cfg', { repo: $('#repo').value.trim(), branch: $('#branch').value.trim() || 'main', token: $('#token').value.trim() });
    $('#pw').hidden = false;
    try { await sync(true); location.hash = ''; route(); } catch (e) { vSettings(first, e.message); }
  };
  const w = $('#wipe'); if (w) w.onclick = async () => { await clearAll(); localStorage.removeItem('zt.cfg'); localStorage.removeItem('zt.recent'); localStorage.removeItem('zt.lastSync'); S.notes.clear(); vSettings(true); };
}

/* ---------- modifica delle note ---------- */
/* Il blocco con password serve solo a evitare modifiche per sbaglio: la vera protezione è il token,
   che deve avere il permesso di scrittura (Contents: Read and write) sulla repository del vault. */
const EDIT_PASS = '1234';
const ED = { unlocked: false, dirty: false, path: null, sha: null, orig: '' };
const segs = p => p.split('/').map(encodeURIComponent).join('/');
function utf8b64(str) { const u = new TextEncoder().encode(str); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); }
async function ghw(method, path, body) {
  const c = cfg();
  const r = await fetch(`https://api.github.com/repos/${c.repo}/contents/${segs(path)}`, { method, headers: { Authorization: `Bearer ${c.token}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, branch: c.branch }) });
  if (r.ok) return r.json();
  if (r.status === 401) throw new Error('Il token non è valido o è scaduto.');
  if (r.status === 403 || r.status === 404) throw new Error('Il token non ha il permesso di scrittura. Su GitHub modifica il token e imposta "Contents" su "Read and write".');
  if (r.status === 409 || r.status === 422) throw new Error('La nota è stata modificata altrove nel frattempo. Premi ⟳ per aggiornare e riprova (la bozza resta salvata).');
  throw new Error('Errore di GitHub durante il salvataggio: ' + r.status);
}
async function afterWrite(changes) {
  /* changes: [{path, sha, size, text?, b64?, del?}] aggiorna albero e cache locale senza riscaricare tutto */
  for (const ch of changes) {
    const i = S.tree.findIndex(e => e.path === ch.path);
    if (ch.del) { if (i >= 0) S.tree.splice(i, 1); continue; }
    const e = { path: ch.path, sha: ch.sha, size: ch.size }; if (i >= 0) S.tree[i] = e; else S.tree.push(e);
    await putB(ch.sha, ch.text != null ? ch.text : ch.b64);
  }
  await putM('tree', S.tree); await loadCache();
}
async function rawText(path) { const e = S.tree.find(x => x.path === path); if (!e) return { text: '', sha: null }; const t = await getB(e.sha); return { text: t ?? '', sha: e.sha }; }
const folders = () => [...new Set(S.tree.filter(e => /\.md$/i.test(e.path)).map(e => e.path.includes('/') ? e.path.slice(0, e.path.lastIndexOf('/')) : ''))].sort();

function sheet(html) {
  const d = document.createElement('dialog'); d.className = 'sheet'; d.innerHTML = html; document.body.appendChild(d);
  d.addEventListener('close', () => d.remove()); d.showModal(); return d;
}
function askPass() {
  return new Promise(res => {
    const d = sheet(`<form method="dialog"><h3>Modifica delle note</h3><label>Password<input id="pp" type="password" inputmode="numeric" autocomplete="off"></label><p class="err" id="pe" hidden>Password errata.</p><div class="grp end"><button class="btn" type="button" id="pno">Annulla</button><button class="btn pri" id="pok">Sblocca</button></div></form>`);
    d.querySelector('#pno').onclick = () => d.close();
    const inp = d.querySelector('#pp'); setTimeout(() => inp.focus(), 50);
    d.querySelector('form').onsubmit = ev => { ev.preventDefault(); if (inp.value === EDIT_PASS) { ED.unlocked = true; d.close(); res(true); } else { d.querySelector('#pe').hidden = false; inp.select(); } };
    d.addEventListener('close', () => res(ED.unlocked));
  });
}
async function startEdit(path) { if (!ED.unlocked && !(await askPass())) return; location.hash = 'e/' + encodeURIComponent(path); }

const draftKey = p => 'draft.' + p;
async function vEdit(path) {
  setTab(''); document.body.classList.add('editing');
  const { text, sha } = await rawText(path);
  ED.path = path; ED.sha = sha; ED.orig = text; ED.dirty = false;
  const draft = store.get(draftKey(path), null);
  view.innerHTML = `<div class="edbar"><button class="ib" id="ex" aria-label="Chiudi">✕</button><b class="edt">${esc(base(path))}</b><button class="ib" id="epv" aria-label="Anteprima" aria-pressed="false"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg></button><button class="btn pri sm" id="esv">Salva</button></div>
  <div class="edtools" id="etl"><button data-a="b"><b>B</b></button><button data-a="i"><i>I</i></button><button data-a="h">H</button><button data-a="ul">•</button><button data-a="ln">[[ ]]</button><button data-a="img" aria-label="Inserisci immagine"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 17l-5-5-9 8"/></svg></button><button data-a="more" aria-label="Altre azioni">⋯</button></div>
  ${draft != null && draft !== text ? `<div class="card small" id="edr">C'è una bozza non salvata di questa nota. <button class="btn sm" id="edry">Ripristina bozza</button> <button class="btn sm" id="edrn">Scarta</button></div>` : ''}
  <textarea id="eta" spellcheck="true" autocapitalize="sentences"></textarea>
  <article class="note" id="epa" hidden></article>
  <div class="sugg" id="esg" hidden></div>
  <input type="file" id="efi" accept="image/*" hidden>`;
  const ta = $('#eta'); ta.value = text;
  const fit = () => { ta.style.height = 'auto'; ta.style.height = Math.max(ta.scrollHeight, window.innerHeight * 0.6) + 'px'; };
  const mark = () => { ED.dirty = ta.value !== ED.orig; $('#esv').disabled = !ED.dirty; clearTimeout(ED.dt); ED.dt = setTimeout(() => { if (ED.dirty) store.set(draftKey(path), ta.value); else localStorage.removeItem('zt.' + draftKey(path)); }, 400); };
  fit(); mark();
  if ($('#edry')) { $('#edry').onclick = () => { ta.value = draft; $('#edr').remove(); fit(); mark(); }; $('#edrn').onclick = () => { localStorage.removeItem('zt.' + draftKey(path)); $('#edr').remove(); }; }
  ta.addEventListener('input', () => { fit(); mark(); suggest(); });
  ta.addEventListener('click', suggest); ta.addEventListener('keyup', e => { if (/Arrow/.test(e.key)) suggest(); });
  const wrap = (a, b, ph) => { const s = ta.selectionStart, e = ta.selectionEnd, sel = ta.value.slice(s, e) || ph; ta.setRangeText(a + sel + b, s, e, 'end'); if (s === e) { ta.selectionStart = s + a.length; ta.selectionEnd = s + a.length + sel.length; } ta.focus(); ta.dispatchEvent(new Event('input')); };
  const linePre = (fn) => { const s = ta.selectionStart; const ls = ta.value.lastIndexOf('\n', s - 1) + 1; let le = ta.value.indexOf('\n', s); if (le < 0) le = ta.value.length; const line = ta.value.slice(ls, le); const nl = fn(line); ta.setRangeText(nl, ls, le, 'end'); ta.focus(); ta.dispatchEvent(new Event('input')); };
  const insert = t => { ta.setRangeText(t, ta.selectionStart, ta.selectionEnd, 'end'); ta.focus(); ta.dispatchEvent(new Event('input')); };
  $('#etl').onclick = e => {
    const b = e.target.closest('[data-a]'); if (!b) return; const a = b.dataset.a;
    if (a === 'b') wrap('**', '**', 'testo'); else if (a === 'i') wrap('*', '*', 'testo');
    else if (a === 'h') linePre(l => { const m = l.match(/^(#{1,6})\s+(.*)$/); if (!m) return '## ' + l; return m[1].length >= 4 ? m[2] : '#'.repeat(m[1].length + 1) + ' ' + m[2]; });
    else if (a === 'ul') linePre(l => /^\s*-\s/.test(l) ? l.replace(/^(\s*)-\s/, '$1') : '- ' + l);
    else if (a === 'ln') { wrap('[[', ']]', ''); suggest(); }
    else if (a === 'img') $('#efi').click();
    else if (a === 'more') moreMenu(path);
  };
  /* suggerimenti per i link [[...]] */
  function suggest() {
    const box = $('#esg'); const before = ta.value.slice(0, ta.selectionStart); const m = before.match(/\[\[([^\]\n|#]*)$/);
    if (!m) { box.hidden = true; return; }
    const q = norm(m[1]); const list = [...S.notes.values()].filter(n => !q || norm(n.title).includes(q)).sort((a, b) => (norm(a.title).startsWith(q) ? 0 : 1) - (norm(b.title).startsWith(q) ? 0 : 1) || a.title.localeCompare(b.title)).slice(0, 8);
    if (!list.length) { box.hidden = true; return; }
    box.innerHTML = list.map(n => `<button data-t="${esc(n.title)}">${esc(n.title)}</button>`).join(''); box.hidden = false;
    box.onclick = ev => { const b = ev.target.closest('[data-t]'); if (!b) return; const s = ta.selectionStart - m[1].length; const after = ta.value.slice(ta.selectionStart); const close = after.startsWith(']]') ? '' : ']]'; ta.setRangeText(b.dataset.t + close, s, ta.selectionStart, 'end'); if (!close) ta.selectionStart = ta.selectionEnd = ta.selectionStart + 2; box.hidden = true; ta.focus(); ta.dispatchEvent(new Event('input')); box.hidden = true; };
  }
  $('#efi').onchange = async ev => {
    const f = ev.target.files[0]; if (!f) return; ev.target.value = '';
    const name0 = f.name.replace(/[\\/#^|\[\]]/g, '-'); let name = name0, k = 1;
    while (S.tree.some(e => e.path === 'Immagini/' + name)) { name = name0.replace(/(\.\w+)$/, ` ${++k}$1`); }
    const b64 = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = rej; r.readAsDataURL(f); });
    toast('Caricamento immagine…');
    try { const r = await ghw('PUT', 'Immagini/' + name, { message: `Immagine aggiunta dall'app: ${name}`, content: b64 }); S.tree.push({ path: r.content.path, sha: r.content.sha, size: r.content.size }); await putB(r.content.sha, b64); await putM('tree', S.tree); S.imgs.set(norm(name), { path: r.content.path, sha: r.content.sha }); insert(`![[${name}]]`); toast('Immagine caricata in Immagini/'); }
    catch (e) { toast(e.message, true); }
  };
  $('#epv').onclick = () => { const on = $('#epv').getAttribute('aria-pressed') !== 'true'; $('#epv').setAttribute('aria-pressed', on); ta.hidden = on; $('#etl').hidden = on; const pa = $('#epa'); pa.hidden = !on; if (on) { pa.innerHTML = renderMD(parseFM(ta.value).body); hydrateImages(pa); } };
  $('#ex').onclick = () => { if (ED.dirty && !confirm('Uscire senza salvare? La bozza resta salvata su questo dispositivo.')) return; ED.dirty = false; location.hash = 'n/' + encodeURIComponent(path); };
  $('#esv').onclick = async () => {
    const btn = $('#esv'); btn.disabled = true; btn.textContent = 'Salvo…';
    try {
      const txt = ta.value; const r = await ghw('PUT', path, { message: `Modifica dall'app: ${base(path)}`, content: utf8b64(txt), ...(ED.sha ? { sha: ED.sha } : {}) });
      await afterWrite([{ path, sha: r.content.sha, size: r.content.size, text: txt }]);
      ED.sha = r.content.sha; ED.orig = txt; ED.dirty = false; localStorage.removeItem('zt.' + draftKey(path)); toast('Nota salvata');
    } catch (e) { toast(e.message, true); }
    btn.textContent = 'Salva'; mark();
  };
}
function moreMenu(path) {
  const d = sheet(`<h3>${esc(base(path))}</h3><div class="menu"><button data-m="mv">Rinomina o sposta</button><button data-m="new">Nuova nota</button><button data-m="undo">Annulla le modifiche non salvate</button><button data-m="del" class="err">Elimina nota</button><button data-m="x">Chiudi</button></div>`);
  d.querySelector('.menu').onclick = async e => {
    const m = e.target.closest('[data-m]')?.dataset.m; if (!m) return; d.close();
    if (m === 'undo') { const ta = $('#eta'); ta.value = ED.orig; ta.dispatchEvent(new Event('input')); }
    if (m === 'new') newNote(path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
    if (m === 'mv') moveNote(path);
    if (m === 'del') {
      if (!confirm(`Eliminare definitivamente «${base(path)}»? I link che puntano a questa nota resteranno vuoti.`)) return;
      try { await ghw('DELETE', path, { message: `Nota eliminata dall'app: ${base(path)}`, sha: ED.sha }); await afterWrite([{ path, del: true }]); localStorage.removeItem('zt.' + draftKey(path)); ED.dirty = false; toast('Nota eliminata'); location.hash = 'esplora'; }
      catch (er) { toast(er.message, true); }
    }
  };
}
function pathForm(title, folder, name, okLabel) {
  return new Promise(res => {
    const d = sheet(`<form method="dialog"><h3>${esc(title)}</h3><label>Cartella<input id="pf" list="pfl" value="${esc(folder)}" autocapitalize="off" placeholder="Cartella principale"></label><datalist id="pfl">${folders().map(f => `<option value="${esc(f)}">`).join('')}</datalist><label>Nome della nota<input id="pn" value="${esc(name)}"></label><p class="err" id="pfe" hidden></p><div class="grp end"><button class="btn" type="button" id="pfx">Annulla</button><button class="btn pri" id="pfo">${esc(okLabel)}</button></div></form>`);
    d.querySelector('#pfx').onclick = () => d.close();
    let done = false;
    d.querySelector('form').onsubmit = ev => { ev.preventDefault(); const f = d.querySelector('#pf').value.trim().replace(/^\/+|\/+$/g, ''); const n = d.querySelector('#pn').value.trim().replace(/[\\/#^|\[\]:]/g, '-').replace(/\.md$/i, ''); const p = (f ? f + '/' : '') + n + '.md'; const er = d.querySelector('#pfe');
      if (!n) { er.textContent = 'Scrivi un nome.'; er.hidden = false; return; } if (S.tree.some(e => e.path === p)) { er.textContent = 'Esiste già una nota con questo nome in questa cartella.'; er.hidden = false; return; }
      done = true; d.close(); res(p); };
    d.addEventListener('close', () => { if (!done) res(null); });
  });
}
async function newNote(folder) {
  if (!ED.unlocked && !(await askPass())) return;
  const p = await pathForm('Nuova nota', folder ?? '', '', 'Crea'); if (!p) return;
  try { const r = await ghw('PUT', p, { message: `Nuova nota dall'app: ${base(p)}`, content: '' }); await afterWrite([{ path: p, sha: r.content.sha, size: 0, text: '' }]); location.hash = 'e/' + encodeURIComponent(p); }
  catch (e) { toast(e.message, true); }
}
async function moveNote(path) {
  const ta = $('#eta'); const txt = ta ? ta.value : (await rawText(path)).text;
  const p = await pathForm('Rinomina o sposta', path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '', base(path), 'Conferma'); if (!p) return;
  try {
    const r = await ghw('PUT', p, { message: `Nota spostata dall'app: ${path} → ${p}`, content: utf8b64(txt) });
    await ghw('DELETE', path, { message: `Nota spostata dall'app: ${path} → ${p}`, sha: ED.sha });
    await afterWrite([{ path: p, sha: r.content.sha, size: r.content.size, text: txt }, { path, del: true }]);
    localStorage.removeItem('zt.' + draftKey(path)); ED.dirty = false; toast('Nota spostata. I link con il vecchio nome vanno aggiornati a mano.'); location.hash = 'e/' + encodeURIComponent(p);
  } catch (e) { toast(e.message, true); }
}
function toast(m, err) { document.querySelectorAll('.toast').forEach(t => t.remove()); const t = document.createElement('div'); t.className = 'toast' + (err ? ' bad' : ''); t.textContent = m; document.body.appendChild(t); setTimeout(() => t.remove(), err ? 7000 : 2500); }

/* ---------- router ---------- */
function route() {
  if (!cfg().token) { vSettings(true); return; }
  const h = decodeURIComponent(location.hash.slice(1));
  if (h.startsWith('e/')) { if (ED.unlocked) vEdit(h.slice(2)); else { location.hash = 'n/' + encodeURIComponent(h.slice(2)); } return; }
  if (h.startsWith('n/')) vNote(h.slice(2));
  else if (h.startsWith('q/')) vSearch(h.slice(2));
  else if (h === 'esplora') vExplore();
  else if (h === 'cronologia') vCrono();
  else if (h === 'impostazioni') vSettings(false);
  else vHome();
}
let lastHash = location.hash;
window.addEventListener('hashchange', () => { if (ED.dirty && lastHash.startsWith('#e/') && !confirm('Uscire senza salvare? La bozza resta salvata su questo dispositivo.')) { history.replaceState(null, '', lastHash); return; } ED.dirty = false; lastHash = location.hash; route(); });
window.addEventListener('beforeunload', e => { if (ED.dirty) { e.preventDefault(); e.returnValue = ''; } });
let qt; $('#q').addEventListener('input', e => { clearTimeout(qt); const v = e.target.value; qt = setTimeout(() => { location.hash = v.trim() ? 'q/' + encodeURIComponent(v) : ''; }, 250); });
$('#sync').onclick = async () => { if (!cfg().token) return; try { await sync(false); route(); } catch (e) { alertBar(e.message); } };
function alertBar(m) { const p = document.createElement('p'); p.className = 'err card'; p.textContent = m; view.prepend(p); setTimeout(() => p.remove(), 6000); }

(async () => {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => { });
  if (!cfg().token) { route(); return; }
  const had = await loadCache().catch(() => false);
  if (had) route();
  if (navigator.onLine) { try { await sync(!had); route(); } catch (e) { if (had) alertBar('Aggiornamento non riuscito: ' + e.message); else vSettings(false, e.message); } }
  else if (!had) view.innerHTML = '<p>Sei offline e non ci sono ancora note salvate su questo dispositivo.</p>';
})();
})();
