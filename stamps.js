// ハンコ・サイン・画像の下ごしらえ（すべて端末の中で絵を作る）
export const MINCHO = '"Hiragino Mincho ProN","Hiragino Mincho Pro","Yu Mincho","YuMincho","Noto Serif JP","Noto Serif CJK JP","MS PMincho","MS Mincho","IPAMincho",serif';
export const GOTHIC = '"MPLUS1p","Hiragino Sans","Yu Gothic","Meiryo","Noto Sans JP","IPAGothic",sans-serif';
export const SHU = '#d2261c';

function cv(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }

// 文字が枠に入る大きさで書く
function fitText(ctx, text, maxW, size, font) {
  let s = size; ctx.font = `${s}px ${font}`;
  while (s > 6 && ctx.measureText(text).width > maxW) { s -= 1; ctx.font = `${s}px ${font}`; }
  return s;
}

// 丸印（認印）：名前を縦に
export function makeRound(name, color = SHU, font = MINCHO) {
  const N = 360, c = cv(N, N), x = c.getContext('2d');
  const chars = [...(name || '印').trim()].slice(0, 4);
  x.strokeStyle = color; x.fillStyle = color; x.lineWidth = N * 0.045;
  x.beginPath(); x.arc(N / 2, N / 2, N / 2 - x.lineWidth, 0, Math.PI * 2); x.stroke();
  x.textAlign = 'center'; x.textBaseline = 'middle';
  const inner = N - x.lineWidth * 4.2;
  if (chars.length === 1) {
    x.font = `${inner * 0.72}px ${font}`; x.fillText(chars[0], N / 2, N / 2 + N * 0.01);
  } else if (chars.length === 4) {
    // 2列：右の列から読む
    const s = inner * 0.42; x.font = `${s}px ${font}`;
    const cx = [N / 2 + s * 0.52, N / 2 - s * 0.52];
    for (let i = 0; i < 4; i++) x.fillText(chars[i], cx[Math.floor(i / 2)], N / 2 + (i % 2 ? s * 0.52 : -s * 0.52));
  } else {
    const n = chars.length, step = inner * (n === 2 ? 0.40 : 0.29), s = step * 1.02;
    x.save(); x.translate(N / 2, N / 2);
    x.scale(n === 3 ? 1.35 : 1.15, 1); // 縦長の字の形
    x.font = `${s}px ${font}`;
    for (let i = 0; i < n; i++) x.fillText(chars[i], 0, (i - (n - 1) / 2) * step + N * 0.005);
    x.restore();
  }
  return c.toDataURL('image/png');
}

// 日付印（データ印）：上に部署・会社、まん中に日付、下に名前
export function makeDate(top, date, name, color = SHU, font = MINCHO) {
  const N = 420, c = cv(N, N), x = c.getContext('2d');
  const lw = N * 0.03, r = N / 2 - lw;
  x.strokeStyle = color; x.fillStyle = color; x.lineWidth = lw;
  x.beginPath(); x.arc(N / 2, N / 2, r, 0, Math.PI * 2); x.stroke();
  const band = N * 0.13;
  const dx = Math.sqrt(r * r - band * band);
  x.lineWidth = lw * 0.8;
  x.beginPath(); x.moveTo(N / 2 - dx, N / 2 - band); x.lineTo(N / 2 + dx, N / 2 - band); x.moveTo(N / 2 - dx, N / 2 + band); x.lineTo(N / 2 + dx, N / 2 + band); x.stroke();
  x.textAlign = 'center'; x.textBaseline = 'middle';
  fitText(x, top || '', dx * 1.55, N * 0.16, font); x.fillText(top || '', N / 2, N / 2 - band - N * 0.13);
  fitText(x, date || '', dx * 1.85, N * 0.15, '"Times New Roman",' + font); x.fillText(date || '', N / 2, N / 2 + N * 0.005);
  fitText(x, name || '', dx * 1.4, N * 0.19, font); x.fillText(name || '', N / 2, N / 2 + band + N * 0.13);
  return c.toDataURL('image/png');
}

// 四角いスタンプ（承認・検図・済 など）。2行目に日付を入れられる
export function makeBox(text, sub, color = SHU, font = GOTHIC, round = false) {
  const t = (text || '確認').trim();
  const H = sub ? 300 : 220;
  const tmp = cv(10, 10).getContext('2d'); tmp.font = `bold 150px ${font}`;
  const w1 = tmp.measureText(t).width; tmp.font = `90px ${font}`;
  const w2 = sub ? tmp.measureText(sub).width : 0;
  const W = Math.max(H * 1.1, Math.max(w1, w2) + 90);
  const c = cv(Math.ceil(W), H), x = c.getContext('2d');
  const lw = 14;
  x.strokeStyle = color; x.fillStyle = color; x.lineWidth = lw;
  const rr = round ? H / 2 - lw : 26;
  x.beginPath(); x.roundRect(lw / 2 + 2, lw / 2 + 2, W - lw - 4, H - lw - 4, rr); x.stroke();
  x.textAlign = 'center'; x.textBaseline = 'middle';
  x.font = `bold 150px ${font}`;
  if (sub) {
    x.fillText(t, W / 2, H * 0.36);
    x.lineWidth = 6; x.beginPath(); x.moveTo(30, H * 0.64); x.lineTo(W - 30, H * 0.64); x.stroke();
    x.font = `90px ${font}`; x.fillText(sub, W / 2, H * 0.81);
  } else x.fillText(t, W / 2, H / 2 + 6);
  return c.toDataURL('image/png');
}

