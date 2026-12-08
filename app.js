/* Zanterra: consultazione delle note del vault dal telefono.
   Legge le note dalla repository GitHub privata con un token di sola lettura salvato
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
const MONTHS = ['Iterio', 'Florio', 'Viridio', 'Emaranio', 'Calidio', 'Alebris', 'Ardesio', 'Dalisio', 'Edanel', 'Piria', 'Cenere', 'Katario', 'Arancio', 'Irimel', 'Austero', 'Pruno', 'Argenio', 'Silenio', 'Metario', 'Tanato'];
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
  s = s.replace(/!\[\[([^\]|]+?)(?:\|(\d+)(?:x\d+)?)?\]\]/g, (m, f, w) => {
    const img = S.imgs.get(norm(f.split('/').pop()));
    if (img) return `<img data-img="${esc(img.path)}" alt="${esc(base(f))}"${w ? ` width="${w}"` : ''}>`;
    const t = resolve(f.split('#')[0]); return t ? `<a class="int" href="#n/${encodeURIComponent(t)}">↪ ${esc(base(t))}</a>` : '';
  });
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
  div.querySelectorAll('table').forEach(t => { const w = document.createElement('div'); w.className = 'tw'; t.replaceWith(w); w.appendChild(t); });
  div.querySelectorAll('a[href^="http"]').forEach(a => { a.target = '_blank'; a.rel = 'noopener'; });
  return div.innerHTML;
}
async function hydrateImages(root) {
  for (const img of root.querySelectorAll('img[data-img]')) {
    const e = S.tree.find(x => x.path === img.dataset.img); if (!e) continue;
    imageURL(e).then(u => { img.src = u; }).catch(() => { img.alt = 'Immagine non disponibile offline'; });
  }
}

/* ---------- viste ---------- */
function setTab(t) { document.querySelectorAll('nav.tabs a').forEach(a => a.classList.toggle('on', a.dataset.t === t)); }
function recent(path) { const r = store.get('recent', []).filter(p => p !== path); r.unshift(path); store.set('recent', r.slice(0, 12)); }
function plain(b) { return b.replace(/!\[\[[^\]]*\]\]/g, '').replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, '$2').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`=>#|]/g, ' ').replace(/\s+/g, ' ').trim(); }
function snippet(n) { const t = plain(n.body.replace(/^#+.*$/gm, '')); return t.length > 120 ? t.slice(0, 118) + '…' : t; }
function noteItem(n, extra) { return `<li><a href="#n/${encodeURIComponent(n.path)}"${n.size === 0 ? ' class="empty"' : ''}>${esc(n.title)}<small>${extra ?? (n.size === 0 ? 'Nota ancora vuota' : esc(snippet(n)))}</small></a></li>`; }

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
  const snip = n => { const i = n.text.indexOf(words[0]); if (i < 0) return esc(snippet(n)); const raw = plain(n.body); const nt = norm(raw); const j = Math.max(0, nt.indexOf(words[0]) - 50); let s = raw.slice(j, j + 140); s = esc(s); for (const w of words) s = s.replace(new RegExp('(' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'ig'), '<mark class="hit">$1</mark>'); return (j ? '…' : '') + s + '…'; };
  view.innerHTML = `<h1>Ricerca</h1><p class="small">${res.length} risultati per «${esc(q)}»</p><ul class="list">${res.slice(0, 80).map(r => noteItem(r.n, snip(r.n))).join('')}</ul>`;
}

function vExplore() {
  setTab('esplora');
  const root = { dirs: new Map(), notes: [] };
  for (const n of S.notes.values()) { const parts = n.path.split('/'); let cur = root; for (const p of parts.slice(0, -1)) { if (!cur.dirs.has(p)) cur.dirs.set(p, { dirs: new Map(), notes: [] }); cur = cur.dirs.get(p); } cur.notes.push(n); }
  const count = d => d.notes.length + [...d.dirs.values()].reduce((a, x) => a + count(x), 0);
  const draw = (d, depth) => [...d.dirs.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([k, v]) => `<details${depth === 0 && k === 'ZANTERRA' ? ' open' : ''}><summary>${esc(k)} <span class="small">(${count(v)})</span></summary><ul>${draw(v, depth + 1)}</ul></details>`).join('') +
    `<ul class="list">${d.notes.sort((a, b) => a.title.localeCompare(b.title)).map(n => noteItem(n, n.size === 0 ? 'Nota ancora vuota' : '')).join('')}</ul>`;
  view.innerHTML = `<h1>Esplora</h1>${draw(root, 0)}`;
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
    eras = tableUnder(tn.body, 'Ere').map(r => ({ id: r[0].toUpperCase(), nome: r[1] || r[0] }));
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
  if (!eras.length) eras = ['M', 'VD', '1E', '2E', '3E', '4E', '5E', '6E'].map(id => ({ id, nome: id }));
  const ei = Object.fromEntries(eras.map((e, i) => [e.id, i]));
  ev = ev.filter(e => e.a.era in ei);
  const key = e => (e.a.y ?? 0) + ((e.a.m || 1) - 1) / 20 + ((e.a.g || 1) - 1) / 420;
  ev.forEach((e, i) => { e.i = i; });
  ev.sort((x, y) => ei[x.a.era] - ei[y.a.era] || (x.a.era === 'M' ? x.i - y.i : key(x) - key(y)));
  return { eras, ev };
}
function dstr(d) { if (!d) return ''; if (d.era === 'M') return 'Tempo mitico'; if (d.era === 'VD') return d.y === 0 ? "Anno 0, l'Ascesa" : `${Math.abs(d.y)} anni prima dell'Ascesa`; return `${d.g ? d.g + ' ' : ''}${d.m ? MONTHS[d.m - 1] + ' ' : ''}${d.y} ${d.era}`; }
function vCrono() {
  setTab('cronologia');
  const { eras, ev } = cronoData(); const series = [...new Set(ev.map(e => e.serie).filter(Boolean))];
  const vis = e => TL.cats.has(e.c) && TL.certs.has(e.cert) && (!TL.serie || e.serie === TL.serie) && (!TL.q || norm(e.t + ' ' + e.d).includes(TL.q));
  const items = ev.filter(vis);
  let body = '';
  for (const er of eras) { const es = items.filter(e => e.a.era === er.id); if (!es.length) continue;
    body += `<div class="era">${esc(er.nome)}</div>` + es.map(e => { const tgt = e.nota ? resolve(e.nota) : null; const inner = `<time>${esc(dstr(e.a))}${e.b && (e.b.y !== e.a.y || e.b.m !== e.a.m) ? ' → ' + esc(dstr(e.b)) : ''} · ${CERT[e.cert]}${e.appr ? ', data indicativa' : ''}</time><b>${esc(e.t)}</b>${e.d ? `<p>${esc(e.d)}</p>` : ''}`;
      return `<div class="ev${e.appr ? ' appr' : ''}" style="--c:${COL[e.c]}">${tgt ? `<a href="#n/${encodeURIComponent(tgt)}">${inner}</a>` : inner}</div>`; }).join(''); }
  view.innerHTML = `<h1>Cronologia</h1>
  <div class="chips" id="tc">${CATS.map(c => `<button class="chip" data-c="${c}" aria-pressed="${TL.cats.has(c)}" style="--c:${COL[c]}"><i></i>${c}</button>`).join('')}</div>
  <div class="chips" id="tf">${Object.entries(CERT).map(([k, v]) => `<button class="chip" data-f="${k}" aria-pressed="${TL.certs.has(k)}" style="--c:var(--mute)"><i></i>${v}</button>`).join('')}
  <select id="ts" aria-label="Serie"><option value="">Tutte le serie</option>${series.map(s => `<option${s === TL.serie ? ' selected' : ''}>${esc(s)}</option>`).join('')}</select></div>
  <p class="small">${items.length} di ${ev.length} eventi. Tocca un evento per aprire la sua nota.</p>
  <div class="tl">${body || '<p class="small">Nessun evento con questi filtri.</p>'}</div>`;
  $('#tc').onclick = e => { const b = e.target.closest('[data-c]'); if (!b) return; const c = b.dataset.c; TL.cats.has(c) ? TL.cats.delete(c) : TL.cats.add(c); vCrono(); };
  $('#tf').onclick = e => { const b = e.target.closest('[data-f]'); if (!b) return; const c = b.dataset.f; TL.certs.has(c) ? TL.certs.delete(c) : TL.certs.add(c); vCrono(); };
  $('#ts').onchange = e => { TL.serie = e.target.value; vCrono(); };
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

/* ---------- router ---------- */
function route() {
  if (!cfg().token) { vSettings(true); return; }
  const h = decodeURIComponent(location.hash.slice(1));
  if (h.startsWith('n/')) vNote(h.slice(2));
  else if (h.startsWith('q/')) vSearch(h.slice(2));
  else if (h === 'esplora') vExplore();
  else if (h === 'cronologia') vCrono();
  else if (h === 'impostazioni') vSettings(false);
  else vHome();
}
window.addEventListener('hashchange', route);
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
