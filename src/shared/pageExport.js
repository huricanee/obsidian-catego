/**
 * Pages of a board as PNG files + a JSON summary — what an AI assistant reads
 * instead of parsing the board file (see CLAUDE.md, "AI access").
 *
 * Runs wherever there is a DOM (the Obsidian plugin calls it; no editor has to
 * be mounted): the page is drawn by the same exporter as "Print", and text
 * blocks are laid out by the browser itself — Markdown and LaTeX exactly as on
 * screen — and embedded as XHTML (`foreignObject`).
 *
 *   <dir>/pages/page-N.png   one per page that has something on it (light
 *                            theme: dark ink on white paper reads best)
 *   <dir>/pages.json         geometry, page count, per-page bbox / times / blocks
 *
 * Only pages whose content changed are re-rendered: every page has a
 * signature, kept in pages.json.
 */
import { docLayout, sliceRect, boxOfStroke, pageOfY, contentBounds } from './pages.js';
import { buildExportSvg, svgToCanvas } from './exportSvg.js';
import { renderRichToHtml } from './richtext.js';

// Bump when the picture of an unchanged page would come out different.
const RENDER_VERSION = 1;
export const PAGES_FILE = 'pages.json';

/* The look of a text block — the same rules as `.wb-node .node-text-rendered`
   in canvas.css, restated so the picture does not depend on the host's CSS. */
const BLOCK_CSS = `
.cx-wrap{box-sizing:border-box;margin:0;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;font-style:normal;font-weight:400;letter-spacing:normal;text-indent:0;text-transform:none;white-space:normal}
.cx-wrap.cx-node{display:flex;align-items:center}
.cx-block{box-sizing:border-box;width:100%;margin:0;line-height:1.5;word-break:break-word;overflow-wrap:anywhere}
.cx-block>:first-child{margin-top:0}.cx-block>:last-child{margin-bottom:0}
.cx-block p{margin:0 0 .35em}
.cx-block h1,.cx-block h2,.cx-block h3,.cx-block h4{margin:.2em 0 .3em;line-height:1.2;font-weight:700}
.cx-block h1{font-size:1.5em}.cx-block h2{font-size:1.3em}.cx-block h3{font-size:1.15em}.cx-block h4{font-size:1em}
.cx-block ul,.cx-block ol{margin:.2em 0;padding-left:1.4em;text-align:left}
.cx-block ul{list-style:disc outside}.cx-block ol{list-style:decimal outside}
.cx-block li{margin:.1em 0;display:list-item}
.cx-block code{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:.9em}
.cx-block pre{margin:.3em 0;white-space:pre-wrap}
.cx-block blockquote{margin:.3em 0;padding-left:.8em;border-left:3px solid currentColor}
.cx-block table{border-collapse:collapse}.cx-block td,.cx-block th{border:1px solid currentColor;padding:2px 6px}
.cx-block a{color:inherit;text-decoration:underline}
.cx-block strong,.cx-block b{font-weight:700}.cx-block em,.cx-block i{font-style:italic}
`;

/* ---- KaTeX's stylesheet (fonts included), lifted from the page ---------- */
let katexCss = null;
/** A host that has the stylesheet as text can hand it over instead. */
export function setKatexCss(css) { katexCss = css == null ? null : String(css); }
export function collectKatexCss() {
  if (katexCss !== null) return katexCss;
  const out = [];
  try {
    for (const sheet of Array.from(document.styleSheets)) {
      let rules;
      try { rules = sheet.cssRules; } catch { continue; } // a foreign-origin sheet
      for (const rule of Array.from(rules || [])) {
        const text = rule.cssText || '';
        if (rule.selectorText ? rule.selectorText.includes('katex') : (text.startsWith('@font-face') && text.includes('KaTeX'))) out.push(text);
      }
    }
  } catch { /* no stylesheets to read */ }
  katexCss = out.join('\n');
  return katexCss;
}

