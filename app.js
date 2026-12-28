// PDF編集：画面と操作
import * as pdfjsLib from './lib/pdf.min.mjs';
import { buildPdf, makePdfFromImage, makeBlankPdf, arrowHead } from './save.js';
import * as ST from './stamps.js';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('./lib/pdf.worker.min.mjs', import.meta.url).href;
const PDFLib = window.PDFLib;
const $ = id => document.getElementById(id);
const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const coarse = matchMedia('(pointer:coarse)').matches;
const MAXPX = isIOS ? 5e6 : 14e6;
const SVGNS = 'http://www.w3.org/2000/svg';
const COLORS = [['#111111', '黒'], ['#d01010', '赤'], ['#1060d0', '青'], ['#108040', '緑'], ['#e07000', 'オレンジ'], ['#f5c800', '黄'], ['#ffffff', '白']];

// ───────── 状態 ─────────
const prefs = { penOnly: false, set: { pen: { c: '#111111', w: 1.5 }, hl: { c: '#f5c800', w: 12 }, text: { c: '#d01010', s: 14 }, shape: { c: '#d01010', w: 2 } } };
try { const sv = JSON.parse(localStorage.getItem('pdfhen.prefs') || 'null'); if (sv) { prefs.penOnly = !!sv.penOnly; for (const k in prefs.set) Object.assign(prefs.set[k], sv.set?.[k] || {}); } } catch (e) { /* */ }
const S = {
  docs: {},        // id → { id, name, bytes, js, enc, n, annots: {} }
  pages: [],       // { key, doc, idx, rot, objs: [] }
  forms: {},       // docId → { 欄の名前: 値 }（変えた欄だけ）
  name: '',
  mode: 'edit', tool: 'select', zoom: 1,
  sel: null,       // { key, id }
  selPages: new Set(),
  place: null,     // 貼る予定のハンコ・サイン・画像 { src, w, h, kind }
  pendingSig: null // サイン欄に貼る時の場所
};
const savePrefs = () => ST.store.set('prefs', prefs);
let seq = 0;
const uid = p => p + Date.now().toString(36) + (seq++).toString(36);
const docTool = t => prefs.set[{ pen: 'pen', hl: 'hl', text: 'text', line: 'shape', arrow: 'shape', rect: 'shape', ellipse: 'shape' }[t]];

// ───────── 小さな道具 ─────────
let toastEl = null, toastT = 0;
function toast(msg, ms = 2600) {
  if (!toastEl) { toastEl = document.createElement('div'); toastEl.className = 'toast'; toastEl.setAttribute('role', 'status'); }
  toastEl.textContent = msg; document.body.append(toastEl);
  clearTimeout(toastT); toastT = setTimeout(() => toastEl.remove(), ms);
}
let busyEl = null;
function busy(msg) { if (!msg) { busyEl?.remove(); busyEl = null; return; } if (!busyEl) { busyEl = document.createElement('div'); busyEl.className = 'busy'; busyEl.innerHTML = '<div></div>'; document.body.append(busyEl); } busyEl.firstChild.textContent = msg; }
function se(tag, attrs = {}, text) { const e = document.createElementNS(SVGNS, tag); for (const k in attrs) if (attrs[k] != null) e.setAttribute(k, attrs[k]); if (text != null) e.textContent = text; return e; }
function h(tag, attrs = {}, ...kids) { const e = document.createElement(tag); for (const k in attrs) { if (k === 'class') e.className = attrs[k]; else if (k.startsWith('on')) e[k] = attrs[k]; else if (attrs[k] != null) e.setAttribute(k, attrs[k]); } for (const c of kids) if (c != null) e.append(c); return e; }
const dataUrlToBytes = u => { const s = atob(u.slice(u.indexOf(',') + 1)); const b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i); return b; };
const isPdf = b => b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46 || new TextDecoder('latin1').decode(b.subarray(0, 1024)).includes('%PDF');
const baseName = n => (n || 'PDF').replace(/\.pdf$/i, '');
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const measure = (() => { const c = document.createElement('canvas').getContext('2d'); return (txt, s) => { c.font = `${s}px MPLUS1p, sans-serif`; return c.measureText(txt).width; }; })();
let fontReady = null;
const loadFont = () => fontReady || (fontReady = document.fonts.load('16px MPLUS1p').catch(() => {}));

function sheet(title, build, { onClose } = {}) {
  const wrap = h('div', { class: 'sheet' });
  const pan = h('div', { class: 'pan', role: 'dialog', 'aria-label': title });
  const close = () => { wrap.remove(); onClose && onClose(); };
  pan.append(h('h2', {}, title, h('button', { class: 'x', 'aria-label': '閉じる', onclick: close }, '×')));
  wrap.onclick = e => { if (e.target === wrap) close(); };
  wrap.append(pan); document.body.append(wrap);
  build(pan, close);
  return close;
}

// ───────── 元に戻す ─────────
const U = { stack: [], redo: [] };
const snap = () => ({ pages: S.pages.map(p => ({ ...p, objs: p.objs.slice() })), forms: JSON.parse(JSON.stringify(S.forms)) });
function pushUndo(s) { U.stack.push(s || snap()); if (U.stack.length > 100) U.stack.shift(); U.redo = []; updUndo(); }
function updUndo() { $('bUndo').disabled = !U.stack.length; $('bRedo').disabled = !U.redo.length; }
function restore(s) { S.pages = s.pages; S.forms = s.forms; S.sel = null; const keys = new Set(S.pages.map(p => p.key)); for (const k of [...S.selPages]) if (!keys.has(k)) S.selPages.delete(k); refresh(); changed(); }
function undo() { closeEditor(true); if (!U.stack.length) return; U.redo.push(snap()); restore(U.stack.pop()); updUndo(); }
function redo() { closeEditor(true); if (!U.redo.length) return; U.stack.push(snap()); restore(U.redo.pop()); updUndo(); }
const pageOf = key => S.pages.find(p => p.key === key);
function setObjs(key, objs) { const i = S.pages.findIndex(p => p.key === key); if (i < 0) return; S.pages[i] = { ...S.pages[i], objs }; }

// ───────── 読み込み ─────────
async function addDocBytes(bytes, name, id = uid('d')) {
  const task = pdfjsLib.getDocument({ data: bytes.slice(), cMapUrl: './cmaps/', cMapPacked: true, wasmUrl: './wasm/', isEvalSupported: false, enableXfa: false });
  task.onPassword = (cb, reason) => {
    const pw = prompt(reason === 2 ? 'パスワードが違います。もう一度入れてください' : `「${name}」はパスワードで守られています。パスワードを入れてください`);
    if (pw == null) { task.destroy(); } else cb(pw);
  };
  const js = await task.promise;
  let enc = false;
  try { const d = await PDFLib.PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false }); enc = d.isEncrypted; } catch (e) { enc = true; }
  S.docs[id] = { id, name, bytes, js, enc, n: js.numPages, annots: {} };
  return id;
}

async function fileToPdf(f) {
  const bytes = new Uint8Array(await f.arrayBuffer());
  if (isPdf(bytes)) return { bytes, name: f.name };
  if ((f.type || '').startsWith('image/') || /\.(jpe?g|png|heic|heif|webp|gif|bmp)$/i.test(f.name)) {
    const im = await ST.loadImage(f);
    const { src } = ST.imageForPdf(im, 2600);
    return { bytes: await makePdfFromImage(PDFLib, dataUrlToBytes(src), false), name: f.name.replace(/\.\w+$/, '') + '.pdf' };
  }
  throw new Error(`「${f.name}」はPDFでも画像でもないので開けません`);
}

async function importFiles(files, append, metas) {
  files = [...files]; if (!files.length) return;
  busy('読み込んでいます…');
  const add = [];
  try {
    for (const [fi, f] of files.entries()) {
      try {
        const { bytes, name } = await fileToPdf(f);
        const id = await addDocBytes(bytes, name);
        if (metas && metas[fi]) S.docs[id].drive = metas[fi];
        for (let i = 0; i < S.docs[id].n; i++) add.push({ key: uid('p'), doc: id, idx: i, rot: 0, objs: [] });
        if (S.docs[id].enc) toast(`「${name}」は保護されたPDFです。保存する時はページを画像にして作り直します`, 4500);
      } catch (e) { if (e?.name !== 'PasswordException') toast(e.message || `「${f.name}」を開けませんでした`, 4000); }
    }
  } finally { busy(); }
  if (!add.length) return;
  if (append && S.pages.length) {
    pushUndo();
    // 選んだページの後ろ（選んでいなければ最後）に入れる
    let at = S.pages.length;
    if (S.mode === 'pages' && S.selPages.size) at = Math.max(...S.pages.map((p, i) => S.selPages.has(p.key) ? i : -1)) + 1;
    S.pages.splice(at, 0, ...add);
    toast(`${add.length}ページ足しました`);
  } else {
    U.stack = []; U.redo = []; updUndo();
    S.pages = add; S.forms = {}; S.sel = null; S.selPages.clear(); S.zoom = 1;
    S.driveTarget = metas && files.length === 1 && metas[0] && /\.pdf$/i.test(metas[0].name) ? { ...metas[0] } : null;
    S.name = files.length > 1 ? baseName(files[0].name) + 'ほか' : baseName(files[0].name);
    showDocUI();
  }
  refresh(); changed();
}

// ───────── 画面の切り替え ─────────
function showDocUI() {
  const has = S.pages.length > 0;
  $('start').hidden = has; $('seg').hidden = !has; $('bSave').hidden = !has; $('bPrint').hidden = !has;
  $('ttl').textContent = has ? S.name : 'PDF編集';
  setMode(has ? S.mode : 'edit');
  if (!has) { $('view').hidden = $('grid').hidden = $('tools').hidden = $('pbar').hidden = $('pinfo').hidden = $('zoomBox').hidden = true; }
}
function setMode(m) {
  S.mode = m; const has = S.pages.length > 0;
  $('tEdit').setAttribute('aria-selected', m === 'edit'); $('tPages').setAttribute('aria-selected', m === 'pages');
  $('view').hidden = $('tools').hidden = $('zoomBox').hidden = !(has && m === 'edit');
  $('grid').hidden = $('pbar').hidden = $('pinfo').hidden = !(has && m === 'pages');
  closeEditor(false); deselect();
  if (has) refresh();
}
function refresh() {
  $('pcnt').textContent = S.pages.length ? `（${S.pages.length}）` : '';
  if (!S.pages.length) { showDocUI(); return; }
  if (S.mode === 'edit') layoutView(); else renderGrid();
}

// ───────── 書き込み画面 ─────────
const view = $('view'), pagesEl = $('pages');
const R = new Map(); // key → ページの表示
const io = new IntersectionObserver(ents => {
  for (const en of ents) {
    const e = R.get(en.target.dataset.key); if (!e) continue;
    e.visible = en.isIntersecting;
    if (en.isIntersecting) renderCanvas(e);
    else if (e.canvas && R.size > 6) { e.task?.cancel(); e.canvas.width = 0; e.canvas.remove(); e.canvas = null; e.rendered = 0; }
  }
}, { root: view, rootMargin: '900px 0px' });

const fitWidth = () => Math.min(view.clientWidth - 24, 1100);
let layoutToken = 0;
async function layoutView() {
  const tok = ++layoutToken;
  const fw = fitWidth();
  const keep = new Set();
  const frag = [];
  for (let i = 0; i < S.pages.length; i++) {
    const p = S.pages[i], d = S.docs[p.doc];
    const pdfPage = await d.js.getPage(p.idx + 1);
    if (tok !== layoutToken) return;
    const rotation = (pdfPage.rotate + p.rot) % 360;
    const v1 = pdfPage.getViewport({ scale: 1, rotation });
    const scale = fw / v1.width * S.zoom;
    let e = R.get(p.key);
    const sig = rotation + '@' + scale.toFixed(4);
    if (!e || e.sig !== sig) {
      if (e) { e.task?.cancel(); io.unobserve(e.div); e.div.remove(); }
      e = makePageEl(p, pdfPage, pdfPage.getViewport({ scale, rotation }), sig);
      R.set(p.key, e);
    }
    e.div.querySelector('.no').textContent = `${i + 1} / ${S.pages.length}`;
    keep.add(p.key); frag.push(e.div);
    drawOverlay(e);
    buildForms(e, p);
  }
  for (const [k, e] of R) if (!keep.has(k)) { e.task?.cancel(); io.unobserve(e.div); e.div.remove(); R.delete(k); }
  // 並び順をそろえる
  frag.forEach((div, i) => { if (pagesEl.children[i] !== div) pagesEl.insertBefore(div, pagesEl.children[i] || null); });
  for (const e of R.values()) if (e.visible) renderCanvas(e);
  updFormNote(); updSelBox();
  $('zFit').textContent = Math.round(S.zoom * 100) + '%';
}

function makePageEl(p, pdfPage, vp, sig) {
  const div = h('div', { class: 'pg' }); div.dataset.key = p.key;
  div.style.width = vp.width + 'px'; div.style.height = vp.height + 'px';
  const fl = h('div', { class: 'fl' });
  const svg = se('svg', { class: 'ov', width: vp.width, height: vp.height });
  const g = se('g', { transform: `matrix(${vp.transform.join(' ')})` });
  svg.append(g);
  div.append(h('div', { class: 'no' }), fl, svg);
  pagesEl.append(div);
  const e = { key: p.key, div, fl, svg, g, pdfPage, vp, sig, rendered: 0, canvas: null, task: null, visible: false, formsFor: null };
  io.observe(div);
  return e;
}

async function renderCanvas(e) {
  if (e.rendered === e.vp.scale && e.canvas) return;
  e.task?.cancel();
  const dpr = window.devicePixelRatio || 1;
  let k = dpr; if (e.vp.width * e.vp.height * k * k > MAXPX) k = Math.sqrt(MAXPX / (e.vp.width * e.vp.height));
  const vpR = e.pdfPage.getViewport({ scale: e.vp.scale * k, rotation: e.vp.rotation });
  const c = document.createElement('canvas'); c.className = 'cv';
  c.width = Math.floor(vpR.width); c.height = Math.floor(vpR.height);
  const d = S.docs[pageOf(e.key)?.doc];
  const hasForm = d && (d.annots[e.pdfPage.pageNumber - 1] || []).length > 0;
  const task = e.pdfPage.render({ canvas: c, canvasContext: c.getContext('2d'), viewport: vpR, annotationMode: hasForm ? pdfjsLib.AnnotationMode.ENABLE_FORMS : pdfjsLib.AnnotationMode.ENABLE });
  e.task = task;
  try { await task.promise; } catch (err) { if (err?.name !== 'RenderingCancelledException') console.warn(err); return; }
  if (e.canvas) { e.canvas.width = 0; e.canvas.remove(); }
  e.canvas = c; e.div.insertBefore(c, e.div.firstChild); e.rendered = e.vp.scale; e.task = null;
}