// 透明な余白を切り取る
export function trimCanvas(src, pad = 6) {
  const x = src.getContext('2d');
  const { width: w, height: h } = src;
  const d = x.getImageData(0, 0, w, h).data;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let i = 0; i < w; i++) {
    if (d[(y * w + i) * 4 + 3] > 8) { if (i < x0) x0 = i; if (i > x1) x1 = i; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  if (x1 < 0) return null;
  x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(w - 1, x1 + pad); y1 = Math.min(h - 1, y1 + pad);
  const c = cv(x1 - x0 + 1, y1 - y0 + 1);
  c.getContext('2d').drawImage(src, x0, y0, c.width, c.height, 0, 0, c.width, c.height);
  return c;
}

// 画像を読み込む（向きも直る）
export function loadImage(file) {
  return new Promise((ok, ng) => {
    const url = URL.createObjectURL(file); const im = new Image();
    im.onload = () => { ok(im); setTimeout(() => URL.revokeObjectURL(url), 1000); };
    im.onerror = () => ng(new Error('画像を読み込めませんでした'));
    im.src = url;
  });
}

// ハンコの写真：白い所を透明にして切り抜く
export function imageToStamp(im, removeWhite = true, maxSide = 600) {
  const k = Math.min(1, maxSide / Math.max(im.naturalWidth, im.naturalHeight));
  const c = cv(Math.round(im.naturalWidth * k), Math.round(im.naturalHeight * k));
  const x = c.getContext('2d'); x.drawImage(im, 0, 0, c.width, c.height);
  if (removeWhite) {
    const id = x.getImageData(0, 0, c.width, c.height), d = id.data;
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i], g = d[i + 1], b = d[i + 2];
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b), lum = (r * 3 + g * 6 + b) / 10;
      if (lum > 205 && mx - mn < 60) d[i + 3] = 0;
      else if (lum > 170 && mx - mn < 40) d[i + 3] = Math.round(d[i + 3] * (205 - lum) / 35);
    }
    x.putImageData(id, 0, 0);
  }
  const t = trimCanvas(c, 2) || c;
  return t.toDataURL('image/png');
}

// 普通の画像を貼る用（大きすぎる写真は小さく、JPEGに）
export function imageForPdf(im, maxSide = 2000, keepAlpha = false) {
  const k = Math.min(1, maxSide / Math.max(im.naturalWidth, im.naturalHeight));
  const c = cv(Math.round(im.naturalWidth * k), Math.round(im.naturalHeight * k));
  const x = c.getContext('2d');
  if (keepAlpha) { // 透明な所があるPNGはそのまま（ロゴ・ハンコの画像など）
    x.drawImage(im, 0, 0, c.width, c.height);
    const d = x.getImageData(0, 0, c.width, c.height).data;
    for (let i = 3; i < d.length; i += 4) if (d[i] < 250) return { src: c.toDataURL('image/png'), w: c.width, h: c.height };
  }
  x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(im, 0, 0, c.width, c.height);
  return { src: c.toDataURL('image/jpeg', 0.85), w: c.width, h: c.height };
}

export function imgSize(src) {
  return new Promise(ok => { const im = new Image(); im.onload = () => ok({ w: im.naturalWidth, h: im.naturalHeight }); im.onerror = () => ok({ w: 100, h: 100 }); im.src = src; });
}

// サインを書く板
export function signaturePad(canvas, getColor) {
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  const r = canvas.getBoundingClientRect();
  canvas.width = Math.round(r.width * dpr); canvas.height = Math.round(r.height * dpr);
  const x = canvas.getContext('2d'); x.scale(dpr, dpr);
  x.lineCap = 'round'; x.lineJoin = 'round';
  let last = null, drawn = false, lastW = 3;
  const pos = e => { const b = canvas.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top, t: e.timeStamp, p: e.pressure }; };
  canvas.onpointerdown = e => { canvas.setPointerCapture(e.pointerId); last = pos(e); lastW = 3; x.fillStyle = getColor(); x.beginPath(); x.arc(last.x, last.y, 1.4, 0, 7); x.fill(); drawn = true; };
  canvas.onpointermove = e => {
    if (!last) return;
    const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
    for (const ev of evs) {
      const p = pos(ev);
      const dist = Math.hypot(p.x - last.x, p.y - last.y);
      if (dist < 0.8) continue;
      // 速く書くと細く、ペンの筆圧があれば使う
      let w = ev.pointerType === 'pen' && ev.pressure > 0 ? 1.2 + ev.pressure * 4 : Math.max(1.6, Math.min(4, 4.2 - dist * 0.12));
      w = lastW * 0.6 + w * 0.4; lastW = w;
      x.strokeStyle = getColor(); x.lineWidth = w;
      x.beginPath(); x.moveTo(last.x, last.y); x.lineTo(p.x, p.y); x.stroke();
      last = p;
    }
  };
  canvas.onpointerup = canvas.onpointercancel = () => { last = null; };
  return {
    clear() { x.clearRect(0, 0, canvas.width, canvas.height); drawn = false; },
    get empty() { return !drawn; },
    toDataURL() { const t = trimCanvas(canvas, 8); return t ? t.toDataURL('image/png') : null; },
  };
}

// 保存しておくハンコ・サイン（この端末のブラウザの中）
export const store = {
  get(key) { try { return JSON.parse(localStorage.getItem('pdfhen.' + key) || '[]'); } catch (e) { return []; } },
  set(key, v) { try { localStorage.setItem('pdfhen.' + key, JSON.stringify(v)); return true; } catch (e) { return false; } },
};