/* ---- text blocks: laid out by the browser, measured, serialised --------- */
const blockCache = new Map(); // layout key → { xhtml, h }
const blockKey = (n) => [n.text, n.width || 220, n.fontSize || 14, n.align || 'left', n.style === 'text' ? 't' : 'n'].join('\u0000');

// The measuring host: off screen, cut off from the page's own styles.
const HOST_CSS = ':host{all:initial;position:absolute;left:-100000px;top:0;visibility:hidden;pointer-events:none}';
let measureSheet = null;

/** { nodeId: { xhtml, h } } for every node of `nodes` that has text. */
export function layoutBlocks(nodes) {
  const out = {};
  const todo = [];
  for (const n of nodes) {
    if (!n || n.shape === 'image' || !String(n.text || '').trim()) continue;
    const hit = blockCache.get(blockKey(n));
    if (hit) out[n.id] = hit; else todo.push(n);
  }
  if (!todo.length || typeof document === 'undefined') return out;
  // A shadow root: the host page's own CSS (an Obsidian theme, say) must not
  // leak into the measurement — the picture is drawn with these rules only.
  const host = document.createElement('div');
  if (!host.attachShadow || typeof CSSStyleSheet === 'undefined') return out; // plain text instead
  const root = host.attachShadow({ mode: 'open' });
  try {
    if (!measureSheet) {
      measureSheet = new CSSStyleSheet();
      measureSheet.replaceSync(`${HOST_CSS}\n${collectKatexCss()}\n${BLOCK_CSS}`);
    }
    root.adoptedStyleSheets = [measureSheet];
  } catch { measureSheet = null; return out; }
  document.body.appendChild(host);
  try {
    const ser = new XMLSerializer();
    for (const n of todo) {
      const isText = n.style === 'text';
      const wrap = document.createElement('div');
      wrap.className = 'cx-wrap';
      wrap.style.width = `${n.width || 220}px`;
      const el = document.createElement('div');
      el.className = 'cx-block';
      el.style.cssText = `padding:${isText ? '4px 8px' : '8px 14px'};font-size:${n.fontSize || 14}px;text-align:${n.align || 'left'};`;
      // Parsed in an inert document (nothing runs or loads), then moved over.
      const parsed = new DOMParser().parseFromString(renderRichToHtml(String(n.text)), 'text/html');
      for (const child of Array.from(parsed.body.childNodes)) el.appendChild(document.importNode(child, true));
      // Not drawn anyway, and they would bloat every picture / break offline:
      el.querySelectorAll('.katex-mathml, img, script, style, link').forEach((x) => x.remove());
      wrap.appendChild(el);
      root.appendChild(wrap);
      const res = { xhtml: ser.serializeToString(el), h: Math.ceil(el.getBoundingClientRect().height) };
      root.removeChild(wrap);
      if (blockCache.size > 2000) blockCache.clear();
      blockCache.set(blockKey(n), res);
      out[n.id] = res;
    }
  } finally { host.remove(); }
  return out;
}

/* ---- signatures ---------------------------------------------------------- */
const mixNum = (h, v) => Math.imul(h ^ (v | 0), 16777619) >>> 0;
const mixStr = (h, s) => { for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0; return h; };

/** A board without sheets is one "page": the box around its content. */
function layoutOf(state) {
  if (state.doc) return { layout: docLayout(state.doc, state), infinite: false };
  const cb = contentBounds(state) || { x0: 0, y0: 0, x1: 820, y1: 600 };
  const pg = { x: Math.floor(cb.x0 - 40), y: Math.floor(cb.y0 - 40), w: Math.ceil(cb.x1 - cb.x0 + 80), h: Math.ceil(cb.y1 - cb.y0 + 80) };
  return { layout: { ...pg, gap: 0, count: 2, pages: [pg, pg], bg: 'blank' }, infinite: true };
}