// 書き込んだ物を描く（PDFの座標のまま、viewportの行列で画面に合わせる）
function objEl(o, scale) {
  const g = se('g', { class: 'obj', 'data-id': o.id });
  const hw = Math.max(o.w || 0, 16 / scale);
  const op = o.op ?? 1;
  if (o.t === 'pen') {
    const p = o.pts; let d = `M${p[0]} ${p[1]}`;
    if (p.length === 2) d += ` L${p[0] + 0.01} ${p[1]}`;
    for (let i = 2; i < p.length; i += 2) d += ` L${p[i]} ${p[i + 1]}`;
    g.append(se('path', { d, fill: 'none', stroke: o.c, 'stroke-width': o.w, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', opacity: op }),
      se('path', { d, fill: 'none', stroke: 'transparent', 'stroke-width': hw, 'pointer-events': 'stroke' }));
  } else if (o.t === 'line' || o.t === 'arrow') {
    g.append(se('line', { x1: o.x1, y1: o.y1, x2: o.x2, y2: o.y2, stroke: o.c, 'stroke-width': o.w, 'stroke-linecap': 'round', opacity: op }));
    if (o.t === 'arrow') g.append(se('polygon', { points: arrowHead(o.x1, o.y1, o.x2, o.y2, o.w).map(q => q.join(',')).join(' '), fill: o.c, opacity: op }));
    g.append(se('line', { x1: o.x1, y1: o.y1, x2: o.x2, y2: o.y2, stroke: 'transparent', 'stroke-width': hw, 'pointer-events': 'stroke' }));
  } else if (o.t === 'rect' || o.t === 'ellipse') {
    const x = Math.min(o.x1, o.x2), y = Math.min(o.y1, o.y2), w = Math.abs(o.x2 - o.x1), hh = Math.abs(o.y2 - o.y1);
    const vis = o.t === 'rect' ? se('rect', { x, y, width: w, height: hh }) : se('ellipse', { cx: x + w / 2, cy: y + hh / 2, rx: w / 2, ry: hh / 2 });
    vis.setAttribute('fill', o.fill || 'none'); vis.setAttribute('stroke', o.w > 0 ? o.c : 'none'); vis.setAttribute('stroke-width', o.w || 0); vis.setAttribute('opacity', op);
    g.append(vis);
    if (o.fill) { if (o.fill === '#ffffff') g.append(se('rect', { x, y, width: w, height: hh, fill: 'none', stroke: '#c9d2dc', 'stroke-width': 0.6 / scale * 1.5, 'stroke-dasharray': `${3 / scale} ${3 / scale}`, class: 'wo' })); }
    else { const hit = vis.cloneNode(); hit.setAttribute('stroke', 'transparent'); hit.setAttribute('stroke-width', hw); hit.setAttribute('pointer-events', 'stroke'); g.append(hit); }
  } else if (o.t === 'text') {
    const tg = se('g', { transform: `translate(${o.x} ${o.y}) rotate(${o.r || 0}) scale(1 -1)` });
    const lines = (o.txt || '').split('\n');
    const t = se('text', { 'font-family': 'MPLUS1p, sans-serif', 'font-size': o.s, fill: o.c, opacity: op });
    t.setAttribute('xml:space', 'preserve');
    lines.forEach((ln, i) => t.append(se('tspan', { x: 0, dy: i ? o.s * 1.25 : 0 }, ln || ' ')));
    const w = Math.max(...lines.map(l => measure(l, o.s)), o.s);
    tg.append(se('rect', { x: -2 / scale, y: -o.s * 0.95, width: w + 4 / scale, height: o.s * 1.2 + (lines.length - 1) * o.s * 1.25, fill: 'transparent', 'pointer-events': 'all' }), t);
    g.append(tg);
  } else if (o.t === 'img') {
    const tg = se('g', { transform: `translate(${o.cx} ${o.cy}) rotate(${o.r || 0}) scale(1 -1)` });
    tg.append(se('image', { href: o.src, x: -o.w / 2, y: -o.h / 2, width: o.w, height: o.h, preserveAspectRatio: 'none', opacity: op }));
    g.append(tg);
  }
  return g;
}
function drawOverlay(e) {
  const p = pageOf(e.key); if (!p) return;
  e.g.replaceChildren(...p.objs.map(o => objEl(o, e.vp.scale)));
  if (p.objs.some(o => o.t === 'text')) loadFont().then(() => { if (!e.fontDone) { e.fontDone = true; drawOverlay(e); updSelBox(); } });
}
function redrawPage(key) { const e = R.get(key); if (e) drawOverlay(e); updSelBox(); }

// ───────── 入力欄 ─────────
async function getAnnots(docId, idx) {
  const d = S.docs[docId];
  if (!d.annots[idx]) {
    const pg = await d.js.getPage(idx + 1);
    const all = await pg.getAnnotations({ intent: 'display' });
    d.annots[idx] = all.filter(a => a.subtype === 'Widget' && a.fieldName && !a.hidden && !a.pushButton);
  }
  return d.annots[idx];
}
const formVal = (docId, a) => { const v = S.forms[docId]?.[a.fieldName]; return v !== undefined ? v : (Array.isArray(a.fieldValue) ? a.fieldValue[0] : a.fieldValue); };
function setForm(docId, name, v) { (S.forms[docId] ||= {})[name] = v; syncForms(docId, name); changed(); }
function syncForms(docId, name) {
  for (const e of R.values()) for (const el of e.fl.querySelectorAll('.f')) {
    if (el.dataset.doc !== docId || el.dataset.name !== name || el === document.activeElement) continue;
    const v = S.forms[docId][name];
    if (el.type === 'checkbox') el.checked = !!v && v !== 'Off';
    else if (el.type === 'radio') el.checked = v === el.value;
    else el.value = v ?? '';
  }
}
async function buildForms(e, p) {
  const tag = p.doc + ':' + p.idx + ':' + e.sig;
  if (e.formsFor === tag) { refreshFormValues(e, p); return; }
  e.formsFor = tag;
  const annots = await getAnnots(p.doc, p.idx);
  e.fl.replaceChildren();
  if (annots.length && e.rendered) { e.rendered = 0; if (e.visible) renderCanvas(e); }
  for (const a of annots) {
    const [x1, y1, x2, y2] = e.vp.convertToViewportRectangle(a.rect);
    const L = Math.min(x1, x2), T = Math.min(y1, y2), W = Math.abs(x2 - x1), H = Math.abs(y2 - y1);
    let el;
    if (a.fieldType === 'Tx') {
      el = a.multiLine ? h('textarea', { class: 'f' }) : h('input', { class: 'f', type: 'text' });
      if (a.maxLen) el.maxLength = a.maxLen;
      const fs = a.defaultAppearanceData?.fontSize || 0;
      el.style.fontSize = (fs ? fs * e.vp.scale : Math.min(H * 0.68, 16 * e.vp.scale)) + 'px';
      if (a.textAlignment === 1) el.style.textAlign = 'center'; else if (a.textAlignment === 2) el.style.textAlign = 'right';
      el.value = formVal(p.doc, a) ?? '';
      let before = null;
      el.onfocus = () => { before = snap(); };
      el.oninput = () => setForm(p.doc, a.fieldName, el.value);
      el.onchange = () => { if (before) { pushUndo(before); before = null; } };
    } else if (a.fieldType === 'Btn' && (a.checkBox || a.radioButton)) {
      el = h('input', { class: 'f', type: a.checkBox ? 'checkbox' : 'radio' });
      if (a.radioButton) { el.name = p.doc + ':' + p.key + ':' + a.fieldName; el.value = a.buttonValue; el.checked = formVal(p.doc, a) === a.buttonValue; }
      else { el.value = a.exportValue || 'Yes'; const v = formVal(p.doc, a); el.checked = !!v && v !== 'Off'; }
      el.onchange = () => { pushUndo(); setForm(p.doc, a.fieldName, a.checkBox ? (el.checked ? el.value : 'Off') : a.buttonValue); };
    } else if (a.fieldType === 'Ch') {
      el = h('select', { class: 'f' });
      el.append(h('option', { value: '' }, ''));
      for (const o of a.options || []) el.append(h('option', { value: o.exportValue }, o.displayValue ?? o.exportValue));
      el.value = formVal(p.doc, a) ?? '';
      el.style.fontSize = Math.min(H * 0.6, 16 * e.vp.scale) + 'px';
      el.onchange = () => { pushUndo(); setForm(p.doc, a.fieldName, el.value); };
    } else if (a.fieldType === 'Sig') {
      el = h('button', { class: 'f sig', type: 'button' }, 'ここにサイン');
      el.onclick = () => { S.pendingSig = { key: p.key, rect: a.rect }; openSignSheet(); };
    } else continue;
    if (a.readOnly) el.disabled = true;
    el.dataset.doc = p.doc; el.dataset.name = a.fieldName;
    Object.assign(el.style, { left: L + 'px', top: T + 'px', width: W + 'px', height: H + 'px' });
    if (el.type === 'checkbox' || el.type === 'radio') { const s = Math.min(W, H); Object.assign(el.style, { width: s + 'px', height: s + 'px', left: L + (W - s) / 2 + 'px', top: T + (H - s) / 2 + 'px' }); }
    e.fl.append(el);
  }
  updFormNote();
}
function refreshFormValues(e, p) {
  for (const el of e.fl.querySelectorAll('.f')) {
    if (el.classList.contains('sig')) continue;
    const a = (S.docs[p.doc].annots[p.idx] || []).find(x => x.fieldName === el.dataset.name && (el.type !== 'radio' || x.buttonValue === el.value));
    if (!a) continue;
    const v = formVal(p.doc, a);
    if (el.type === 'checkbox') el.checked = !!v && v !== 'Off';
    else if (el.type === 'radio') el.checked = v === el.value;
    else if (el !== document.activeElement) el.value = v ?? '';
  }
}
function updFormNote() {
  let n = 0;
  for (const p of S.pages) n += (S.docs[p.doc].annots[p.idx] || []).length;
  const fn = $('formnote');
  fn.hidden = !n || S.mode !== 'edit';
  fn.textContent = `このPDFには入力欄が${n}個あります。青い枠をタップして記入できます`;
}

// ───────── 選ぶ・動かす ─────────
function select(key, id) { S.sel = { key, id }; updSelBox(); renderProps(); }
function deselect() { if (!S.sel) return; S.sel = null; updSelBox(); renderProps(); }
const selObj = () => S.sel && pageOf(S.sel.key)?.objs.find(o => o.id === S.sel.id);
let selBoxEl = null;
function updSelBox() {
  selBoxEl?.remove(); selBoxEl = null;
  const o = selObj(), bar = $('selbar');
  if (!o || S.mode !== 'edit') { bar.hidden = true; return; }
  const e = R.get(S.sel.key); const el = e?.g.querySelector(`[data-id="${o.id}"]`);
  if (!el) { bar.hidden = true; return; }
  const br = el.getBoundingClientRect(), pr = e.div.getBoundingClientRect();
  selBoxEl = h('div', { class: 'selbox' });
  const pad = 6;
  Object.assign(selBoxEl.style, { left: br.left - pr.left - pad + 'px', top: br.top - pr.top - pad + 'px', width: br.width + pad * 2 + 'px', height: br.height + pad * 2 + 'px' });
  selBoxEl.append(h('div', { class: 'rz', 'aria-label': '大きさを変える' }));
  e.div.append(selBoxEl);
  bar.hidden = false; $('sbEdit').hidden = o.t !== 'text';
  bar.style.top = view.scrollTop + 8 + 'px';
}
view.addEventListener('scroll', () => { if (!$('selbar').hidden) $('selbar').style.top = view.scrollTop + 8 + 'px'; }, { passive: true });

function moveObj(o, dx, dy) {
  switch (o.t) {
    case 'pen': return { ...o, pts: o.pts.map((v, i) => v + (i % 2 ? dy : dx)) };
    case 'text': return { ...o, x: o.x + dx, y: o.y + dy };
    case 'img': return { ...o, cx: o.cx + dx, cy: o.cy + dy };
    default: return { ...o, x1: o.x1 + dx, y1: o.y1 + dy, x2: o.x2 + dx, y2: o.y2 + dy };
  }
}
function scaleObj(o, ax, ay, k) {
  const X = x => ax + (x - ax) * k, Y = y => ay + (y - ay) * k;
  switch (o.t) {
    case 'pen': return { ...o, pts: o.pts.map((v, i) => i % 2 ? Y(v) : X(v)) };
    case 'text': return { ...o, x: X(o.x), y: Y(o.y), s: clamp(o.s * k, 3, 300) };
    case 'img': return { ...o, cx: X(o.cx), cy: Y(o.cy), w: o.w * k, h: o.h * k };
    default: return { ...o, x1: X(o.x1), y1: Y(o.y1), x2: X(o.x2), y2: Y(o.y2) };
  }
}
function replaceObj(key, o) { const p = pageOf(key); setObjs(key, p.objs.map(x => x.id === o.id ? o : x)); }
function deleteSel() { const o = selObj(); if (!o) return; pushUndo(); const k = S.sel.key; setObjs(k, pageOf(k).objs.filter(x => x.id !== o.id)); S.sel = null; redrawPage(k); renderProps(); changed(); }
function dupSel() { const o = selObj(); if (!o) return; pushUndo(); const n = moveObj({ ...o, id: uid('o') }, 12, -12); const k = S.sel.key; setObjs(k, [...pageOf(k).objs, n]); redrawPage(k); select(k, n.id); changed(); }

const toPdf = (e, cx, cy) => { const r = e.div.getBoundingClientRect(); return e.vp.convertToPdfPoint(cx - r.left, cy - r.top); };
const pageAt = (cx, cy) => { const el = document.elementFromPoint(cx, cy)?.closest('.pg'); return el ? R.get(el.dataset.key) : null; };

// ───────── 指・ペンの操作 ─────────
const DRAW = new Set(['pen', 'hl', 'line', 'arrow', 'rect', 'ellipse', 'white', 'text', 'stamp', 'sign', 'img']);
let act = null;
const touches = new Map();
let pinch = null;

function viewClass() {
  view.classList.toggle('drawing', DRAW.has(S.tool) && !prefs.penOnly);
  view.classList.toggle('pan', !DRAW.has(S.tool) || prefs.penOnly);
  view.classList.toggle('erase', S.tool === 'eraser');
  view.classList.toggle('tdraw', DRAW.has(S.tool));
  view.classList.toggle('tstroke', ['pen', 'hl', 'line', 'arrow', 'rect', 'ellipse', 'white'].includes(S.tool));
}
view.addEventListener('touchstart', e => {
  // ペンだけで書く設定の時、Apple Pencil で画面が動かないようにする
  if (prefs.penOnly && DRAW.has(S.tool) && [...e.touches].some(t => t.touchType === 'stylus')) e.preventDefault();
}, { passive: false });

view.addEventListener('pointerdown', e => {
  if (e.target.closest('.selbar,.ted,.fl .f,.formnote')) return;
  if (e.pointerType === 'touch') touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (touches.size === 2 && view.classList.contains('drawing')) { cancelAct(); startPinch(); return; }
  if (touches.size > 1 || pinch) return;
  if (e.button > 0) return;
  closeEditor(true);
  if (e.target.classList.contains('rz')) { startResize(e); return; }
  const pgEl = e.target.closest('.pg'); const pe = pgEl && R.get(pgEl.dataset.key);
  const tool = S.tool;
  if (tool === 'select') {
    const og = e.target.closest('.obj');
    if (og && pe) { select(pe.key, og.dataset.id); startMove(e, pe); }
    else deselect();
    return;
  }
  if (tool === 'eraser') { act = { type: 'erase', before: snap(), did: false }; eraseAt(e.clientX, e.clientY); view.setPointerCapture(e.pointerId); return; }
  if (!pe) return;
  if (prefs.penOnly && e.pointerType === 'touch') return; // 指は画面を動かす
  e.preventDefault();
  view.setPointerCapture(e.pointerId);
  const [x, y] = toPdf(pe, e.clientX, e.clientY);
  const st = docTool(tool);
  if (tool === 'pen' || tool === 'hl') {
    const o = { id: uid('o'), t: 'pen', pts: [x, y], c: st.c, w: st.w, op: tool === 'hl' ? 0.35 : 1 };
    act = { type: 'pen', e: pe, o, el: null, lx: e.clientX, ly: e.clientY };
    act.el = objEl(o, pe.vp.scale); pe.g.append(act.el);
  } else if (['line', 'arrow', 'rect', 'ellipse', 'white'].includes(tool)) {
    const o = tool === 'white' ? { id: uid('o'), t: 'rect', x1: x, y1: y, x2: x, y2: y, c: '#ffffff', w: 0, fill: '#ffffff' } : { id: uid('o'), t: tool, x1: x, y1: y, x2: x, y2: y, c: st.c, w: st.w };
    act = { type: 'shape', e: pe, o, el: null, sx: e.clientX, sy: e.clientY };
  } else {
    act = { type: 'tap', e: pe, sx: e.clientX, sy: e.clientY, tool };
  }
});
view.addEventListener('pointermove', e => {
  if (touches.has(e.pointerId)) touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pinch) { movePinch(); return; }
  if (!act) return;
  if (act.type === 'pen') {
    const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
    for (const ev of evs) {
      if (Math.hypot(ev.clientX - act.lx, ev.clientY - act.ly) < 1.2) continue;
      act.lx = ev.clientX; act.ly = ev.clientY;
      const [x, y] = toPdf(act.e, ev.clientX, ev.clientY);
      act.o.pts.push(x, y);
    }
    const n = objEl(act.o, act.e.vp.scale); act.el.replaceWith(n); act.el = n;
  } else if (act.type === 'shape') {
    let [x, y] = toPdf(act.e, e.clientX, e.clientY);
    if (e.shiftKey && (act.o.t === 'line' || act.o.t === 'arrow')) { // Shiftで水平・垂直
      if (Math.abs(x - act.o.x1) > Math.abs(y - act.o.y1)) y = act.o.y1; else x = act.o.x1;
    }
    act.o = { ...act.o, x2: x, y2: y };
    const n = objEl(act.o, act.e.vp.scale);
    if (act.el) act.el.replaceWith(n); else act.e.g.append(n);
    act.el = n;
  } else if (act.type === 'move' || act.type === 'resize') moveDrag(e);
  else if (act.type === 'erase') eraseAt(e.clientX, e.clientY);
});
function endPointer(e) {
  touches.delete(e.pointerId);
  if (pinch) { if (touches.size < 2) endPinch(); return; }
  if (!act) return;
  const a = act; act = null;
  if (a.type === 'pen') {
    pushUndo();
    const o = { ...a.o, pts: simplify(a.o.pts, 0.25) };
    setObjs(a.e.key, [...pageOf(a.e.key).objs, o]); drawOverlay(a.e); changed();
  } else if (a.type === 'shape') {
    if (a.el && Math.hypot(e.clientX - a.sx, e.clientY - a.sy) > 6) { pushUndo(); setObjs(a.e.key, [...pageOf(a.e.key).objs, a.o]); changed(); }
    drawOverlay(a.e);
  } else if (a.type === 'tap') {
    if (Math.hypot(e.clientX - a.sx, e.clientY - a.sy) > 10) return;
    const r = a.e.div.getBoundingClientRect();
    if (a.tool === 'text') openEditor(a.e, e.clientX - r.left, e.clientY - r.top, null);
    else placeAsset(a.e, e.clientX, e.clientY, a.tool);
  } else if (a.type === 'move' || a.type === 'resize') {
    if (a.moved) { pushUndo(a.before); changed(); }
    updSelBox();
  } else if (a.type === 'erase') { if (a.did) { pushUndo(a.before); changed(); } }
}
view.addEventListener('pointerup', endPointer);
view.addEventListener('pointercancel', e => { touches.delete(e.pointerId); if (pinch && touches.size < 2) endPinch(); if (act && act.type !== 'move' && act.type !== 'resize') cancelAct(); else if (act) endPointer(e); });
function cancelAct() { if (!act) return; if (act.el) act.el.remove(); if (act.type === 'erase' && act.did) pushUndo(act.before); act = null; }

function startMove(e, pe) {
  const o = selObj(); if (!o) return;
  act = { type: 'move', e: pe, o0: o, start: toPdf(pe, e.clientX, e.clientY), before: snap(), moved: false, sx: e.clientX, sy: e.clientY };
  view.setPointerCapture(e.pointerId);
}
function startResize(e) {
  const o = selObj(); if (!o) return; const pe = R.get(S.sel.key);
  const br = selBoxEl.getBoundingClientRect();
  act = { type: 'resize', e: pe, o0: o, ax: br.left + 6, ay: br.top + 6, d0: Math.hypot(e.clientX - br.left - 6, e.clientY - br.top - 6), anchor: toPdf(pe, br.left + 6, br.top + 6), before: snap(), moved: false };
  view.setPointerCapture(e.pointerId); e.preventDefault();
}
function moveDrag(e) {
  const a = act; let o;
  if (a.type === 'move') {
    if (!a.moved && Math.hypot(e.clientX - a.sx, e.clientY - a.sy) < 3) return;
    const [x, y] = toPdf(a.e, e.clientX, e.clientY);
    o = moveObj(a.o0, x - a.start[0], y - a.start[1]);
  } else {
    const d = Math.hypot(e.clientX - a.ax, e.clientY - a.ay);
    const k = clamp(d / Math.max(a.d0, 10), 0.1, 20);
    o = scaleObj(a.o0, a.anchor[0], a.anchor[1], k);
  }
  a.moved = true;
  replaceObj(a.e.key, o);
  const old = a.e.g.querySelector(`[data-id="${o.id}"]`);
  const n = objEl(o, a.e.vp.scale); old ? old.replaceWith(n) : a.e.g.append(n);
  updSelBox();
}
function eraseAt(cx, cy) {
  const el = document.elementFromPoint(cx, cy)?.closest('.obj'); if (!el) return;
  const pg = el.closest('.pg'); if (!pg) return; const key = pg.dataset.key;
  setObjs(key, pageOf(key).objs.filter(o => o.id !== el.dataset.id));
  act.did = true; redrawPage(key);
}
// 線を間引く（形はほぼそのまま）
function simplify(pts, eps) {
  if (pts.length <= 6) return pts;
  const P = []; for (let i = 0; i < pts.length; i += 2) P.push([pts[i], pts[i + 1]]);
  const keep = new Uint8Array(P.length); keep[0] = keep[P.length - 1] = 1;
  const stack = [[0, P.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop(); let md = 0, mi = -1;
    const [ax, ay] = P[a], [bx, by] = P[b], L = Math.hypot(bx - ax, by - ay) || 1e-9;
    for (let i = a + 1; i < b; i++) { const d = Math.abs((bx - ax) * (ay - P[i][1]) - (ax - P[i][0]) * (by - ay)) / L; if (d > md) { md = d; mi = i; } }
    if (md > eps) { keep[mi] = 1; stack.push([a, mi], [mi, b]); }
  }
  const out = []; P.forEach((q, i) => { if (keep[i]) out.push(+q[0].toFixed(2), +q[1].toFixed(2)); });
  return out;
}

// ───────── 拡大・縮小 ─────────
let zoomPrev = null;
function previewZoom(k, cx, cy) {
  const r = view.getBoundingClientRect();
  if (!zoomPrev) zoomPrev = { z0: S.zoom, ox: cx - r.left + view.scrollLeft, oy: cy - r.top + view.scrollTop, vx: cx - r.left, vy: cy - r.top };
  zoomPrev.k = clamp(zoomPrev.z0 * k, 0.3, 6) / zoomPrev.z0;
  pagesEl.style.transformOrigin = `${zoomPrev.ox}px ${zoomPrev.oy}px`;
  pagesEl.style.transform = `scale(${zoomPrev.k})`;
}
async function commitZoom() {
  if (!zoomPrev) return; const z = zoomPrev; zoomPrev = null;
  pagesEl.style.transform = ''; await setZoom(z.z0 * z.k, z);
}
async function setZoom(nz, anchor) {
  nz = clamp(nz, 0.3, 6); const f = nz / S.zoom; if (Math.abs(f - 1) < 0.01) return;
  const r = view.getBoundingClientRect();
  const a = anchor || { ox: view.scrollLeft + r.width / 2, oy: view.scrollTop + r.height / 2, vx: r.width / 2, vy: r.height / 2 };
  S.zoom = nz; await layoutView();
  view.scrollLeft = a.ox * f - a.vx; view.scrollTop = a.oy * f - a.vy;
}
function startPinch() {
  const [a, b] = [...touches.values()];
  pinch = { d0: Math.hypot(a.x - b.x, a.y - b.y), m0: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, sl: view.scrollLeft, st: view.scrollTop };
}
function movePinch() {
  if (touches.size < 2) return;
  const [a, b] = [...touches.values()];
  const d = Math.hypot(a.x - b.x, a.y - b.y), m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  view.scrollLeft = pinch.sl - (m.x - pinch.m0.x); view.scrollTop = pinch.st - (m.y - pinch.m0.y);
  const k = d / pinch.d0;
  if (Math.abs(k - 1) > 0.04 || zoomPrev) previewZoom(k, pinch.m0.x, pinch.m0.y);
}
function endPinch() { pinch = null; commitZoom(); }
// iPhone・iPad の2本指（画面を動かすモードの時）
view.addEventListener('gesturestart', e => { e.preventDefault(); if (view.classList.contains('pan')) previewZoom(1, e.clientX, e.clientY); });
view.addEventListener('gesturechange', e => { e.preventDefault(); if (zoomPrev && view.classList.contains('pan')) previewZoom(e.scale, e.clientX, e.clientY); });
view.addEventListener('gestureend', e => { e.preventDefault(); if (zoomPrev) commitZoom(); });
// パソコン：Ctrl＋ホイール
let wheelT = 0, wheelK = 1;
view.addEventListener('wheel', e => {
  if (!e.ctrlKey && !e.metaKey) return;
  e.preventDefault();
  wheelK *= Math.exp(-e.deltaY * 0.0022);
  previewZoom(wheelK, e.clientX, e.clientY);
  clearTimeout(wheelT); wheelT = setTimeout(() => { wheelK = 1; commitZoom(); }, 220);
}, { passive: false });
$('zIn').onclick = () => setZoom(S.zoom * 1.25);
$('zOut').onclick = () => setZoom(S.zoom / 1.25);
$('zFit').onclick = () => setZoom(1);

// ───────── 文字 ─────────
let editor = null;
function openEditor(e, cx, cy, obj) {
  closeEditor(true);
  const st = prefs.set.text;
  const s = obj ? obj.s : st.s, c = obj ? obj.c : st.c;
  const fpx = s * e.vp.scale;
  const ta = h('textarea', { class: 'ted', rows: 1, autocapitalize: 'off', spellcheck: 'false', 'aria-label': '書く文字' });
  ta.style.fontSize = Math.max(fpx, 16) + 'px'; // 小さすぎると打ちにくいので、書いている間は大きめに見せる ta.style.color = c === '#ffffff' ? '#888' : c;
  ta.style.left = cx + 'px'; ta.style.top = cy + 'px';
  ta.value = obj ? obj.txt : '';
  e.div.append(ta);
  const fit = () => { ta.style.width = '10px'; ta.style.height = 'auto'; ta.style.width = Math.max(120, ta.scrollWidth + 6) + 'px'; ta.style.height = ta.scrollHeight + 'px'; };
  fit(); ta.oninput = fit;
  ta.onkeydown = ev => { if (ev.key === 'Escape') { ev.preventDefault(); closeEditor(false); } else if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); closeEditor(true); } };
  ta.onblur = () => setTimeout(() => { if (editor && editor.ta === ta) closeEditor(true); }, 0);
  if (obj) { const el = e.g.querySelector(`[data-id="${obj.id}"]`); if (el) el.style.visibility = 'hidden'; }
  editor = { ta, e, cx, cy, obj, fpx, s, c };
  ta.focus({ preventScroll: true });
  loadFont();
}
function closeEditor(commit) {
  if (!editor) return; const ed = editor; editor = null;
  const txt = ed.ta.value.replace(/\s+$/, '');
  ed.ta.remove();
  if (commit) {
    if (ed.obj) {
      pushUndo();
      if (!txt) setObjs(ed.e.key, pageOf(ed.e.key).objs.filter(o => o.id !== ed.obj.id));
      else replaceObj(ed.e.key, { ...ed.obj, txt });
      changed();
    } else if (txt) {
      const [x, y] = ed.e.vp.convertToPdfPoint(ed.cx + 2, ed.cy + ed.fpx * 1.0);
      const o = { id: uid('o'), t: 'text', x, y, s: ed.s, c: ed.c, txt, r: ed.e.vp.rotation };
      pushUndo(); setObjs(ed.e.key, [...pageOf(ed.e.key).objs, o]); changed();
    }
  }
  drawOverlay(ed.e); updSelBox();
}
function editSelText() {
  const o = selObj(); if (!o || o.t !== 'text') return;
  const e = R.get(S.sel.key); const el = e.g.querySelector(`[data-id="${o.id}"]`);
  const br = el.getBoundingClientRect(), pr = e.div.getBoundingClientRect();
  const sel = S.sel; S.sel = null; updSelBox();
  openEditor(e, br.left - pr.left, br.top - pr.top, o);
  void sel;
}

