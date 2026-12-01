/**
 * What the plugin leaves next to a notebook for an AI assistant
 * (`Name.agent/`): pictures of the pages, `pages.json`, and receipts for the
 * operations the assistant queued. The assistant only ever READS these.
 */
import { App, TFile, TFolder, normalizePath, loadPdfJs } from 'obsidian';
// @ts-ignore — shared ESM (DOM only, no network)
import { exportPages, PAGES_FILE } from './shared/pageExport.js';
// @ts-ignore
import { makePdfService } from './shared/pdf.js';
// @ts-ignore
import { normalizeDoc } from './shared/pages.js';
// @ts-ignore
import { AGENT_FILE_SUFFIX, AGENT_MD_SUFFIX } from './shared/agentOps.js';
import { CategoBoard } from './format';

export const AGENT_DIR_SUFFIX = '.agent';
export const RECEIPTS_FILE = 'applied.json';
const stem = (path: string) => path.replace(/\.catego$/i, '');
export const agentDir = (file: TFile) => stem(file.path) + AGENT_DIR_SUFFIX;

/** Pages are exported only for notebooks an assistant works with. */
export async function agentEnabled(app: App, file: TFile): Promise<boolean> {
  const ad = app.vault.adapter;
  const base = stem(file.path);
  return (await ad.exists(base + AGENT_MD_SUFFIX)) || (await ad.exists(base + AGENT_FILE_SUFFIX)) || (await ad.exists(base + AGENT_DIR_SUFFIX));
}

async function ensureFolder(app: App, path: string) {
  if (!(app.vault.getAbstractFileByPath(path) instanceof TFolder) && !(await app.vault.adapter.exists(path))) {
    await app.vault.createFolder(path).catch(() => {});
  }
}
// Through the Vault API (not the raw adapter), so the files are indexed and synced.
async function writeFile(app: App, path: string, data: string | ArrayBuffer) {
  const f = app.vault.getAbstractFileByPath(path);
  if (f instanceof TFile) {
    if (typeof data === 'string') await app.vault.modify(f, data); else await app.vault.modifyBinary(f, data);
  } else if (typeof data === 'string') await app.vault.create(path, data);
  else await app.vault.createBinary(path, data);
}

const pdfServices = new Map<string, any>(); // board path → PDF service (keeps documents open)

export async function exportBoardPages(app: App, file: TFile, board: CategoBoard, opts: { force?: boolean } = {}) {
  const dir = normalizePath(agentDir(file));
  await ensureFolder(app, dir);
  await ensureFolder(app, `${dir}/pages`);
  let prev: any = null;
  try { prev = JSON.parse(await app.vault.adapter.read(`${dir}/${PAGES_FILE}`)); } catch { /* first export */ }
  const assets = {
    data: async (src: string): Promise<ArrayBuffer | null> => {
      const direct = app.vault.getAbstractFileByPath(normalizePath(src));
      const f = direct instanceof TFile ? direct : app.metadataCache.getFirstLinkpathDest(src, file.path);
      return f instanceof TFile ? app.vault.readBinary(f) : null;
    },
  };
  let pdf = pdfServices.get(file.path);
  if (!pdf) { pdf = makePdfService(() => loadPdfJs(), assets); pdfServices.set(file.path, pdf); }
  const io = {
    writeBinary: (rel: string, buf: ArrayBuffer) => writeFile(app, `${dir}/${rel}`, buf),
    writeText: (rel: string, text: string) => writeFile(app, `${dir}/${rel}`, text),
    exists: (rel: string) => app.vault.adapter.exists(`${dir}/${rel}`),
    remove: async (rel: string) => {
      const f = app.vault.getAbstractFileByPath(`${dir}/${rel}`);
      if (f instanceof TFile) await app.vault.delete(f).catch(() => {});
    },
  };
  const state = { nodes: board.nodes || {}, arrows: board.arrows || {}, regions: board.regions || {}, strokes: board.strokes || [], doc: normalizeDoc(board.doc) };
  return exportPages({ state, name: file.name, prev, io, pdf, assets, force: !!opts.force, boardMtime: file.stat.mtime });
}

/** Is the export older than the board file? (cheap: no parsing) */
export async function exportIsStale(app: App, file: TFile): Promise<boolean> {
  try {
    const prev = JSON.parse(await app.vault.adapter.read(`${normalizePath(agentDir(file))}/${PAGES_FILE}`));
    return prev.boardMtime !== file.stat.mtime;
  } catch { return true; }
}

/** Append receipts for applied inbox operations (the newest 300 are kept). */
export async function writeReceipts(app: App, file: TFile, receipts: any[]) {
  if (!receipts || !receipts.length) return;
  const dir = normalizePath(agentDir(file));
  await ensureFolder(app, dir);
  const path = `${dir}/${RECEIPTS_FILE}`;
  let old: any[] = [];
  try { old = JSON.parse(await app.vault.adapter.read(path)).receipts || []; } catch { /* none yet */ }
  const at = new Date().toISOString();
  const fresh = receipts.map((r) => ({ ...r, at }));
  const ids = new Set(fresh.map((r) => r.id));
  const all = [...old.filter((r) => !ids.has(r.id)), ...fresh].slice(-300);
  await writeFile(app, path, `${JSON.stringify({ 'catego-applied': 1, updatedAt: at, receipts: all }, null, 1)}\n`);
}

/** The board was renamed / moved: its export folder goes with it. */
export async function moveAgentDir(app: App, oldPath: string, file: TFile) {
  const from = app.vault.getAbstractFileByPath(normalizePath(stem(oldPath) + AGENT_DIR_SUFFIX));
  if (from instanceof TFolder) await app.fileManager.renameFile(from, normalizePath(agentDir(file))).catch(() => {});
  pdfServices.delete(oldPath);
}