/** What is on each page: counts, blocks, bounding box, signature. */
function describePages(state, layout, infinite, heights) {
  const used = Math.max(1, layout.count - 1);
  const info = [];
  for (let i = 0; i < used; i++) {
    const pg = layout.pages[i];
    info.push({ pg, strokes: 0, highlights: 0, blocks: [], box: null, sig: mixStr(2166136261, pg.bg ? `${pg.bg.src}#${pg.bg.page}` : '-') });
  }
  const pageRange = (y0, y1) => (infinite ? [0, 0] : [Math.max(0, Math.min(used - 1, pageOfY(layout, y0))), Math.max(0, Math.min(used - 1, pageOfY(layout, y1)))]);
  const grow = (e, x0, y0, x1, y1) => {
    const p = e.pg;
    const ax = Math.max(p.x, x0), ay = Math.max(p.y, y0), bx = Math.min(p.x + p.w, x1), by = Math.min(p.y + p.h, y1);
    if (bx < ax || by < ay) return;
    if (!e.box) e.box = { x0: ax, y0: ay, x1: bx, y1: by };
    else { e.box.x0 = Math.min(e.box.x0, ax); e.box.y0 = Math.min(e.box.y0, ay); e.box.x1 = Math.max(e.box.x1, bx); e.box.y1 = Math.max(e.box.y1, by); }
  };
  for (const s of state.strokes || []) {
    const b = boxOfStroke(s);
    if (b.y0 === Infinity) continue;
    const m = (s.width || 2) / 2;
    const [i0, i1] = pageRange(b.y0, b.y1);
    for (let i = i0; i <= i1; i++) {
      const e = info[i];
      if (s.hl) e.highlights += 1; else e.strokes += 1;
      grow(e, b.x0 - m, b.y0 - m, b.x1 + m, b.y1 + m);
      let h = mixStr(e.sig, String(s.id));
      h = mixNum(h, (s.points || []).length); h = mixNum(h, b.x0 * 8); h = mixNum(h, b.y0 * 8); h = mixNum(h, b.x1 * 8); h = mixNum(h, b.y1 * 8);
      h = mixNum(h, (s.width || 0) * 16); h = mixNum(h, s.opacity == null ? 100 : s.opacity);
      e.sig = mixStr(h, `${s.color || ''}${s.hl ? 'h' : ''}${s.shape || ''}`);
    }
  }
  for (const n of Object.values(state.nodes || {})) {
    const w = n.width || 220;
    const h = Math.max(n.height || 0, (heights[n.id] && heights[n.id].h) || 0) || 60;
    const [i0, i1] = pageRange(n.y, n.y + h);
    for (let i = i0; i <= i1; i++) {
      const e = info[i];
      grow(e, n.x, n.y, n.x + w, n.y + h);
      e.sig = mixStr(e.sig, JSON.stringify(n));
      if (i === i0) {
        e.blocks.push({
          id: n.id, type: n.shape === 'image' ? 'image' : n.shape ? 'figure' : n.style === 'text' ? 'text' : 'node',
          x: Math.round(n.x - e.pg.x), y: Math.round(n.y - e.pg.y), w: Math.round(w), h: Math.round(h),
          ...(n.agent ? { by: 'assistant' } : {}), ...(n.text ? { text: n.text } : {}), ...(n.image ? { src: n.image } : {}),
        });
      }
    }
  }
  for (const r of Object.values(state.regions || {})) {
    const [i0, i1] = pageRange(r.y, r.y + r.h);
    for (let i = i0; i <= i1; i++) { grow(info[i], r.x, r.y, r.x + r.w, r.y + r.h); info[i].sig = mixStr(info[i].sig, JSON.stringify(r)); }
  }
  // Arrows are rare on a notebook page; any change re-renders every page.
  const arrows = Object.values(state.arrows || {});
  if (arrows.length) { const a = mixStr(0, JSON.stringify(arrows)); for (const e of info) e.sig = mixNum(e.sig, a); }
  return info;
}