// ───────── ハンコ・サイン・画像を貼る ─────────
async function placeAsset(e, cx, cy, tool) {
  if (S.pendingSig) S.pendingSig = null;
  if (tool === 'img') { pickImage(e, cx, cy); return; }
  if (!S.place || S.place.kind !== tool) { tool === 'stamp' ? openStampSheet() : openSignSheet(); return; }
  const [x, y] = toPdf(e, cx, cy);
  addImgObj(e.key, x, y, S.place.w, S.place.h, S.place.src, e.vp.rotation);
}
function addImgObj(key, cx, cy, w, hh, src, r) {
  const o = { id: uid('o'), t: 'img', cx, cy, w, h: hh, r, src };
  pushUndo(); setObjs(key, [...pageOf(key).objs, o]); redrawPage(key); changed();
  setTool('select'); select(key, o.id);
  return o;
}
function visiblePage() {
  const r = view.getBoundingClientRect(); const y = r.top + r.height / 2;
  let best = null, bd = 1e9;
  for (const e of R.values()) { const b = e.div.getBoundingClientRect(); const d = y < b.top ? b.top - y : y > b.bottom ? y - b.bottom : 0; if (d < bd) { bd = d; best = e; } }
  return best;
}
function pickImage(e, cx, cy) {
  const inp = $('imgIn'); inp.value = '';
  inp.onchange = async () => {
    const f = inp.files[0]; if (!f) return;
    try {
      const im = await ST.loadImage(f); const { src, w, h: hh } = ST.imageForPdf(im, 2000, /png|webp|gif/i.test(f.type));
      e = e || visiblePage(); if (!e) return;
      const pw = e.vp.width / e.vp.scale, ph = e.vp.height / e.vp.scale;
      const k = Math.min(pw * 0.5 / w, ph * 0.5 / hh);
      let x, y;
      if (cx != null) [x, y] = toPdf(e, cx, cy);
      else { const b = e.div.getBoundingClientRect(), vr = view.getBoundingClientRect(); [x, y] = toPdf(e, b.left + b.width / 2, clamp(vr.top + vr.height / 2, b.top, b.bottom)); }
      addImgObj(e.key, x, y, w * k, hh * k, src, e.vp.rotation);
    } catch (err) { toast(err.message); }
  };
  inp.click();
}
// サイン欄の大きさに合わせて貼る
function placeIntoSigField(item) {
  const ps = S.pendingSig; S.pendingSig = null;
  const e = R.get(ps.key); if (!e) return;
  const [x1, y1, x2, y2] = ps.rect; const W = x2 - x1, H = y2 - y1;
  const rot = e.vp.rotation, sideways = rot % 180 !== 0;
  const bw = sideways ? H : W, bh = sideways ? W : H;
  const k = Math.min(bw * 0.95 / item.w, bh * 0.95 / item.h);
  addImgObj(ps.key, x1 + W / 2, y1 + H / 2, item.w * k, item.h * k, item.src, rot);
}

