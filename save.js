// PDFを作り直して保存する部分（画面とは別。pdf-lib を使う）
// 座標はすべてPDFの座標（左下が原点、単位はポイント）で持っている。

export function hexToRgb(PDFLib, hex) {
  const h = (hex || '#000000').replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map(c => c + c).join('') : h, 16);
  return PDFLib.rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

function dataUrlBytes(url) {
  const b64 = url.slice(url.indexOf(',') + 1);
  if (typeof atob === 'function') {
    const s = atob(b64); const u = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
    return u;
  }
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

// 矢印の先の三角
export function arrowHead(x1, y1, x2, y2, w) {
  const L = Math.max(8, w * 4.5), ang = Math.atan2(y2 - y1, x2 - x1), a = Math.PI / 7;
  return [
    [x2, y2],
    [x2 - L * Math.cos(ang - a), y2 - L * Math.sin(ang - a)],
    [x2 - L * Math.cos(ang + a), y2 - L * Math.sin(ang + a)],
  ];
}

const needsJp = s => /[^\x20-\x7e\n\r\t]/.test(s || '');

async function drawObjs(PDFLib, doc, page, objs, ctx) {
  const { degrees, LineCapStyle, pushOperators, pushGraphicsState, popGraphicsState, setLineJoin, LineJoinStyle } = PDFLib;
  for (const o of objs) {
    const col = hexToRgb(PDFLib, o.c);
    const op = o.op ?? 1;
    if (o.t === 'pen') {
      const p = o.pts; if (p.length < 2) continue;
      let d = `M ${p[0]} ${-p[1]}`;
      if (p.length === 2) d += ` L ${p[0] + 0.01} ${-p[1]}`;
      for (let i = 2; i < p.length; i += 2) d += ` L ${p[i]} ${-p[i + 1]}`;
      page.pushOperators(pushGraphicsState(), setLineJoin(LineJoinStyle.Round));
      page.drawSvgPath(d, { x: 0, y: 0, borderColor: col, borderWidth: o.w, borderOpacity: op, borderLineCap: LineCapStyle.Round });
      page.pushOperators(popGraphicsState());
    } else if (o.t === 'line' || o.t === 'arrow') {
      page.drawLine({ start: { x: o.x1, y: o.y1 }, end: { x: o.x2, y: o.y2 }, thickness: o.w, color: col, opacity: op, lineCap: LineCapStyle.Round });
      if (o.t === 'arrow') {
        const h = arrowHead(o.x1, o.y1, o.x2, o.y2, o.w);
        page.drawSvgPath(`M ${h[0][0]} ${-h[0][1]} L ${h[1][0]} ${-h[1][1]} L ${h[2][0]} ${-h[2][1]} Z`, { x: 0, y: 0, color: col, opacity: op });
      }
    } else if (o.t === 'rect' || o.t === 'ellipse') {
      const x = Math.min(o.x1, o.x2), y = Math.min(o.y1, o.y2), w = Math.abs(o.x2 - o.x1), h = Math.abs(o.y2 - o.y1);
      const fill = o.fill ? hexToRgb(PDFLib, o.fill) : undefined;
      const stroke = o.w > 0 ? col : undefined;
      if (o.t === 'rect') page.drawRectangle({ x, y, width: w, height: h, borderColor: stroke, borderWidth: o.w > 0 ? o.w : undefined, color: fill, opacity: fill ? op : undefined, borderOpacity: op });
      else page.drawEllipse({ x: x + w / 2, y: y + h / 2, xScale: w / 2, yScale: h / 2, borderColor: stroke, borderWidth: o.w > 0 ? o.w : undefined, color: fill, opacity: fill ? op : undefined, borderOpacity: op });
    } else if (o.t === 'text') {
      if (!o.txt) continue;
      const font = needsJp(o.txt) ? await ctx.jpFont(doc) : await ctx.stdFont(doc);
      page.drawText(o.txt, { x: o.x, y: o.y, size: o.s, font, color: col, opacity: op, rotate: degrees(o.r || 0), lineHeight: o.s * 1.25 });
    } else if (o.t === 'img') {
      const bytes = dataUrlBytes(o.src);
      const img = o.src.startsWith('data:image/png') ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
      const th = (o.r || 0) * Math.PI / 180, c = Math.cos(th), s = Math.sin(th);
      // 中心から左下の角へ（回した分も考える）
      const x = o.cx - (c * o.w / 2 - s * o.h / 2), y = o.cy - (s * o.w / 2 + c * o.h / 2);
      page.drawImage(img, { x, y, width: o.w, height: o.h, rotate: degrees(o.r || 0), opacity: op });
    }
  }
}

function fillForm(PDFLib, doc, vals, report) {
  if (!vals || !Object.keys(vals).length) return false;
  const form = doc.getForm();
  let any = false;
  for (const [name, v] of Object.entries(vals)) {
    try {
      const f = form.getField(name);
      if (f instanceof PDFLib.PDFTextField) { f.setText(v == null ? '' : String(v)); any = true; }
      else if (f instanceof PDFLib.PDFCheckBox) { v && v !== 'Off' ? f.check() : f.uncheck(); any = true; }
      else if (f instanceof PDFLib.PDFRadioGroup) { if (v && v !== 'Off') f.select(String(v)); else f.clear(); any = true; }
      else if (f instanceof PDFLib.PDFDropdown) { if (v) f.select(String(v)); else f.clear(); any = true; }
      else if (f instanceof PDFLib.PDFOptionList) { if (v) f.select(String(v)); else f.clear(); any = true; }
    } catch (e) { report.push(`入力欄「${name}」: ${e.message}`); }
  }
  return any;
}

/**
 * docs: { [docId]: { bytes: Uint8Array, name } }
 * pages: [{ doc, idx, rot, objs }]  … この順番でPDFを作る
 * formVals: { [docId]: { 欄の名前: 値 } }（変えた欄だけ）
 * opts: { flatten: 入力欄を固定するか, fontBytes: () => Promise<Uint8Array>, fontkit }
 * 戻り値: { bytes, notes: [...], mode }
 */
export async function buildPdf(PDFLib, docs, pages, formVals, opts = {}) {
  const { PDFDocument, StandardFonts, degrees } = PDFLib;
  const notes = [];
  let fontBytesP = null;
  const fontCache = new Map(), stdCache = new Map();
  const ctx = {
    async jpFont(doc) {
      if (fontCache.has(doc)) return fontCache.get(doc);
      if (!opts.fontkit || !opts.fontBytes) throw new Error('日本語の文字の部品が読み込めません');
      doc.registerFontkit(opts.fontkit);
      fontBytesP = fontBytesP || opts.fontBytes();
      const f = doc.embedFont(await fontBytesP, { subset: true });
      fontCache.set(doc, f); return f;
    },
    async stdFont(doc) {
      if (!stdCache.has(doc)) stdCache.set(doc, doc.embedFont(StandardFonts.Helvetica));
      return stdCache.get(doc);
    },
  };
  const loadSrc = async id => {
    const d = docs[id];
    const doc = await PDFDocument.load(d.bytes, { ignoreEncryption: true, updateMetadata: false });
    if (doc.isEncrypted) throw new Error(`「${d.name}」は保護（暗号化）されたPDFなので保存し直せません`);
    return doc;
  };
  const prepForm = async (id, doc, flatten) => {
    const vals = formVals && formVals[id];
    const changed = fillForm(PDFLib, doc, vals, notes);
    let hasFields = false;
    try { hasFields = doc.getForm().getFields().length > 0; } catch (e) { /* 入力欄なし */ }
    if (!hasFields) return;
    const form = doc.getForm();
    if (changed) {
      const anyJp = Object.values(vals).some(v => needsJp(String(v ?? '')));
      try {
        if (anyJp) form.updateFieldAppearances(await ctx.jpFont(doc));
        else form.updateFieldAppearances(await ctx.stdFont(doc));
      } catch (e) { notes.push('入力欄の見た目の更新: ' + e.message); }
    }
    if (flatten) {
      try { form.flatten({ updateFieldAppearances: false }); } catch (e) { notes.push('入力欄の固定: ' + e.message); }
    }
  };

  // 1つのPDFのページを順番どおりに使うだけなら、元のPDFをそのまま直す（入力欄が生きたまま残る）
  const ids = [...new Set(pages.map(p => p.doc))];
  let inOrder = ids.length === 1;
  for (let i = 1; inOrder && i < pages.length; i++) if (pages[i].idx <= pages[i - 1].idx) inOrder = false;

  let out;
  if (inOrder) {
    out = await loadSrc(ids[0]);
    await prepForm(ids[0], out, !!opts.flatten);
    const keep = new Set(pages.map(p => p.idx));
    const all = out.getPages(); // 消す前に取っておく（消した後の一覧は古いままのことがある）
    for (let i = out.getPageCount() - 1; i >= 0; i--) if (!keep.has(i)) out.removePage(i);
    for (let i = 0; i < pages.length; i++) {
      const p = pages[i], pg = all[p.idx];
      pg.setRotation(degrees(((pg.getRotation().angle + (p.rot || 0)) % 360 + 360) % 360));
      await drawObjs(PDFLib, out, pg, p.objs || [], ctx);
    }
  } else {
    out = await PDFDocument.create();
    const srcs = new Map();
    for (const id of ids) {
      const s = await loadSrc(id);
      // 別のPDFと組み合わせる時は、入力欄は記入した内容で固定する
      await prepForm(id, s, true);
      srcs.set(id, s);
    }
    for (const p of pages) {
      const src = srcs.get(p.doc);
      const [pg] = await out.copyPages(src, [p.idx]);
      out.addPage(pg);
      pg.setRotation(degrees(((pg.getRotation().angle + (p.rot || 0)) % 360 + 360) % 360));
      await drawObjs(PDFLib, out, pg, p.objs || [], ctx);
    }
    if (formVals && ids.some(id => formVals[id] && Object.keys(formVals[id]).length) && !opts.flatten) notes.push('ページを並べ替えた・別のPDFとまとめたため、入力欄は記入した内容のまま固定しました');
  }
  const bytes = await out.save({ useObjectStreams: true, updateFieldAppearances: false });
  return { bytes, notes, mode: inOrder ? 'inplace' : 'rebuild' };
}

// 白紙ページや画像からPDFを作る
export async function makePdfFromImage(PDFLib, bytes, isPng) {
  const doc = await PDFLib.PDFDocument.create();
  const img = isPng ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
  // A4に収まる大きさ（縦長・横長を合わせる）
  const land = img.width > img.height;
  const W = land ? 841.89 : 595.28, H = land ? 595.28 : 841.89, m = 0;
  const k = Math.min((W - m * 2) / img.width, (H - m * 2) / img.height);
  const page = doc.addPage([W, H]);
  page.drawImage(img, { x: (W - img.width * k) / 2, y: (H - img.height * k) / 2, width: img.width * k, height: img.height * k });
  return doc.save();
}

export async function makeBlankPdf(PDFLib, w = 595.28, h = 841.89) {
  const doc = await PDFLib.PDFDocument.create();
  doc.addPage([w, h]);
  return doc.save();
}