/* ---- one page → canvas --------------------------------------------------- */
async function dataUrl(buf, src) {
  const ext = (String(src).split('.').pop() || '').toLowerCase();
  const mime = ext === 'png' ? 'image/png' : ext === 'gif' ? 'image/gif' : ext === 'webp' ? 'image/webp' : ext === 'svg' ? 'image/svg+xml' : 'image/jpeg';
  return new Promise((resolve, reject) => { const fr = new FileReader(); fr.onload = () => resolve(fr.result); fr.onerror = reject; fr.readAsDataURL(new Blob([buf], { type: mime })); });
}

async function drawPage(state, pg, { paper, pdf, images, rich, scale }) {
  const part = sliceRect(state, pg);
  const here = {};
  for (const n of Object.values(state.nodes || {})) {
    if (rich && rich[n.id] && n.y < pg.y + pg.h && n.y + Math.max(n.height || 0, rich[n.id].h) > pg.y) here[n.id] = rich[n.id];
  }
  const hasRich = Object.keys(here).length > 0;
  const opts = { rect: pg, light: true, images, ...(hasRich ? { rich: here, css: `${collectKatexCss()}\n${BLOCK_CSS}` } : {}) };
  if (pg.bg && pdf) {
    const base = await pdf.renderPage(pg.bg.src, pg.bg.page, Math.round(pg.w * scale)).catch(() => null);
    const ink = await svgToCanvas(buildExportSvg(part, { ...opts, transparent: true }), scale);
    const canvas = document.createElement('canvas');
    canvas.width = ink.width; canvas.height = ink.height;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (base) {
      const k = Math.min(canvas.width / base.width, canvas.height / base.height);
      ctx.drawImage(base, (canvas.width - base.width * k) / 2, (canvas.height - base.height * k) / 2, base.width * k, base.height * k);
    }
    ctx.drawImage(ink, 0, 0);
    return canvas;
  }
  return svgToCanvas(buildExportSvg(part, { ...opts, paper }), scale);
}

const toPng = (canvas) => new Promise((resolve, reject) => {
  try { canvas.toBlob((b) => (b ? b.arrayBuffer().then(resolve, reject) : reject(new Error('empty picture'))), 'image/png'); }
  catch (e) { reject(e); } // a tainted canvas (an engine that distrusts foreignObject)
});

/**
 * Export the pages of `state` that changed since `prev` (the previous
 * pages.json, parsed — or null).
 *
 *   io: { writeBinary(rel, ArrayBuffer), writeText(rel, string), exists(rel) → bool, remove(rel) }
 *       — paths are relative to the notebook's export folder.
 *   pdf / assets: the host's PDF service and asset store (may be null).
 *
 * → { summary, written, removed, changed }
 */