const today = () => { const d = new Date(); return `${String(d.getFullYear()).slice(2)}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`; };
// 実物の大きさ（ポイント）：丸印 10.5mm、日付印 16.5mm
const MM = 72 / 25.4;
function openStampSheet() {
  sheet('ハンコ', (pan, close) => {
    const tabs = h('div', { class: 'tabs2' });
    const body = h('div');
    pan.append(tabs, body);
    const T = [['list', '保存したハンコ'], ['round', '丸い印'], ['date', '日付印'], ['box', '四角いスタンプ'], ['photo', '写真から']];
    let cur = ST.store.get('stamps').length ? 'list' : 'round';
    const draw = () => {
      tabs.replaceChildren(...T.map(([k, l]) => h('button', { 'aria-selected': k === cur, onclick: () => { cur = k; draw(); } }, l)));
      body.replaceChildren();
      const save = (src, w, kindName) => {
        const list = ST.store.get('stamps'); const item = { id: uid('s'), src, w, h: null, name: kindName };
        list.unshift(item);
        if (!ST.store.set('stamps', list.slice(0, 40))) { toast('これ以上保存できません。古いハンコを消してください'); return; }
        choose(item);
      };
      const choose = async item => {
        const sz = await ST.imgSize(item.src);
        const w = item.w, hh = w * sz.h / sz.w;
        S.place = { kind: 'stamp', src: item.src, w, h: hh };
        close();
        if (S.tool !== 'stamp') setTool('stamp');
        renderProps();
        toast('貼りたい所をタップしてください');
      };
      if (cur === 'list') {
        const list = ST.store.get('stamps');
        if (!list.length) { body.append(h('p', { class: 'hint' }, 'まだありません。「丸い印」などから作ってください。')); return; }
        const g = h('div', { class: 'stl' });
        for (const it of list) {
          g.append(h('div', { class: 'it' + (S.place?.src === it.src ? ' on' : '') , onclick: () => choose(it) }, h('img', { src: it.src, alt: it.name || 'ハンコ' }),
            h('button', { class: 'del', 'aria-label': '消す', onclick: ev => { ev.stopPropagation(); ST.store.set('stamps', ST.store.get('stamps').filter(x => x.id !== it.id)); draw(); } }, '×')));
        }
        body.append(h('p', { class: 'hint' }, 'タップして選び、貼りたい所をタップします。'), g);
      } else if (cur === 'round') {
        const nm = h('input', { type: 'text', value: localStorage.getItem('pdfhen.myname') || '', placeholder: '例：尾林', maxlength: 4 });
        const col = colorPick();
        const pv = h('div', { class: 'prev' }); const im = h('img'); pv.append(im);
        const up = () => { im.src = ST.makeRound(nm.value || '印', col.value); };
        nm.oninput = up; col.onchange = up;
        body.append(h('label', { class: 'f' }, '名前（1〜4文字）'), nm, h('label', { class: 'f' }, '色'), col, pv,
          h('button', { class: 'btn pri wide', onclick: () => { localStorage.setItem('pdfhen.myname', nm.value); save(ST.makeRound(nm.value || '印', col.value), 10.5 * MM, '丸い印 ' + nm.value); } }, 'このハンコを使う'));
        document.fonts.ready.then(up); up();
      } else if (cur === 'date') {
        const top = h('input', { type: 'text', value: localStorage.getItem('pdfhen.dtop') || '', placeholder: '例：モトムラ' });
        const dt = h('input', { type: 'text', value: today() });
        const nm = h('input', { type: 'text', value: localStorage.getItem('pdfhen.myname') || '', placeholder: '例：尾林' });
        const col = colorPick();
        const pv = h('div', { class: 'prev' }); const im = h('img'); pv.append(im);
        const up = () => { im.src = ST.makeDate(top.value, dt.value, nm.value, col.value); };
        [top, dt, nm].forEach(x => x.oninput = up); col.onchange = up;
        body.append(h('label', { class: 'f' }, '上の段（会社・部署）'), top, h('label', { class: 'f' }, 'まん中（日付）'), dt, h('label', { class: 'f' }, '下の段（名前）'), nm, h('label', { class: 'f' }, '色'), col, pv,
          h('p', { class: 'hint' }, '日付は使う日に合わせて書き換えてください。'),
          h('button', { class: 'btn pri wide', onclick: () => { localStorage.setItem('pdfhen.dtop', top.value); if (nm.value) localStorage.setItem('pdfhen.myname', nm.value); save(ST.makeDate(top.value, dt.value, nm.value, col.value), 16.5 * MM, '日付印 ' + dt.value); } }, 'このハンコを使う'));
        up();
      } else if (cur === 'box') {
        const txt = h('input', { type: 'text', value: '検図', placeholder: '例：承認' });
        const presets = h('div', { class: 'row' }, ...['承認', '検図', '確認', '済', '訂正', '至急', '受領', '控'].map(w => h('button', { class: 'btn', onclick: () => { txt.value = w; up(); } }, w)));
        const withDate = h('input', { type: 'checkbox', checked: '' });
        const dt = h('input', { type: 'text', value: '20' + today().replace(/\./g, '/') });
        const col = colorPick();
        const pv = h('div', { class: 'prev' }); const im = h('img'); pv.append(im);
        const up = () => { im.src = ST.makeBox(txt.value, withDate.checked ? dt.value : '', col.value); };
        txt.oninput = dt.oninput = up; withDate.onchange = up; col.onchange = up;
        body.append(h('label', { class: 'f' }, '文字'), txt, presets, h('label', { class: 'tg' }, withDate, '2段目に日付を入れる'), dt, h('label', { class: 'f' }, '色'), col, pv,
          h('button', { class: 'btn pri wide', onclick: () => save(ST.makeBox(txt.value, withDate.checked ? dt.value : '', col.value), (withDate.checked ? 24 : 20) * MM, txt.value) }, 'このスタンプを使う'));
        up(); loadFont().then(up);
      } else if (cur === 'photo') {
        const inp = h('input', { type: 'file', accept: 'image/*' });
        const rm = h('input', { type: 'checkbox', checked: '' });
        const pv = h('div', { class: 'prev' }); const im = h('img'); pv.append(im);
        let img = null, src = null;
        const up = () => { if (img) { src = ST.imageToStamp(img, rm.checked); im.src = src; } };
        inp.onchange = async () => { if (inp.files[0]) { img = await ST.loadImage(inp.files[0]); up(); } };
        rm.onchange = up;
        body.append(h('p', { class: 'hint' }, '白い紙に押したハンコを、まっすぐ上から明るい所で撮ってください。'), inp, h('label', { class: 'tg' }, rm, '白い所を透明にする'), pv,
          h('label', { class: 'f' }, '貼る時の大きさ（mm）'), (() => { const s = h('select', {}, ...[10.5, 12, 15, 18, 24, 30].map(v => h('option', { value: v }, v + 'mm'))); s.id = 'phsz'; return s; })(),
          h('button', { class: 'btn pri wide', onclick: () => { if (!src) { toast('写真を選んでください'); return; } save(src, +$('phsz').value * MM, '写真のハンコ'); } }, 'このハンコを使う'));
      }
    };
    draw();
  });
}
function colorPick() {
  const s = h('select', {}, ...[[ST.SHU, '朱色'], ['#1d3f9e', '青'], ['#111111', '黒']].map(([v, l]) => h('option', { value: v }, l)));
  s.value = ST.SHU; return s;
}

function openSignSheet() {
  sheet('サイン', (pan, close) => {
    const body = h('div'); pan.append(body);
    const draw = () => {
      body.replaceChildren();
      const list = ST.store.get('signs');
      if (list.length) {
        const g = h('div', { class: 'stl' });
        for (const it of list) g.append(h('div', { class: 'it', onclick: () => choose(it) }, h('img', { src: it.src, alt: 'サイン' }),
          h('button', { class: 'del', 'aria-label': '消す', onclick: ev => { ev.stopPropagation(); ST.store.set('signs', ST.store.get('signs').filter(x => x.id !== it.id)); draw(); } }, '×')));
        body.append(h('p', { class: 'hint' }, '保存したサインをタップして選びます。'), g, h('label', { class: 'f' }, '新しく書く'));
      }
      const pad = h('canvas', { class: 'pad', 'aria-label': 'サインを書く所' });
      let col = '#111111';
      const cols = h('div', { class: 'row' }, ...[['#111111', '黒'], ['#1d3f9e', '青']].map(([c, l]) => { const b = h('button', { class: 'sw', style: `background:${c}`, 'aria-label': l, 'aria-pressed': c === col, onclick: () => { col = c; cols.querySelectorAll('.sw').forEach(x => x.setAttribute('aria-pressed', x === b)); } }); return b; }));
      const keep = h('input', { type: 'checkbox', checked: '' });
      body.append(pad, cols, h('label', { class: 'tg' }, keep, '次も使えるように保存する'),
        h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => sp.clear() }, '書き直す'), h('button', { class: 'btn pri', style: 'flex:1', onclick: () => {
          const src = sp.toDataURL(); if (!src) { toast('サインを書いてください'); return; }
          const it = { id: uid('g'), src };
          if (keep.checked) { const l = ST.store.get('signs'); l.unshift(it); ST.store.set('signs', l.slice(0, 12)); }
          choose(it);
        } }, 'このサインを使う')),
        h('p', { class: 'hint' }, 'サインは手書きの絵として貼ります（電子証明書の署名ではありません）。'));
      const sp = ST.signaturePad(pad, () => col);
    };
    const choose = async it => {
      const sz = await ST.imgSize(it.src);
      const w = 42 * MM, hh = w * sz.h / sz.w; // 幅42mm
      const item = { kind: 'sign', src: it.src, w, h: hh };
      close();
      if (S.pendingSig) { placeIntoSigField(item); return; }
      S.place = item;
      if (S.tool !== 'sign') setTool('sign');
      renderProps();
      toast('貼りたい所をタップしてください');
    };
    draw();
  }, { onClose: () => { } });
}

// ───────── 道具の帯 ─────────
const ICON = {
  select: '<path d="M6 3l12 9-5.5 1L15 20l-2.5 1-2.5-6.5L6 18z"/>',
  pen: '<path d="M4 20l1-4L16 5l3 3L8 19z"/><path d="M14 7l3 3"/>',
  hl: '<path d="M5 21h8"/><path d="M8 16l-2 2 2 2 2-2"/><path d="M8 16l8-11 3 2-8 11z"/>',
  text: '<path d="M5 6V4h14v2M12 4v16M9 20h6"/>',
  line: '<path d="M5 19L19 5"/>',
  arrow: '<path d="M5 19L19 5M11 5h8v8"/>',
  rect: '<rect x="4" y="6" width="16" height="12" rx="1"/>',
  ellipse: '<ellipse cx="12" cy="12" rx="8.5" ry="6.5"/>',
  white: '<rect x="3" y="7" width="18" height="10" rx="2"/><path d="M7 7v10M17 7v10"/>',
  stamp: '<circle cx="12" cy="11" r="7"/><path d="M12 7v8M9.5 9.5h5"/><path d="M6 21h12"/>',
  sign: '<path d="M3 16c2.5-5 4.5-6 5.5-3s2 3 3.5-.5 3-2.5 4 0 2 2 5 1"/><path d="M3 21h18"/>',
  img: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 16l-5-5-8 8"/>',
  eraser: '<path d="M8 20h12"/><path d="M4.5 15.5l9-9 6 6-7.5 7.5H8z"/><path d="M9 11l6 6"/>',
};
const TOOLS = [['select', '選ぶ'], ['pen', 'ペン'], ['hl', 'マーカー'], ['text', '文字'], ['arrow', '矢印'], ['line', '線'], ['rect', '四角'], ['ellipse', '丸'], ['white', '白で隠す'], ['stamp', 'ハンコ'], ['sign', 'サイン'], ['img', '画像'], ['eraser', '消す']];
function renderTools() {
  $('tbar').replaceChildren(...TOOLS.map(([k, l]) => {
    const b = h('button', { 'aria-pressed': S.tool === k, onclick: () => setTool(k) });
    b.innerHTML = `<svg class="i" viewBox="0 0 24 24">${ICON[k]}</svg>`; b.append(l);
    return b;
  }));
}
function setTool(t) {
  closeEditor(true);
  S.tool = t; if (t !== 'select') deselect();
  renderTools(); renderProps(); viewClass();
  if (t === 'img') pickImage(null);
  if ((t === 'stamp' || t === 'sign') && (!S.place || S.place.kind !== t)) t === 'stamp' ? openStampSheet() : openSignSheet();
  if (t === 'text') loadFont();
}
function swatches(cur, onPick) {
  return COLORS.map(([c, l]) => h('button', { class: 'sw', style: `background:${c}`, 'aria-label': l, 'aria-pressed': c === cur, onclick: () => onPick(c) }));
}
function slider(label, min, max, step, val, unit, onIn) {
  const pv = h('span', { class: 'pv' }, val + unit);
  const r = h('input', { type: 'range', min, max, step, value: val, 'aria-label': label });
  r.oninput = () => { pv.textContent = r.value + unit; onIn(+r.value); };
  return h('label', {}, label, r, pv);
}
function renderProps() {
  const P = $('props'); P.replaceChildren();
  const t = S.tool;
  const hint = s => P.append(h('span', { class: 'hint' }, s));
  if (t === 'select') {
    const o = selObj();
    if (!o) { hint('書いた物をタップで選ぶ・ドラッグで動かす。2本指で拡大'); return; }
    if (o.t !== 'img' && !(o.t === 'rect' && o.fill)) {
      P.append(...swatches(o.c, c => { pushUndo(); replaceObj(S.sel.key, { ...o, c }); redrawPage(S.sel.key); renderProps(); changed(); }));
    }
    if (o.t === 'text') P.append(slider('大きさ', 6, 72, 1, Math.round(o.s), 'pt', v => { const cur = selObj(); replaceObj(S.sel.key, { ...cur, s: v }); redrawPage(S.sel.key); changed(); }));
    else if (o.w > 0 && o.t !== 'img') P.append(slider('太さ', 0.5, 16, 0.5, o.w, 'pt', v => { const cur = selObj(); replaceObj(S.sel.key, { ...cur, w: v }); redrawPage(S.sel.key); changed(); }));
    else if (o.t === 'img') hint('右下の丸で大きさを変えられます');
    return;
  }
  if (['pen', 'hl', 'line', 'arrow', 'rect', 'ellipse'].includes(t)) {
    const st = docTool(t);
    P.append(...swatches(st.c, c => { st.c = c; savePrefs(); renderProps(); }));
    P.append(slider('太さ', 0.5, t === 'hl' ? 30 : 12, 0.5, st.w, 'pt', v => { st.w = v; savePrefs(); }));
    if (coarse && (t === 'pen' || t === 'hl')) {
      const cb = h('input', { type: 'checkbox' }); cb.checked = prefs.penOnly;
      cb.onchange = () => { prefs.penOnly = cb.checked; savePrefs(); viewClass(); };
      P.append(h('label', {}, cb, 'ペンだけで書く'));
    }
  } else if (t === 'text') {
    const st = prefs.set.text;
    P.append(...swatches(st.c, c => { st.c = c; savePrefs(); renderProps(); }));
    P.append(slider('大きさ', 6, 72, 1, st.s, 'pt', v => { st.s = v; savePrefs(); }));
    hint('書きたい所をタップ');
  } else if (t === 'white') hint('隠したい所を指でなぞって四角く囲みます');
  else if (t === 'eraser') hint('消したい書き込みをタップ・なぞる');
  else if (t === 'stamp' || t === 'sign') {
    if (S.place?.kind === t) P.append(h('img', { src: S.place.src, alt: '', style: 'height:32px;max-width:90px' }), h('span', { class: 'hint' }, '貼りたい所をタップ'));
    P.append(h('button', { class: 'btn', onclick: () => t === 'stamp' ? openStampSheet() : openSignSheet() }, t === 'stamp' ? 'ハンコを選ぶ・作る' : 'サインを選ぶ・書く'));
  } else if (t === 'img') {
    P.append(h('button', { class: 'btn', onclick: () => pickImage(null) }, '画像を選ぶ'));
    hint('貼った後、右下の丸で大きさを変えられます');
  }
}