export async function exportPages({ state, name, prev = null, io, pdf = null, assets = null, scale = 2, force = false, boardMtime = null }) {
  const { layout, infinite } = layoutOf(state);
  const nodes = Object.values(state.nodes || {});
  let rich = layoutBlocks(nodes);
  const info = describePages(state, layout, infinite, rich);
  const now = new Date().toISOString();
  const prevPages = new Map(((prev && prev.perPage) || []).map((p) => [p.page, p]));
  let textRender = Object.keys(rich).length ? 'rich' : 'none';
  if (prev && prev.textRender === 'plain') { rich = null; textRender = 'plain'; } // this engine can't; don't retry every time
  const images = {};
  let written = 0, removed = 0;
  const perPage = [];

  for (let i = 0; i < info.length; i++) {
    const e = info[i];
    const pageNo = i + 1;
    const sig = `${RENDER_VERSION}.${scale}.${textRender}.${e.sig.toString(36)}`;
    const old = prevPages.get(pageNo);
    const empty = !e.strokes && !e.highlights && !e.blocks.length;
    const file = empty ? null : `pages/page-${pageNo}.png`;
    let exportedAt = old && old.exportedAt ? old.exportedAt : null;
    const same = !force && old && old.sig === sig && old.file === file;
    if (file && !(same && (await io.exists(file)))) {
      // Pictures on this page, resolved once.
      for (const b of e.blocks) {
        if (b.type !== 'image' || images[b.src] || !assets || !assets.data || /^(data:|blob:|https?:)/.test(b.src)) continue;
        try { const buf = await assets.data(b.src); if (buf) images[b.src] = await dataUrl(buf, b.src); } catch { /* drawn as a frame */ }
      }
      const paper = infinite ? null : layout.bg;
      let png;
      try {
        png = await toPng(await drawPage(state, e.pg, { paper, pdf, images, rich, scale }));
      } catch (err) {
        if (!rich) throw err;
        // Rich text could not be rasterised here: fall back to plain text for
        // the whole notebook and say so in the summary.
        rich = null; textRender = 'plain';
        return exportPages({ state, name, prev: { ...(prev || {}), textRender: 'plain', perPage: [] }, io, pdf, assets, scale, force: true, boardMtime });
      }
      await io.writeBinary(file, png);
      written += 1;
      exportedAt = now;
    }
    if (!file && old && old.file) { await io.remove(old.file); removed += 1; }
    const pg = e.pg;
    const box = e.box ? { x: Math.round(e.box.x0 - pg.x), y: Math.round(e.box.y0 - pg.y), w: Math.round(e.box.x1 - e.box.x0), h: Math.round(e.box.y1 - e.box.y0) } : null;
    const bottom = box ? box.y + box.h : 0;
    perPage.push({
      page: pageNo,
      file,
      ...(file ? { exportedAt } : { empty: true }),
      modifiedAt: old && old.sig === sig && old.modifiedAt ? old.modifiedAt : now,
      sig,
      handwritingStrokes: e.strokes,
      highlights: e.highlights,
      ...(pg.bg ? { pdf: { src: pg.bg.src, page: pg.bg.page } } : {}),
      // Everything on the page lies inside `content`; below `freeFromY` the page is empty.
      content: box,
      freeFromY: box ? (bottom + 40 <= pg.h - 60 ? bottom + 40 : null) : 60,
      blocks: e.blocks,
    });
  }
  // Pages that no longer exist.
  for (const [no, old] of prevPages) {
    if (no > info.length && old.file) { await io.remove(old.file); removed += 1; }
  }

  const first = layout.pages[0];
  const summary = {
    'catego-pages': 1,
    board: name,
    exportedAt: now,
    boardMtime,
    layout: infinite
      ? { kind: 'infinite', note: 'no sheets: one picture of the box around all content', x: first.x, y: first.y, w: first.w, h: first.h }
      : { kind: 'sheets', sheetW: layout.w, sheetH: layout.h, gap: layout.gap, pitch: layout.h + layout.gap, ruling: layout.bg, originX: layout.x, originY: layout.y },
    // Pages with content (or a PDF page behind them). The editor always shows
    // one more, empty sheet after the last — it is NOT counted here.
    pages: info.length,
    autoBlankPage: infinite ? null : info.length + 1,
    picture: { scale, width: Math.round(first.w * scale), height: Math.round(first.h * scale), theme: 'light', note: 'board units = picture pixels / scale; x, y are measured from the sheet\'s top-left corner' },
    // 'rich' = Markdown and LaTeX drawn as on screen; 'plain' = this device could only draw the source text.
    textRender,
    perPage,
  };
  const before = prev ? JSON.stringify({ ...prev, exportedAt: 0 }) : '';
  const changed = written > 0 || removed > 0 || before !== JSON.stringify({ ...summary, exportedAt: 0 });
  if (changed) await io.writeText(PAGES_FILE, `${JSON.stringify(summary, null, 1)}\n`);
  return { summary, written, removed, changed };
}