// ───────── ページ画面 ─────────
const grid = $('grid');
const thumbCache = new Map();
let sortable = null;
async function thumb(p) {
  const d = S.docs[p.doc];
  const pg = await d.js.getPage(p.idx + 1);
  const rot = (pg.rotate + p.rot) % 360;
  const k = p.doc + ':' + p.idx + ':' + rot;
  if (thumbCache.has(k)) return thumbCache.get(k);
  const v1 = pg.getViewport({ scale: 1, rotation: rot });
  const sc = Math.min(260 / v1.width, 300 / v1.height) * Math.min(2, window.devicePixelRatio || 1);
  const vp = pg.getViewport({ scale: sc, rotation: rot });
  const c = document.createElement('canvas'); c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
  const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
  await pg.render({ canvas: c, canvasContext: x, viewport: vp }).promise;
  const url = c.toDataURL('image/jpeg', 0.8); c.width = 0;
  thumbCache.set(k, url); return url;
}
// 書き込みもサムネイルに重ねる
function thumbOverlay(p, pdfPage, rot) {
  if (!p.objs.length) return null;
  const vp = pdfPage.getViewport({ scale: 1, rotation: rot });
  const svg = se('svg', { viewBox: `0 0 ${vp.width} ${vp.height}`, style: 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none' });
  const g = se('g', { transform: `matrix(${vp.transform.join(' ')})` });
  for (const o of p.objs) g.append(objEl(o, 1));
  svg.append(g); return svg;
}
async function renderGrid() {
  const multi = new Set(S.pages.map(p => p.doc)).size > 1;
  grid.replaceChildren();
  const items = S.pages.map((p, i) => {
    const im = h('img', { alt: `${i + 1}ページ` });
    const box = h('div', { style: 'position:relative;display:inline-block;max-width:100%;max-height:100%' }, im);
    const it = h('div', { class: 'th' + (S.selPages.has(p.key) ? ' on' : '') },
      h('div', { class: 'ck' }, '✓'), h('div', { class: 'im' }, box),
      h('div', { class: 'cap' }, `${i + 1}`, p.objs.length ? '・書き込みあり' : ''),
      multi ? h('div', { class: 'src' }, S.docs[p.doc].name) : null);
    it.dataset.key = p.key;
    it.onclick = () => { S.selPages.has(p.key) ? S.selPages.delete(p.key) : S.selPages.add(p.key); it.classList.toggle('on'); updPbar(); };
    (async () => {
      im.src = await thumb(p);
      const pg = await S.docs[p.doc].js.getPage(p.idx + 1);
      const ov = thumbOverlay(p, pg, (pg.rotate + p.rot) % 360); if (ov) box.append(ov);
    })();
    return it;
  });
  grid.append(...items);
  sortable?.destroy();
  sortable = window.Sortable.create(grid, {
    animation: 160, delay: 260, delayOnTouchOnly: true, touchStartThreshold: 6, ghostClass: 'ghost', draggable: '.th',
    onEnd: ev => {
      if (ev.oldIndex === ev.newIndex) return;
      pushUndo();
      const keys = [...grid.children].map(c => c.dataset.key);
      const m = new Map(S.pages.map(p => [p.key, p]));
      S.pages = keys.map(k => m.get(k));
      renderGrid(); changed();
    },
  });
  updPbar();
}
function updPbar() {
  const n = S.selPages.size;
  document.querySelectorAll('#pbar [data-need]').forEach(b => b.disabled = !n);
  $('pAllL').textContent = n && n === S.pages.length ? '選ぶのをやめる' : '全部選ぶ';
  $('pinfo').textContent = n ? `${n}ページ選んでいます` : 'タップで選ぶ・長押しで動かして並べ替え';
}
$('pAll').onclick = () => { if (S.selPages.size === S.pages.length) S.selPages.clear(); else S.pages.forEach(p => S.selPages.add(p.key)); renderGrid(); };
const rotSel = d => { pushUndo(); S.pages = S.pages.map(p => S.selPages.has(p.key) ? { ...p, rot: ((p.rot + d) % 360 + 360) % 360 } : p); renderGrid(); changed(); };
$('pRotL').onclick = () => rotSel(-90);
$('pRotR').onclick = () => rotSel(90);
$('pDup').onclick = () => {
  pushUndo(); const out = [];
  for (const p of S.pages) { out.push(p); if (S.selPages.has(p.key)) out.push({ ...p, key: uid('p'), objs: p.objs.map(o => ({ ...o, id: uid('o') })) }); }
  S.pages = out; renderGrid(); changed(); toast('複製しました');
};
$('pDel').onclick = () => {
  const n = S.selPages.size;
  if (n >= S.pages.length) { toast('全部のページは消せません。1ページ以上残してください'); return; }
  pushUndo(); S.pages = S.pages.filter(p => !S.selPages.has(p.key)); S.selPages.clear(); renderGrid(); changed();
  toast(`${n}ページ削除しました（元に戻すボタンで戻せます）`);
};
$('pExtract').onclick = () => { const ps = S.pages.filter(p => S.selPages.has(p.key)); openSave(ps, `${S.name}_抜き出し`); };
$('pSplit').onclick = openSplit;
$('pAdd').onclick = () => openAddChoice();
$('pBlank').onclick = async () => {
  let at = S.pages.length;
  if (S.selPages.size) at = Math.max(...S.pages.map((p, i) => S.selPages.has(p.key) ? i : -1)) + 1;
  // 前のページと同じ大きさ
  let w = 595.28, hh = 841.89;
  const ref = S.pages[at - 1];
  if (ref) { const pg = await S.docs[ref.doc].js.getPage(ref.idx + 1); const [x0, y0, x1, y1] = pg.view; const sw = pg.rotate % 180 !== 0; w = sw ? y1 - y0 : x1 - x0; hh = sw ? x1 - x0 : y1 - y0; }
  const id = await addDocBytes(await makeBlankPdf(PDFLib, w, hh), '白紙');
  pushUndo(); S.pages.splice(at, 0, { key: uid('p'), doc: id, idx: 0, rot: 0, objs: [] }); refresh(); changed(); toast('白紙のページを足しました');
};

// ───────── 保存 ─────────
async function rasterDoc(id, idxs) {
  const d = S.docs[id]; const out = await PDFLib.PDFDocument.create();
  for (let i = 0; i < d.n; i++) {
    if (!idxs.has(i)) { out.addPage([10, 10]); continue; }
    const pg = await d.js.getPage(i + 1); const [x0, y0, x1, y1] = pg.view; const W = x1 - x0, H = y1 - y0;
    const k = Math.min(2.4, Math.sqrt(MAXPX / (W * H)));
    const vp = pg.getViewport({ scale: k, rotation: 0 });
    const c = document.createElement('canvas'); c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
    const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
    await pg.render({ canvas: c, canvasContext: x, viewport: vp }).promise;
    const img = await out.embedJpg(dataUrlToBytes(c.toDataURL('image/jpeg', 0.9))); c.width = 0;
    const page = out.addPage([W, H]); page.setMediaBox(x0, y0, W, H);
    page.drawImage(img, { x: x0, y: y0, width: W, height: H });
    page.setRotation(PDFLib.degrees(pg.rotate));
  }
  return out.save();
}
// 保護されたPDFは入力欄の記入を文字として書く
function formsAsText(p) {
  const vals = S.forms[p.doc]; if (!vals) return [];
  const out = [];
  for (const a of S.docs[p.doc].annots[p.idx] || []) {
    const v = vals[a.fieldName]; if (v === undefined) continue;
    const [x1, y1, x2, y2] = a.rect; const H = Math.abs(y2 - y1), s = Math.min(11, H * 0.7);
    let txt = null;
    if (a.fieldType === 'Tx' || a.fieldType === 'Ch') txt = String(v ?? '');
    else if (a.checkBox) txt = v && v !== 'Off' ? '✓' : null;
    else if (a.radioButton) txt = v === a.buttonValue ? '●' : null;
    if (txt) out.push({ id: uid('o'), t: 'text', x: Math.min(x1, x2) + 2, y: Math.min(y1, y2) + (H - s) / 2 + s * 0.2, s, c: '#000000', txt, r: 0 });
  }
  return out;
}
let fontBytesP = null;
const fontBytes = () => fontBytesP || (fontBytesP = fetch('fonts/MPLUS1p-Regular.ttf').then(r => { if (!r.ok) throw new Error('文字の部品を読み込めませんでした'); return r.arrayBuffer(); }).then(b => new Uint8Array(b)).catch(e => { fontBytesP = null; throw e; }));
async function makeBytes(pages, flatten) {
  const docs = {};
  const list = pages.map(p => ({ doc: p.doc, idx: p.idx, rot: p.rot, objs: p.objs }));
  for (const id of new Set(pages.map(p => p.doc))) {
    const d = S.docs[id];
    if (d.enc) {
      docs[id] = { name: d.name, bytes: await rasterDoc(id, new Set(pages.filter(p => p.doc === id).map(p => p.idx))) };
      list.forEach((l, i) => { if (l.doc === id) l.objs = [...formsAsText(pages[i]), ...l.objs]; });
    } else docs[id] = { name: d.name, bytes: d.bytes };
  }
  const forms = {}; for (const id in S.forms) if (docs[id] && !S.docs[id].enc) forms[id] = S.forms[id];
  return buildPdf(PDFLib, docs, list, forms, { flatten, fontkit: window.fontkit, fontBytes });
}
const canShareFiles = () => { try { return !!navigator.canShare && navigator.canShare({ files: [new File([new Uint8Array(1)], 'a.pdf', { type: 'application/pdf' })] }); } catch (e) { return false; } };
function download(blob, name) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
const safeName = n => (n || 'PDF').replace(/[\\/:*?"<>|]/g, '_').trim() || 'PDF';
function hasFields(pages) { return pages.some(p => (S.docs[p.doc].annots[p.idx] || []).length); }

function openSave(pages = S.pages, defName = S.name + '_編集') {
  closeEditor(true);
  sheet(pages === S.pages ? '保存' : '選んだページを保存', (pan, close) => {
    const nm = h('input', { type: 'text', value: defName });
    const fl = h('input', { type: 'checkbox' });
    const flRow = h('label', { class: 'tg' }, fl, '入力欄を固定する（記入した内容を書き換えできなくする）');
    flRow.hidden = !hasFields(pages);
    const st = h('div', { class: 'hint' }, '作っています…');
    const dl = h('button', { class: 'btn pri wide', disabled: '' }, 'ダウンロード');
    const sh = h('button', { class: 'btn wide', disabled: '' }, '共有（メール・ファイルに保存・LINEなど）');
    sh.hidden = !canShareFiles();
    const dv = h('div', { class: 'drv' });
    pan.append(h('label', { class: 'f' }, 'ファイル名'), nm, flRow, st, dl, sh, dv,
      h('p', { class: 'hint' }, 'ダウンロード・共有では、元のPDFはそのまま残り、新しいファイルができます。'));
    let result = null, ver = 0, drvUi = null;
    const build = async () => {
      const my = ++ver; result = null; dl.disabled = sh.disabled = true; drvUi?.ready(false); st.className = 'hint'; st.textContent = '作っています…';
      try {
        const r = await makeBytes(pages, fl.checked);
        if (my !== ver) return;
        result = r;
        st.className = 'ok';
        st.textContent = `できました（${pages.length}ページ・${(r.bytes.length / 1024 / 1024).toFixed(r.bytes.length > 1048576 ? 1 : 2)}MB）` + (r.notes.length ? '　' + r.notes.join('。') : '');
        dl.disabled = sh.disabled = false; drvUi.ready(true);
      } catch (e) { console.error(e); if (my !== ver) return; st.className = 'msg'; st.textContent = '保存用のPDFを作れませんでした：' + (e.message || e); }
    };
    fl.onchange = build;
    const fname = () => safeName(nm.value) + '.pdf';
    drvUi = driveSaveUi(dv, pages, () => result, fname, () => nm.value, v => { nm.value = v; });
    dl.onclick = () => { if (!result) return; download(new Blob([result.bytes], { type: 'application/pdf' }), fname()); toast('保存しました'); };
    sh.onclick = async () => {
      if (!result) return;
      try { await navigator.share({ files: [new File([result.bytes], fname(), { type: 'application/pdf' })] }); }
      catch (e) { if (e.name !== 'AbortError') toast('共有できませんでした：' + e.message); }
    };
    build();
  });
}

// ───────── 印刷 ─────────
// 書き込み・入力欄の記入を入れたPDFを作ってから印刷する。
// パソコン（iPhone・iPad以外）：PDFのまま印刷（線がきれい）。だめな時とiPhone・iPadは、ページを絵にして印刷する。
let printing = false;
async function printPages(pages) {
  if (printing || !pages.length) return;
  closeEditor(true);
  printing = true; busy('印刷の準備をしています…');
  try {
    const r = await makeBytes(pages, true);
    if (!isIOS && await printPdfDirect(r.bytes)) return;
    await printAsImages(r.bytes);
  } catch (e) { console.error(e); toast('印刷の準備ができませんでした：' + (e.message || e), 4000); }
  finally { busy(); printing = false; }
}
function printPdfDirect(bytes) {
  return new Promise(ok => {
    let done = false;
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
    const fr = document.createElement('iframe');
    Object.assign(fr.style, { position: 'fixed', right: '0', bottom: '0', width: '1px', height: '1px', opacity: '0', border: '0' });
    const fin = v => { if (done) return; done = true; ok(v); setTimeout(() => { fr.remove(); URL.revokeObjectURL(url); }, 60000); };
    fr.onload = () => {
      setTimeout(() => {
        try { fr.contentWindow.focus(); fr.contentWindow.print(); fin(true); } catch (e) { fin(false); }
      }, 400);
    };
    setTimeout(() => fin(false), 8000);
    fr.src = url; document.body.append(fr);
  });
}
async function printAsImages(bytes) {
  const doc = await pdfjsLib.getDocument({ data: bytes, cMapUrl: './cmaps/', cMapPacked: true, wasmUrl: './wasm/', isEvalSupported: false }).promise;
  const area = $('printArea'); area.replaceChildren();
  const urls = [];
  // 縦長・横長の多い方で用紙の向きを決め、合わないページは90度回して大きく印刷する
  const sizes = [];
  for (let i = 1; i <= doc.numPages; i++) { const v = (await doc.getPage(i)).getViewport({ scale: 1 }); sizes.push([v.width, v.height]); }
  const land = sizes.filter(([w, hh]) => w > hh).length > sizes.length / 2;
  let st = document.getElementById('printPageStyle');
  if (!st) { st = document.createElement('style'); st.id = 'printPageStyle'; document.head.append(st); }
  st.textContent = `@page{size:${land ? 'landscape' : 'portrait'};margin:8mm}`;
  const maxPx = isIOS ? 4.5e6 : 9e6;
  for (let i = 1; i <= doc.numPages; i++) {
    busy(`印刷の準備をしています… ${i} / ${doc.numPages}`);
    const pg = await doc.getPage(i);
    const v1 = pg.getViewport({ scale: 1 });
    const k = Math.min(200 / 72, Math.sqrt(maxPx / (v1.width * v1.height)));
    const vp = pg.getViewport({ scale: k });
    const c = document.createElement('canvas'); c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
    const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
    await pg.render({ canvas: c, canvasContext: x, viewport: vp }).promise;
    let out = c;
    if ((vp.width > vp.height) !== land) { // 向きが合わないページは回す
      out = document.createElement('canvas'); out.width = c.height; out.height = c.width;
      const y = out.getContext('2d'); y.translate(out.width, 0); y.rotate(Math.PI / 2); y.drawImage(c, 0, 0);
      c.width = 0;
    }
    const blob = await new Promise(res => out.toBlob(res, 'image/jpeg', 0.92));
    out.width = 0;
    const u = URL.createObjectURL(blob); urls.push(u);
    const im = new Image(); im.src = u; im.alt = '';
    area.append(h('div', { class: 'pp' }, im));
    try { await im.decode(); } catch (e) { /* */ }
  }
  doc.destroy();
  busy();
  const clean = () => { area.replaceChildren(); urls.forEach(u => URL.revokeObjectURL(u)); window.removeEventListener('afterprint', clean); };
  window.addEventListener('afterprint', clean);
  setTimeout(() => window.print(), 50);
}

function parseRanges(s, n) {
  const groups = [];
  for (const part of s.split(/[,、，\s]+/).filter(Boolean)) {
    const m = part.match(/^(\d+)(?:[-~〜ー－](\d+))?$/); if (!m) throw new Error(`「${part}」が読めません。例：1-3, 4, 5-8`);
    let a = +m[1], b = m[2] ? +m[2] : a; if (a > b) [a, b] = [b, a];
    if (a < 1 || b > n) throw new Error(`${n}ページまでで書いてください`);
    groups.push({ label: a === b ? `${a}` : `${a}-${b}`, idx: Array.from({ length: b - a + 1 }, (_, i) => a - 1 + i) });
  }
  if (!groups.length) throw new Error('ページの範囲を書いてください');
  return groups;
}
function openSplit() {
  closeEditor(true);
  const n = S.pages.length;
  sheet('分けて保存', (pan) => {
    const mode = h('select', {}, h('option', { value: 'each' }, '1ページずつ'), h('option', { value: 'n' }, '決まったページ数ごと'), h('option', { value: 'r' }, 'ページの範囲を指定'));
    const every = h('input', { type: 'text', value: '2', inputmode: 'numeric' });
    const rng = h('input', { type: 'text', placeholder: '例：1-3, 4, 5-8' });
    const rowN = h('div', {}, h('label', { class: 'f' }, '何ページごと'), every);
    const rowR = h('div', {}, h('label', { class: 'f' }, '範囲（いくつでも）'), rng);
    const st = h('div', { class: 'hint' });
    const zipB = h('button', { class: 'btn pri wide' }, 'まとめてダウンロード（zip）');
    const shB = h('button', { class: 'btn wide' }, '共有（ファイルに保存・メールなど）');
    shB.hidden = !canShareFiles();
    const sync = () => { rowN.hidden = mode.value !== 'n'; rowR.hidden = mode.value !== 'r'; };
    mode.onchange = sync; sync();
    pan.append(h('p', { class: 'hint' }, `今のページの並び（${n}ページ）で分けます。`), h('label', { class: 'f' }, '分け方'), mode, rowN, rowR, st, zipB, shB);
    const groups = () => {
      if (mode.value === 'each') return S.pages.map((_, i) => ({ label: `${i + 1}`, idx: [i] }));
      if (mode.value === 'n') { const k = Math.max(1, parseInt(every.value, 10) || 1); const g = []; for (let i = 0; i < n; i += k) { const e = Math.min(n, i + k); g.push({ label: e - i === 1 ? `${i + 1}` : `${i + 1}-${e}`, idx: Array.from({ length: e - i }, (_, j) => i + j) }); } return g; }
      return parseRanges(rng.value, n);
    };
    const makeFiles = async () => {
      const gs = groups(); const files = [];
      for (let i = 0; i < gs.length; i++) {
        st.className = 'hint'; st.textContent = `作っています… ${i + 1} / ${gs.length}`;
        const r = await makeBytes(gs[i].idx.map(j => S.pages[j]), true);
        files.push(new File([r.bytes], `${safeName(S.name)}_${gs[i].label}.pdf`, { type: 'application/pdf' }));
      }
      st.className = 'ok'; st.textContent = `${files.length}個のPDFができました`;
      return files;
    };
    let cache = null;
    zipB.onclick = async () => {
      try {
        zipB.disabled = true; const files = await makeFiles();
        const zip = new window.JSZip(); for (const f of files) zip.file(f.name, f);
        download(await zip.generateAsync({ type: 'blob' }), `${safeName(S.name)}_分割.zip`);
      } catch (e) { st.className = 'msg'; st.textContent = e.message; } finally { zipB.disabled = false; }
    };
    // 共有は、作ってからもう一度押してもらう（iPhoneは作るのに時間がかかると共有できないため）
    shB.onclick = async () => {
      try {
        if (!cache) { shB.disabled = true; cache = await makeFiles(); shB.disabled = false; shB.textContent = `${cache.length}個のPDFを共有する`; return; }
        await navigator.share({ files: cache });
      } catch (e) { shB.disabled = false; if (e.name !== 'AbortError') { st.className = 'msg'; st.textContent = e.message; } }
    };
    [mode, every, rng].forEach(x => x.addEventListener('input', () => { cache = null; shB.textContent = '共有（ファイルに保存・メールなど）'; }));
  });
}


// ───────── Googleドライブ ─────────
// ブラウザだけでGoogleにログインし（トークン方式）、ドライブのAPIと直接やり取りする。PDFはほかへは送らない。
const G = (() => {
  const CLIENT_ID = '926491733115-61j55tki0j59b2sc3q0o86hd881tvuat.apps.googleusercontent.com';
  const SCOPE = 'https://www.googleapis.com/auth/drive';
  const API = 'https://www.googleapis.com/drive/v3', UP = 'https://www.googleapis.com/upload/drive/v3';
  const REDIRECT = new URL('./', location.href).href;
  const KEY = 'pdfhen.gtok';
  const standalone = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
  let tc = null, gisP = null;
  const read = () => { try { const t = JSON.parse(localStorage.getItem(KEY) || 'null'); return t && t.exp > Date.now() + 60000 ? t : null; } catch (e) { return null; } };
  const write = t => { try { localStorage.setItem(KEY, JSON.stringify(t)); } catch (e) { /* */ } };
  const loadGis = () => gisP || (gisP = new Promise((ok, ng) => {
    if (window.google?.accounts?.oauth2) return ok();
    const sc = document.createElement('script'); sc.src = 'https://accounts.google.com/gsi/client'; sc.async = true;
    sc.onload = () => ok(); sc.onerror = () => { gisP = null; ng(new Error('Googleのログイン部品を読み込めませんでした（電波を確かめてください）')); };
    document.head.append(sc);
  }));
  const hintEmail = () => localStorage.getItem('pdfhen.gmail') || '';
  function redirectLogin(after) {
    const state = Math.random().toString(36).slice(2) + Date.now().toString(36);
    localStorage.setItem('pdfhen.gstate', state);
    localStorage.setItem('pdfhen.gafter', JSON.stringify(after || null));
    const q = new URLSearchParams({ client_id: CLIENT_ID, redirect_uri: REDIRECT, response_type: 'token', scope: SCOPE, include_granted_scopes: 'true', state, prompt: hintEmail() ? '' : 'select_account' });
    if (hintEmail()) q.set('login_hint', hintEmail());
    const go = () => { location.href = 'https://accounts.google.com/o/oauth2/v2/auth?' + q.toString(); };
    S.pages.length ? persist().then(go, go) : go();
  }
  const api = {
    token: () => read()?.at || null,
    email: () => read()?.email || hintEmail() || '',
    standalone,
    preload() { if (!standalone()) loadGis().catch(() => {}); },
    // ボタンを押した時に呼ぶ（ログインの窓は押した時しか開けないため）
    login(after) {
      const t = read(); if (t) return Promise.resolve(t.at);
      // ホーム画面に追加したアプリの時と、ログインの部品がまだ無い時は、Googleの画面へ移ってログインして戻る
      if (standalone() || !window.google?.accounts?.oauth2) { redirectLogin(after); return new Promise(() => {}); }
      return new Promise((ok, ng) => {
        try {
          if (!tc) tc = google.accounts.oauth2.initTokenClient({ client_id: CLIENT_ID, scope: SCOPE, callback: () => {}, error_callback: () => {} });
          tc.callback = async r => {
            if (r.error) { ng(new Error(r.error === 'access_denied' ? 'ドライブの使用が許可されませんでした' : 'ログインできませんでした（' + r.error + '）')); return; }
            const t = { at: r.access_token, exp: Date.now() + (+r.expires_in || 3600) * 1000 };
            write(t); await api.whoami(); ok(t.at);
          };
          tc.error_callback = e => ng(new Error(e?.type === 'popup_closed' ? 'ログインの窓が閉じられました' : e?.type === 'popup_failed_to_open' ? 'ログインの窓を開けませんでした。ポップアップを許可してください' : 'ログインできませんでした'));
          tc.requestAccessToken({ prompt: hintEmail() ? '' : 'select_account', hint: hintEmail() || undefined });
        } catch (e) { ng(e); }
      });
    },
    async whoami() {
      try {
        const j = await api.get('/about?fields=user(emailAddress,displayName)');
        const t = read(); if (t) { t.email = j.user?.emailAddress || ''; write(t); }
        if (j.user?.emailAddress) localStorage.setItem('pdfhen.gmail', j.user.emailAddress);
      } catch (e) { /* */ }
    },
    logout() {
      const t = read(); localStorage.removeItem(KEY);
      try { if (t && window.google?.accounts?.oauth2) google.accounts.oauth2.revoke(t.at, () => {}); } catch (e) { /* */ }
    },
    async fetch(url, opt = {}) {
      const t = read(); if (!t) { const e = new Error('ログインが切れました。もう一度ボタンを押してください'); e.auth = true; throw e; }
      const r = await fetch(url.startsWith('http') ? url : API + url, { ...opt, headers: { ...(opt.headers || {}), Authorization: 'Bearer ' + t.at } });
      if (r.status === 401) { localStorage.removeItem(KEY); const e = new Error('ログインが切れました。もう一度ボタンを押してください'); e.auth = true; throw e; }
      if (!r.ok) { let m = ''; try { m = (await r.json()).error?.message || ''; } catch (e) { /* */ } throw new Error(`ドライブとのやり取りに失敗しました（${r.status}${m ? '：' + m : ''}）`); }
      return r;
    },
    async get(path) { return (await api.fetch(path)).json(); },
    async list(q, { order = 'folder,name_natural', page = '' } = {}) {
      const p = new URLSearchParams({ q, fields: 'nextPageToken,files(id,name,mimeType,modifiedTime,size,parents,shortcutDetails)', orderBy: order, pageSize: '200', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true' });
      if (page) p.set('pageToken', page);
      return api.get('/files?' + p.toString());
    },
    async meta(id) { return api.get(`/files/${encodeURIComponent(id)}?fields=id,name,parents,mimeType&supportsAllDrives=true`); },
    async download(id) { return (await api.fetch(`/files/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`)).blob(); },
    async create(bytes, name, folderId) {
      const b = 'pdfhen' + Math.random().toString(36).slice(2);
      const meta = { name, mimeType: 'application/pdf', parents: [folderId || 'root'] };
      const body = new Blob([`--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${b}\r\nContent-Type: application/pdf\r\n\r\n`, bytes, `\r\n--${b}--`]);
      return (await api.fetch(UP + '/files?uploadType=multipart&supportsAllDrives=true&fields=id,name,parents', { method: 'POST', headers: { 'Content-Type': 'multipart/related; boundary=' + b }, body })).json();
    },
    async overwrite(id, bytes) {
      return (await api.fetch(UP + `/files/${encodeURIComponent(id)}?uploadType=media&supportsAllDrives=true&fields=id,name,parents`, { method: 'PATCH', headers: { 'Content-Type': 'application/pdf' }, body: new Blob([bytes], { type: 'application/pdf' }) })).json();
    },
    // ログイン（別の画面へ行く方式）から戻った時
    init() {
      const hs = new URLSearchParams(location.hash.slice(1));
      if (hs.get('access_token') || hs.get('error')) {
        const ok = hs.get('state') && hs.get('state') === localStorage.getItem('pdfhen.gstate');
        history.replaceState(null, '', location.pathname + location.search);
        localStorage.removeItem('pdfhen.gstate');
        let after = null; try { after = JSON.parse(localStorage.getItem('pdfhen.gafter') || 'null'); } catch (e) { /* */ }
        localStorage.removeItem('pdfhen.gafter');
        if (!ok) { toast('ログインの確認ができませんでした。もう一度お試しください', 4000); return; }
        if (hs.get('error')) { toast(hs.get('error') === 'access_denied' ? 'ドライブの使用が許可されませんでした' : 'ログインできませんでした', 4000); return; }
        write({ at: hs.get('access_token'), exp: Date.now() + (+hs.get('expires_in') || 3600) * 1000 });
        api.whoami();
        (async () => {
          if (after?.resume) { try { const st = await DB.get('state', 'cur'); if (st?.pages?.length) await resume(); } catch (e) { /* */ } }
          if (after?.then === 'open' || after?.then === 'add') openDriveBrowser(after.then);
          else if (after?.then === 'save') { openSave(); }
          else toast('Googleドライブにログインしました');
        })();
      }
      api.preload();
    },
  };
  return api;
})();

const fmtSize = n => !n ? '' : n > 1048576 ? (n / 1048576).toFixed(1) + 'MB' : Math.max(1, Math.round(n / 1024)) + 'KB';
const fmtDate = t => { try { const d = new Date(t); return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`; } catch (e) { return ''; } };
const qEsc = s => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
const FOLDER = 'application/vnd.google-apps.folder';
const myFolder = () => { try { return JSON.parse(localStorage.getItem('pdfhen.gfolder') || 'null'); } catch (e) { return null; } };

function openAddChoice() {
  sheet('ページを足す', (pan, close) => {
    pan.classList.add('menu');
    pan.append(
      h('button', { class: 'btn', onclick: () => { close(); openFiles(true); } }, 'この端末のPDF・画像から'),
      h('button', { class: 'btn', onclick: () => { close(); openDriveBrowser('add'); } }, 'Googleドライブから'));
  });
}

// ログインが要る操作の入口。ログインしていなければ、押した時にログインする
async function needDrive(then) {
  if (G.token()) return true;
  try { await G.login({ then, resume: S.pages.length > 0 }); return true; }
  catch (e) { toast(e.message, 4000); return false; }
}

// mode: 'open'（開く）・'add'（後ろに足す）・'folder'（保存先を選ぶ。onPick に {id,name}）
async function openDriveBrowser(mode, onPick) {
  closeEditor(true);
  if (!(await needDrive(mode === 'folder' ? 'save' : mode))) return;
  const title = mode === 'folder' ? '保存するフォルダを選ぶ' : mode === 'add' ? 'Googleドライブから足す' : 'Googleドライブから開く';
  sheet(title, (pan, close) => {
    const tabs = h('div', { class: 'tabs2' });
    const search = h('input', { type: 'text', placeholder: mode === 'folder' ? 'フォルダ名で探す' : 'ファイル名で探す', enterkeyhint: 'search' });
    const crumb = h('div', { class: 'crumb' });
    const listEl = h('div', { class: 'dlist' });
    const foot = h('div', { class: 'row' });
    const who = h('p', { class: 'hint' }, `ログイン中：${G.email() || 'Googleアカウント'}`);
    pan.append(tabs, search, crumb, listEl, foot, who);
    const picked = new Map(); // 開くで選んだファイル
    let place = 'my', stack = [{ id: 'root', name: 'マイドライブ' }], loadTok = 0;
    const T = mode === 'folder' ? [['my', 'マイドライブ'], ['shared', '共有アイテム']] : [['my', 'マイドライブ'], ['recent', '最近のPDF'], ['shared', '共有アイテム']];
    const fav = myFolder();
    const drawTabs = () => tabs.replaceChildren(...T.map(([k, l]) => h('button', { 'aria-selected': place === k, onclick: () => { place = k; search.value = ''; stack = k === 'my' ? [{ id: 'root', name: 'マイドライブ' }] : []; load(); } }, l)),
      ...(fav && mode !== 'folder' ? [h('button', { onclick: () => { place = 'my'; search.value = ''; stack = [{ id: 'root', name: 'マイドライブ' }, { id: fav.id, name: fav.name }]; load(); } }, '★ ' + fav.name)] : []));
    const typeQ = mode === 'folder' ? `mimeType='${FOLDER}'` : `(mimeType='${FOLDER}' or mimeType='application/pdf' or mimeType='image/jpeg' or mimeType='image/png')`;
    const drawFoot = () => {
      foot.replaceChildren();
      if (mode === 'folder') {
        const cur = stack[stack.length - 1];
        if (cur) foot.append(h('button', { class: 'btn pri', style: 'flex:1', onclick: () => { close(); onPick({ id: cur.id, name: cur.name }); } }, `「${cur.name}」に保存する`));
      } else {
        const n = picked.size;
        foot.append(h('button', { class: 'btn pri', style: 'flex:1', disabled: n ? null : '', onclick: () => openPicked() }, n ? `${n}個を${mode === 'add' ? '足す' : '開く'}` : 'ファイルをタップして選ぶ'));
      }
    };
    const openPicked = async () => {
      const items = [...picked.values()]; close();
      busy('ドライブから読み込んでいます…');
      const files = [], metas = [];
      try {
        for (const it of items) {
          const blob = await G.download(it.id);
          files.push(new File([blob], it.name, { type: it.mimeType }));
          metas.push({ id: it.id, name: it.name, parent: it.parent?.id || (it.parents || [])[0] || null, parentName: it.parent?.name || '' });
        }
      } catch (e) { busy(); toast(e.message, 4000); return; }
      busy();
      await importFiles(files, mode === 'add' && S.pages.length > 0, metas);
    };
    const row = (it) => {
      const isF = it.mimeType === FOLDER;
      const sel = picked.has(it.id);
      const el = h('button', { class: 'ditem' + (sel ? ' on' : ''), type: 'button' },
        h('span', { class: 'dic' }, isF ? '📁' : it.mimeType === 'application/pdf' ? 'PDF' : '画像'),
        h('span', { class: 'dnm' }, it.name, h('small', {}, isF ? '' : [fmtDate(it.modifiedTime), fmtSize(+it.size)].filter(Boolean).join('・'))),
        isF ? h('span', { class: 'dgo' }, '›') : h('span', { class: 'dck' }, sel ? '✓' : ''));
      el.onclick = () => {
        if (isF) { search.value = ''; if (place !== 'my') { place = 'my'; stack = [{ id: 'root', name: 'マイドライブ' }]; } stack.push({ id: it.id, name: it.name }); load(); return; }
        const parent = stack[stack.length - 1] || null;
        if (picked.has(it.id)) picked.delete(it.id); else picked.set(it.id, { ...it, parent });
        el.classList.toggle('on'); el.querySelector('.dck').textContent = picked.has(it.id) ? '✓' : '';
        drawFoot();
      };
      return el;
    };
    const drawCrumb = () => {
      crumb.replaceChildren(...stack.flatMap((c, i) => [i ? h('span', {}, ' › ') : null, h('button', { type: 'button', onclick: () => { stack = stack.slice(0, i + 1); load(); } }, c.name)]).filter(Boolean));
      crumb.hidden = !stack.length;
    };
    async function load() {
      const my = ++loadTok; drawTabs(); drawCrumb(); drawFoot();
      listEl.replaceChildren(h('p', { class: 'hint' }, '読み込んでいます…'));
      try {
        let q, order = 'folder,name_natural';
        const s = search.value.trim();
        if (s) q = `name contains '${qEsc(s)}' and ${typeQ} and trashed=false`;
        else if (place === 'recent') { q = `mimeType='application/pdf' and trashed=false`; order = 'modifiedTime desc'; }
        else if (place === 'shared' && !stack.length) q = `sharedWithMe=true and ${typeQ} and trashed=false`;
        else q = `'${qEsc(stack[stack.length - 1].id)}' in parents and ${typeQ} and trashed=false`;
        const out = []; let page = '';
        do { const j = await G.list(q, { order, page }); out.push(...(j.files || [])); page = j.nextPageToken || ''; } while (page && out.length < 1000 && place !== 'recent');
        if (my !== loadTok) return;
        listEl.replaceChildren(...(out.length ? out.slice(0, place === 'recent' ? 50 : 1000).map(row) : [h('p', { class: 'hint' }, mode === 'folder' ? 'この中にフォルダはありません。' : 'PDFやフォルダが見つかりません。')]));
      } catch (e) {
        if (my !== loadTok) return;
        listEl.replaceChildren(...[h('p', { class: 'msg' }, e.message), e.auth ? h('button', { class: 'btn', onclick: async () => { if (await needDrive(mode === 'folder' ? 'save' : mode)) load(); } }, 'もう一度ログイン') : null].filter(Boolean));
      }
    }
    let st = 0; search.oninput = () => { clearTimeout(st); st = setTimeout(load, 350); };
    load();
  });
}

// 保存の画面の「Googleドライブに保存」の欄
function driveSaveUi(box, pages, getResult, fname, getName, setName) {
  const whole = pages === S.pages;
  const tgt = whole ? S.driveTarget : null;
  let folder = (tgt && tgt.parent) ? { id: tgt.parent, name: tgt.parentName || '元のフォルダ' } : (myFolder() || { id: 'root', name: 'マイドライブ' });
  const btn = h('button', { class: 'btn wide gbtn', disabled: '' }, 'Googleドライブに保存');
  const fRow = h('div', { class: 'row' });
  const modeNew = h('input', { type: 'radio', name: 'gmode', value: 'new' });
  const modeOver = h('input', { type: 'radio', name: 'gmode', value: 'over' });
  const modeBox = h('div', {}, h('label', { class: 'tg' }, modeOver, `上書きする（ドライブの「${tgt?.name || ''}」を新しくする。前の版はドライブの版の履歴に残ります）`), h('label', { class: 'tg' }, modeNew, '別の名前で新しく保存する'));
  modeBox.hidden = !tgt;
  (tgt ? modeOver : modeNew).checked = true;
  const favCk = h('input', { type: 'checkbox' });
  const msg = h('div', { class: 'hint' });
  let ready = false, busyUp = false;
  const draw = () => {
    const over = tgt && modeOver.checked;
    fRow.replaceChildren(...[h('span', { class: 'hint', style: 'flex:1' }, over ? `保存先：ドライブの「${tgt.name}」` : `保存先：📁 ${folder.name}`),
      over ? null : h('button', { class: 'btn', type: 'button', onclick: () => openDriveBrowser('folder', f => { folder = f; draw(); reopenHint(); }) }, '保存先を変える')].filter(Boolean));
    favCk.checked = myFolder()?.id === folder.id;
    favLbl.hidden = !!over;
    btn.textContent = over ? 'Googleドライブに上書き保存' : 'Googleドライブに保存';
    btn.disabled = !ready || busyUp;
  };
  const favLbl = h('label', { class: 'tg' }, favCk, 'このフォルダをいつもの保存先にする');
  favCk.onchange = () => { if (favCk.checked) localStorage.setItem('pdfhen.gfolder', JSON.stringify(folder)); else if (myFolder()?.id === folder.id) localStorage.removeItem('pdfhen.gfolder'); };
  modeNew.onchange = modeOver.onchange = draw;
  // フォルダを選ぶ画面は保存の画面の上に重なる。戻ったら知らせる
  const reopenHint = () => { msg.className = 'hint'; msg.textContent = `保存先を「${folder.name}」にしました`; };
  btn.onclick = async () => {
    const r = getResult(); if (!r || busyUp) return;
    if (!G.token()) { if (!(await needDrive('save'))) return; }
    busyUp = true; draw(); msg.className = 'hint'; msg.textContent = 'ドライブに保存しています…';
    try {
      let f;
      const over = tgt && modeOver.checked;
      if (over) f = await G.overwrite(tgt.id, r.bytes);
      else {
        // 同じ名前のファイルがフォルダにある時は確かめる
        const nm = fname();
        const same = await G.list(`name='${qEsc(nm)}' and '${qEsc(folder.id)}' in parents and trashed=false and mimeType='application/pdf'`, { order: 'modifiedTime desc' });
        if (same.files?.length && !confirm(`「${folder.name}」には同じ名前の「${nm}」がもうあります。別のファイルとしてもう1つ保存しますか？`)) { busyUp = false; draw(); msg.textContent = '保存をやめました。ファイル名を変えるか、上書きを選んでください'; return; }
        f = await G.create(r.bytes, nm, folder.id);
      }
      S.driveTarget = { id: f.id, name: f.name, parent: over ? tgt.parent : folder.id, parentName: over ? tgt.parentName : folder.name };
      if (whole) { S.name = baseName(f.name); $('ttl').textContent = S.name; }
      changed();
      msg.className = 'ok'; msg.textContent = over ? `ドライブの「${f.name}」を上書きしました` : `ドライブの「${folder.name}」に「${f.name}」を保存しました`;
      toast('Googleドライブに保存しました');
    } catch (e) {
      msg.className = 'msg'; msg.textContent = e.message;
    } finally { busyUp = false; draw(); }
  };
  box.append(h('div', { class: 'gsec' }, h('div', { class: 'gtt' }, 'Googleドライブ'), modeBox, fRow, favLbl, btn, msg,
    G.token() ? null : h('p', { class: 'hint' }, '初めての時と、1時間ほどたった後は、押すとGoogleのログインが出ます。')));
  draw();
  return { ready(v) { ready = v; draw(); } };
}

// ───────── 続きから（この端末のブラウザの中に保存） ─────────
const DB = {
  db: null,
  open() { return this.db || (this.db = new Promise((ok, ng) => { const r = indexedDB.open('pdfhen', 1); r.onupgradeneeded = () => { r.result.createObjectStore('docs'); r.result.createObjectStore('state'); }; r.onsuccess = () => ok(r.result); r.onerror = () => ng(r.error); })); },
  async tx(store, mode, fn) { const db = await this.open(); return new Promise((ok, ng) => { const t = db.transaction(store, mode); const req = fn(t.objectStore(store)); t.oncomplete = () => ok(req?.result); t.onerror = () => ng(t.error); }); },
  put(store, key, v) { return this.tx(store, 'readwrite', s => s.put(v, key)); },
  get(store, key) { return this.tx(store, 'readonly', s => s.get(key)); },
  clear() { return Promise.all([this.tx('docs', 'readwrite', s => s.clear()), this.tx('state', 'readwrite', s => s.clear())]); },
};
let saveT = 0;
function changed() { clearTimeout(saveT); saveT = setTimeout(persist, 1200); }
async function persist() {
  if (!S.pages.length) return;
  try {
    const ids = [...new Set([...S.pages.map(p => p.doc), ...U.stack.flatMap(s => s.pages.map(p => p.doc))])];
    for (const id of ids) { const d = S.docs[id]; if (d && !d.stored) { await DB.put('docs', id, { name: d.name, bytes: d.bytes, drive: d.drive || null }); d.stored = true; } }
    await DB.put('state', 'cur', { pages: S.pages, forms: S.forms, name: S.name, driveTarget: S.driveTarget || null, at: Date.now(), ids: S.pages.map(p => p.doc).filter((v, i, a) => a.indexOf(v) === i) });
  } catch (e) { console.warn('続きの保存に失敗', e); }
}
async function resume() {
  busy('前回の続きを開いています…');
  try {
    const st = await DB.get('state', 'cur'); if (!st) return;
    for (const id of st.ids) { const d = await DB.get('docs', id); if (d) { await addDocBytes(d.bytes, d.name, id); S.docs[id].stored = true; S.docs[id].drive = d.drive || null; } }
    S.pages = st.pages.filter(p => S.docs[p.doc]); S.forms = st.forms || {}; S.name = st.name || 'PDF'; S.driveTarget = st.driveTarget || null;
    U.stack = []; U.redo = []; updUndo(); S.zoom = 1;
    showDocUI(); refresh();
  } catch (e) { toast('前回の続きを開けませんでした：' + e.message); }
  finally { busy(); }
}
async function closeDoc() {
  closeEditor(false);
  for (const d of Object.values(S.docs)) d.js?.destroy();
  S.docs = {}; S.pages = []; S.forms = {}; S.sel = null; S.selPages.clear(); S.driveTarget = null; U.stack = []; U.redo = []; updUndo();
  for (const e of R.values()) { e.task?.cancel(); io.unobserve(e.div); } R.clear(); pagesEl.replaceChildren(); grid.replaceChildren(); thumbCache.clear();
  try { await DB.clear(); } catch (e) { /* */ }
  $('sResume').hidden = true;
  showDocUI();
}

// ───────── メニュー・ボタン ─────────
function openFiles(append) { const f = $('fileIn'); f.value = ''; f.onchange = () => importFiles(f.files, append); f.click(); }
$('sOpen').onclick = () => openFiles(false);
$('sDrive').onclick = () => openDriveBrowser('open');
$('sBlank').onclick = async () => {
  const id = await addDocBytes(await makeBlankPdf(PDFLib), '白紙');
  S.pages = [{ key: uid('p'), doc: id, idx: 0, rot: 0, objs: [] }]; S.forms = {}; S.name = '白紙'; S.zoom = 1; S.driveTarget = null;
  U.stack = []; U.redo = []; updUndo(); showDocUI(); refresh(); changed();
};
$('sResume').onclick = resume;
$('bUndo').onclick = undo; $('bRedo').onclick = redo;
$('bSave').onclick = () => openSave();
$('bPrint').onclick = () => printPages(S.pages);
$('tEdit').onclick = () => setMode('edit');
$('tPages').onclick = () => setMode('pages');
$('ttl').onclick = () => { if (!S.pages.length) return; const n = prompt('ファイルの名前', S.name); if (n && n.trim()) { S.name = n.trim(); $('ttl').textContent = S.name; changed(); } };
$('sbDel').onclick = deleteSel; $('sbDup').onclick = dupSel; $('sbEdit').onclick = editSelText;
$('sbColor').hidden = true;
$('bMenu').onclick = () => sheet('メニュー', (pan, close) => {
  const has = S.pages.length > 0;
  const pen = h('input', { type: 'checkbox' }); pen.checked = prefs.penOnly;
  pen.onchange = () => { prefs.penOnly = pen.checked; savePrefs(); viewClass(); renderProps(); };
  pan.classList.add('menu');
  pan.append(
    h('button', { class: 'btn', onclick: () => { close(); openFiles(false); } }, has ? '別のPDFを開く（今のは閉じる）' : 'PDFを開く'),
    h('button', { class: 'btn', onclick: () => { close(); openDriveBrowser('open'); } }, has ? 'Googleドライブから開く（今のは閉じる）' : 'Googleドライブから開く'),
    has ? h('button', { class: 'btn', onclick: () => { close(); openDriveBrowser('add'); } }, 'Googleドライブから後ろに足す') : null,
    G.token() ? h('button', { class: 'btn', onclick: () => { close(); G.logout(); toast('Googleドライブからログアウトしました'); } }, `Googleドライブからログアウト（${G.email() || 'ログイン中'}）`) : null,
    has ? h('button', { class: 'btn', onclick: () => { close(); openFiles(true); } }, 'PDF・画像を後ろに足す（結合）') : null,
    has ? h('button', { class: 'btn', onclick: () => { close(); openSave(); } }, '保存する') : null,
    has ? h('button', { class: 'btn', onclick: () => { close(); printPages(S.pages); } }, '印刷する') : null,
    has ? h('button', { class: 'btn', onclick: () => { close(); if (confirm('今のPDFを閉じますか？（保存していない書き込みは消えます）')) closeDoc(); } }, '閉じる') : null,
    h('label', { class: 'tg' }, pen, 'Apple Pencil・ペンだけで書く（指では画面を動かす）'),
    h('p', { class: 'hint' }, 'ファイルはこの端末の中だけで処理します（Googleドライブを使う時は、ご自分のドライブとだけやり取りします）。書きかけの内容はこのブラウザに一時保存され、次に開いた時「前回の続き」から戻れます。'),
    h('p', { class: 'hint' }, '使っている部品：PDF.js、pdf-lib、M PLUS 1p（フォント）、SortableJS、JSZip'),
  );
});
document.addEventListener('keydown', e => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName);
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !typing) { e.preventDefault(); e.shiftKey ? redo() : undo(); }
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y' && !typing) { e.preventDefault(); redo(); }
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && S.pages.length) { e.preventDefault(); openSave(); }
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'p' && S.pages.length) { e.preventDefault(); printPages(S.pages); }
  else if ((e.key === 'Delete' || e.key === 'Backspace') && !typing && S.sel) { e.preventDefault(); deleteSel(); }
  else if (e.key === 'Escape' && !typing) deselect();
});
// パソコン：ファイルを引っぱってきて開く
let dragN = 0;
window.addEventListener('dragenter', e => { if (e.dataTransfer?.types?.includes('Files')) { dragN++; $('app').classList.add('drop'); e.preventDefault(); } });
window.addEventListener('dragleave', () => { if (--dragN <= 0) { dragN = 0; $('app').classList.remove('drop'); } });
window.addEventListener('dragover', e => { if (e.dataTransfer?.types?.includes('Files')) e.preventDefault(); });
window.addEventListener('drop', e => { e.preventDefault(); dragN = 0; $('app').classList.remove('drop'); if (e.dataTransfer.files.length) importFiles(e.dataTransfer.files, S.pages.length > 0); });
let lastW = 0;
window.addEventListener('resize', () => { clearTimeout(window._rz); window._rz = setTimeout(() => { if (Math.abs(view.clientWidth - lastW) > 30 && S.mode === 'edit' && S.pages.length) { lastW = view.clientWidth; layoutView(); } }, 250); });
window.addEventListener('pagehide', () => { if (S.pages.length) persist(); });
document.addEventListener('visibilitychange', () => { if (document.hidden && S.pages.length) persist(); });

// ───────── はじめ ─────────
renderTools(); renderProps(); viewClass(); showDocUI();
G.init();
(async () => {
  try {
    const st = await DB.get('state', 'cur');
    if (st && st.pages?.length) { $('sResume').hidden = false; $('sResumeInfo').textContent = `${st.name}（${st.pages.length}ページ・${new Date(st.at).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}）`; }
  } catch (e) { /* 使えないブラウザ */ }
})();
// 試験用
window.__pdfapp = { S, R, G, printPages, printAsImages, openDriveBrowser, importFiles, openSave, makeBytes, setTool, setMode, layoutView, undo, redo, U, persist };
