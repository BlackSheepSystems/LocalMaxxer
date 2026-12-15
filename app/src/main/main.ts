import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, powerSaveBlocker, protocol, session, shell } from 'electron';
import { readAttachment } from './attach.js';
import { UpdateInfo, checkUpdate, installUpdate } from './update.js';
import * as fsSync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { AgentBrowser, SearchEngine } from './agentBrowser';
import { DocResult, readDoc, writeDoc } from './docs';
import { Downloads, VariantSpec } from './downloads';
import { GgufProbe, headerFile, hubSearch, probeGguf, quantVariants, repoListing } from './hub';
import { EngineProcess } from './engine';
import { Vault, runPendingWipe, scheduleWipe, validPin } from './vault';

runPendingWipe();

const UI_ROOT = path.resolve(__dirname, '..', '..', 'ui');
const ORIGIN = 'lmx://app';
if (process.env.LMX_PROFILE) app.setPath('userData', path.resolve(process.env.LMX_PROFILE));

const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
};

const ALLOWED = new Set(['hello', 'probe', 'bench', 'recommend', 'generate', 'cancel', 'load', 'unload', 'memory', 'config', 'tool_decision', 'tool_answer', 'task_stop', 'task_output', 'prime', 'transcribe']);

protocol.registerSchemesAsPrivileged([
  { scheme: 'lmx', privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true } },
]);

let win: BrowserWindow | null = null;
let engine: EngineProcess | null = null;
let engineStatus: { running: boolean; error: string | null } = { running: false, error: null };

interface Settings {
  modelsDir?: string;
  agentBrowser?: 'hidden' | 'visible';
  agentSearch?: SearchEngine;
  agentWorkspace?: string;
  maxSpeed?: boolean;
}

function settingsFile(): string {
  return path.join(app.getPath('userData'), 'settings.json');
}

function loadSettings(): Settings {
  try {
    return JSON.parse(fsSync.readFileSync(settingsFile(), 'utf8')) as Settings;
  } catch {
    return {};
  }
}

function saveSettings(s: Settings): void {
  try {
    fsSync.mkdirSync(path.dirname(settingsFile()), { recursive: true });
    fsSync.writeFileSync(settingsFile(), JSON.stringify(s, null, 2));
  } catch {
  }
}

function defaultModelsDir(): string {
  if (!app.isPackaged) return path.resolve(__dirname, '..', '..', '..', 'models');
  if (process.platform === 'win32') return path.join(process.env.LOCALAPPDATA ?? app.getPath('userData'), 'LocalMaxxer', 'models');
  if (process.platform === 'darwin') return path.join(app.getPath('home'), 'Library', 'Application Support', 'LocalMaxxer', 'models');
  return path.join(process.env.XDG_DATA_HOME || path.join(app.getPath('home'), '.local', 'share'), 'LocalMaxxer', 'models');
}

let settings: Settings = {};
const modelsDir = (): string => settings.modelsDir ?? defaultModelsDir();
const downloads = new Downloads(modelsDir, () => path.join(app.getPath('userData'), 'catalog.json'));

const MODEL_REPOS: Record<string, { repos?: string[]; query?: string }> = {
  'qwen4-35b-a3b': { repos: ['unsloth/Qwen4-35B-A3B-GGUF', 'ggml-org/Qwen4-35B-A3B-GGUF'] },
  'lfm2.5-8b-a1b': { repos: ['LiquidAI/LFM2.5-8B-A1B-GGUF', 'unsloth/LFM2.5-8B-A1B-GGUF'] },
};
const TRUSTED = ['unsloth', 'ggml-org', 'bartowski', 'lmstudio-community', 'Qwen', 'google', 'openai', 'mradermacher'];
const repoCache = new Map<string, { at: number; model: string; sha: string; variants: VariantSpec[]; probe: GgufProbe | null; error?: string }>();

function hfModelId(repo: string): string {
  return `hf-${repo.toLowerCase().replace(/[^a-z0-9._-]+/g, '-')}`.slice(0, 80);
}

async function repoInfo(repo: string, model: string) {
  const hit = repoCache.get(repo);
  if (hit && hit.model === model && Date.now() - hit.at < 10 * 60_000) return hit;
  const listing = await repoListing(repo);
  const variants = quantVariants(model, listing);
  let probe: GgufProbe | null = null;
  let error: string | undefined;
  if (variants.length) {
    const mid = variants[Math.floor(variants.length / 2)];
    try {
      probe = await probeGguf(repo, listing.sha, headerFile(mid));
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  }
  const out = { at: Date.now(), model, sha: listing.sha, variants, probe, error };
  repoCache.set(repo, out);
  return out;
}
const agentBrowser = new AgentBrowser((s) => toUI({ type: 'browser_state', ...s }));
const vault = new Vault(() => app.getPath('userData'));
let wiping = false;

async function panic(): Promise<string[]> {
  const targets = [app.getPath('userData'), ...downloads.modelDirs()];
  if (!settings.modelsDir && app.isPackaged) targets.push(defaultModelsDir());
  if (process.env.LMX_PANIC_DRYRUN) {
    console.log(`[panic] dry run, would erase:\n${targets.join('\n')}`);
    return targets;
  }
  if (wiping) return targets;
  wiping = true;
  vault.lock();
  engine?.stop();
  engine = null;
  agentBrowser.close();
  for (const s of [session.defaultSession, session.fromPartition('persist:lmx-agent')]) {
    await Promise.allSettled([s.clearStorageData(), s.clearCache()]);
  }
  scheduleWipe(targets);
  const helper = `
const fs = require('fs');
const { spawn } = require('child_process');
const job = JSON.parse(process.argv[process.argv.length - 1]);
const alive = () => { try { process.kill(job.pid, 0); return true; } catch { return false; } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  for (let i = 0; i < 150 && alive(); i++) await wait(100);
  await wait(700);
  for (const t of job.targets) {
    for (let k = 0; k < 12; k++) {
      try { fs.rmSync(t, { recursive: true, force: true }); break; } catch { await wait(500); }
    }
  }
  spawn(job.exe, job.args, { detached: true, stdio: 'ignore' }).unref();
})();`;
  const payload = JSON.stringify({ pid: process.pid, targets, exe: process.execPath, args: process.argv.slice(1) });
  const { spawn } = await import('node:child_process');
  spawn(process.execPath, ['-e', helper, payload], { detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }).unref();
  setTimeout(() => app.exit(0), 300);
  return targets;
}

function defaultWorkspace(): string {
  const dir = path.join(app.getPath('documents'), 'LocalMaxxer');
  try {
    fsSync.mkdirSync(dir, { recursive: true });
  } catch {
  }
  return dir;
}

async function runBrowserTool(m: { id: string; call: string; name: string; args?: Record<string, string>; workspace?: string; resolved?: string; focus?: string }): Promise<void> {
  let r: DocResult;
  const a = m.args ?? {};
  try {
    if ((m.name === 'read' || m.name === 'write') && m.resolved) {
      const num = (v?: string) => (v && Number.isFinite(Number(v)) ? Number(v) : undefined);
      r = m.name === 'read' ? readDoc(m.resolved, num(a.offset), num(a.limit)) : await writeDoc(m.resolved, a.content ?? '');
    } else {
      const args = m.name === 'web_search' ? { action: 'search', query: a.query ?? '' } : m.name === 'web_fetch' ? { action: 'open', url: a.url ?? '' } : a;
      const limit = String(args.action ?? '').toLowerCase() === 'download' ? 150_000 : 60_000;
      r = await Promise.race([
        agentBrowser.run(args, { workspace: m.workspace, focus: m.focus }),
        new Promise<DocResult>((resolve) => setTimeout(() => resolve({ ok: false, text: 'The page took too long and was skipped. Try another page or answer with what you have.', title: 'Page timed out' }), limit)),
      ]);
    }
  } catch (e) {
    r = { ok: false, text: e instanceof Error ? e.message : String(e), title: m.name === 'browser' ? 'Browser error' : 'File error' };
  }
  engine?.send({ type: 'tool_output', id: m.id, call: m.call, ok: r.ok, text: r.text, title: r.title, model: r.model, path: r.path, added: r.added ?? 0, removed: r.removed ?? 0 });
}
function enginePath(): string {
  if (process.env.LMX_ENGINE) return process.env.LMX_ENGINE;
  const exe = process.platform === 'win32' ? 'lmx-engine.exe' : 'lmx-engine';
  return app.isPackaged
    ? path.join(process.resourcesPath, 'engine', exe)
    : path.resolve(__dirname, '..', '..', '..', 'engine', 'target', 'release', exe);
}

function toUI(msg: unknown): void {
  if (win && !win.isDestroyed()) win.webContents.send('lmx:event', msg);
}

function fromOurUI(frameUrl: string | undefined): boolean {
  return typeof frameUrl === 'string' && frameUrl.startsWith(ORIGIN + '/');
}

async function serveUI(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (url.host !== 'app') return new Response('not found', { status: 404 });
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = path.resolve(UI_ROOT, '.' + rel);
  if (!file.startsWith(UI_ROOT + path.sep)) return new Response('forbidden', { status: 403 });
  try {
    const data = await fs.readFile(file);
    return new Response(data, {
      status: 200,
      headers: {
        'Content-Type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
        'Content-Security-Policy': CSP,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-cache',
      },
    });
  } catch {
    return new Response('not found', { status: 404 });
  }
}

function createWindow(): void {
  const mac = process.platform === 'darwin';
  const iconFile = ['icon.ico', 'icon.png'].map((n) => path.resolve(__dirname, '..', '..', 'assets', n)).find((p) => fsSync.existsSync(p) && (process.platform === 'win32' || p.endsWith('.png')));
  win = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 980,
    minHeight: 660,
    show: false,
    title: 'LocalMaxxer',
    ...(iconFile ? { icon: iconFile } : {}),
    backgroundColor: '#141413',
    titleBarStyle: mac ? 'hiddenInset' : 'hidden',
    ...(mac ? { trafficLightPosition: { x: 14, y: 13 } } : { titleBarOverlay: { color: '#181817', symbolColor: '#B9B7B1', height: 39 } }),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      additionalArguments: [...(process.env.LMX_DEMO === '1' ? ['--lmx-demo'] : []), ...(process.env.LMX_ONBOARD === '1' ? ['--lmx-onboard'] : [])],
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
      spellcheck: false,
      devTools: !app.isPackaged,
    },
  });
  win.once('ready-to-show', () => win?.show());
  agentBrowser.setHost(win);
  win.on('closed', () => {
    agentBrowser.close();
    win = null;
  });
  void win.loadURL(`${ORIGIN}/index.html`);
}

function startEngine(): void {
  engine = new EngineProcess(enginePath(), { LMX_MODELS: modelsDir(), ...(settings.maxSpeed ? { LMX_ALLCORES: '1' } : { LMX_NOPIPE: '1' }) });
  engine.on('message', (m) => {
    if (m && m.type === 'tool_exec') void runBrowserTool(m);
    toUI(m);
  });
  const logFile = path.join(app.getPath('userData'), 'engine.log');
  try {
    fsSync.writeFileSync(logFile, '');
  } catch {
  }
  engine.on('log', (line: string) => {
    console.log(`[engine] ${line}`);
    try {
      if (fsSync.statSync(logFile).size < 4_000_000) fsSync.appendFileSync(logFile, `[${new Date().toISOString()}] ${line}\n`);
    } catch {
    }
  });
  engine.on('status', (s: { running: boolean; error: string | null }) => {
    engineStatus = s;
    toUI({ type: 'engine_status', ...s });
  });
  engine.start();
}

app.setName('LocalMaxxer');
if (process.platform === 'win32') app.setAppUserModelId('LocalMaxxer');
app.commandLine.appendSwitch('disable-features', 'MediaRouter,DialMediaRouteProvider,CastMediaRouteProvider,WebRtcHideLocalIpsWithMdns,GlobalMediaControls');
app.commandLine.appendSwitch('force-webrtc-ip-handling-policy', 'disable_non_proxied_udp');
const PURGE_FLAG = (): string => path.join(app.getPath('userData'), 'purge-local-storage');
const RESTORE_FILE = (): string => path.join(app.getPath('userData'), 'restore-settings.json');
const BLOB_DIR = (): string => path.join(app.getPath('userData'), 'attachments');
const BLOB_ID = /^[a-z0-9_-]{6,48}$/i;
const blobFiles = (): string[] => {
  try {
    return fsSync.readdirSync(BLOB_DIR()).filter((n) => n.endsWith('.bin')).map((n) => path.join(BLOB_DIR(), n));
  } catch {
    return [];
  }
};
try {
  if (fsSync.existsSync(PURGE_FLAG())) {
    fsSync.rmSync(path.join(app.getPath('userData'), 'Local Storage'), { recursive: true, force: true });
    fsSync.rmSync(path.join(app.getPath('userData'), 'Session Storage'), { recursive: true, force: true });
    fsSync.rmSync(PURGE_FLAG(), { force: true });
  }
} catch {
}
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.whenReady().then(() => {
    settings = loadSettings();
    agentBrowser.engine = settings.agentSearch ?? 'duckduckgo';
    protocol.handle('lmx', serveUI);

    session.defaultSession.setPermissionRequestHandler((_wc, perm, cb, details) => {
      const audioOnly = perm === 'media' && ((details as { mediaTypes?: string[] }).mediaTypes ?? []).every((t) => t === 'audio');
      cb(audioOnly && (details.requestingUrl ?? '').startsWith(ORIGIN));
    });
    session.defaultSession.setPermissionCheckHandler((_wc, perm, origin) => perm === 'media' && (origin ?? '').startsWith(ORIGIN));

    ipcMain.handle('lmx:send', (e, msg: unknown) => {
      if (!fromOurUI(e.senderFrame?.url)) return false;
      if (!msg || typeof msg !== 'object') return false;
      const type = (msg as { type?: unknown }).type;
      if (typeof type !== 'string' || !ALLOWED.has(type)) return false;
      return engine?.send(msg) ?? false;
    });

    ipcMain.handle('lmx:status', (e) => (fromOurUI(e.senderFrame?.url) ? engineStatus : null));

    ipcMain.handle('lmx:downloads', async (e) => {
      if (!fromOurUI(e.senderFrame?.url)) return null;
      return { dir: modelsDir(), items: await downloads.list() };
    });

    ipcMain.handle('lmx:hubSearch', async (e, q: unknown) => {
      if (!fromOurUI(e.senderFrame?.url) || typeof q !== 'string' || q.length > 120) return null;
      try {
        return { hits: await hubSearch(q.trim() || 'MoE GGUF') };
      } catch (err) {
        return { error: err instanceof Error ? err.message : String(err) };
      }
    });

    ipcMain.handle('lmx:modelRepos', async (e, model: unknown) => {
      if (!fromOurUI(e.senderFrame?.url) || typeof model !== 'string') return null;
      const spec = MODEL_REPOS[model];
      if (!spec) return { repos: [] };
      if (spec.repos) return { repos: spec.repos };
      try {
        const hits = await hubSearch(spec.query ?? model, 40);
        const ok = hits.filter((h) => TRUSTED.includes(h.repo.split('/')[0]) && /gguf/i.test(h.repo));
        return { repos: (ok.length ? ok : hits).slice(0, 4).map((h) => h.repo) };
      } catch (err) {
        return { repos: [], error: err instanceof Error ? err.message : String(err) };
      }
    });

    ipcMain.handle('lmx:hubRepo', async (e, repo: unknown, model: unknown) => {
      if (!fromOurUI(e.senderFrame?.url) || typeof repo !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(repo)) return null;
      const id = typeof model === 'string' && model ? model : hfModelId(repo);
      try {
        const info = await repoInfo(repo, id);
        const states = await downloads.list();
        return {
          repo, model: id, probe: info.probe, error: info.error,
          variants: info.variants.map((v) => ({ id: v.id, label: v.label, note: v.note, bytes: v.files.reduce((s, f) => s + f.bytes, 0), parts: v.files.length, status: states.find((s) => s.model === id && s.variant === v.id)?.status ?? 'missing' })),
        };
      } catch (err) {
        return { repo, model: id, error: err instanceof Error ? err.message : String(err), variants: [], probe: null };
      }
    });

    ipcMain.handle('lmx:hubAdd', async (e, repo: unknown, variant: unknown, model: unknown) => {
      if (!fromOurUI(e.senderFrame?.url) || typeof repo !== 'string' || typeof variant !== 'string') return { ok: false, error: 'bad request' };
      const id = typeof model === 'string' && model ? model : hfModelId(repo);
      try {
        const info = await repoInfo(repo, id);
        if (!info.probe?.moe) return { ok: false, error: 'LocalMaxxer only runs mixture-of-experts (MoE) models, and this one is not MoE.' };
        const v = info.variants.find((x) => x.id === variant);
        if (!v) return { ok: false, error: 'That version is no longer in the repository.' };
        downloads.register(v);
        void downloads.start(id, v.id);
        return { ok: true, model: id };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });

    ipcMain.handle('lmx:download', async (e, req: unknown) => {
      if (!fromOurUI(e.senderFrame?.url) || !req || typeof req !== 'object') return false;
      const { action, model, variant } = req as { action?: unknown; model?: unknown; variant?: unknown };
      if (typeof model !== 'string' || typeof variant !== 'string' || !downloads.find(model, variant)) return false;
      if (action === 'start') {
        void downloads.start(model, variant);
        if (variant !== 'turbo' && downloads.find(model, 'turbo')) void downloads.start(model, 'turbo');
      }
      else if (action === 'pause') downloads.pause(model, variant);
      else if (action === 'remove') {
        engine?.send({ type: 'unload' });
        await new Promise((r) => setTimeout(r, 1500));
        await downloads.remove(model, variant);
      } else return false;
      return true;
    });

    ipcMain.handle('lmx:theme', (e, theme: unknown) => {
      if (!fromOurUI(e.senderFrame?.url) || !win || (theme !== 'dark' && theme !== 'light')) return false;
      win.setTitleBarOverlay(theme === 'dark' ? { color: '#181817', symbolColor: '#B9B7B1', height: 39 } : { color: '#efede8', symbolColor: '#3a3833', height: 39 });
      win.setBackgroundColor(theme === 'dark' ? '#141413' : '#f7f6f3');
      return true;
    });

    ipcMain.handle('lmx:agentSettings', (e, patch: unknown) => {
      if (!fromOurUI(e.senderFrame?.url)) return null;
      if (patch && typeof patch === 'object') {
        const p = patch as { browser?: unknown; search?: unknown; workspace?: unknown };
        if (p.browser === 'hidden' || p.browser === 'visible') settings.agentBrowser = p.browser;
        if (p.search === 'duckduckgo' || p.search === 'bing' || p.search === 'brave') settings.agentSearch = p.search;
        if (typeof p.workspace === 'string' && fsSync.existsSync(p.workspace)) settings.agentWorkspace = p.workspace;
        saveSettings(settings);
      }
      agentBrowser.engine = settings.agentSearch ?? 'duckduckgo';
      return { browser: settings.agentBrowser ?? 'hidden', search: settings.agentSearch ?? 'duckduckgo', workspace: settings.agentWorkspace ?? defaultWorkspace() };
    });

    ipcMain.handle('lmx:perf', (e, patch: unknown) => {
      if (!fromOurUI(e.senderFrame?.url)) return null;
      if (patch && typeof patch === 'object' && typeof (patch as { maxSpeed?: unknown }).maxSpeed === 'boolean') {
        const want = (patch as { maxSpeed: boolean }).maxSpeed;
        if (want !== !!settings.maxSpeed) {
          settings = { ...settings, maxSpeed: want };
          saveSettings(settings);
          const old = engine;
          engine = null;
          old?.removeAllListeners();
          old?.stop();
          setTimeout(startEngine, 900);
        }
      }
      return { maxSpeed: !!settings.maxSpeed };
    });

    ipcMain.handle('lmx:chooseWorkspace', async (e) => {
      if (!fromOurUI(e.senderFrame?.url) || !win) return null;
      const r = await dialog.showOpenDialog(win, { title: 'Choose the folder the agent works in', defaultPath: settings.agentWorkspace ?? defaultWorkspace(), properties: ['openDirectory', 'createDirectory'] });
      if (r.canceled || !r.filePaths[0]) return null;
      return r.filePaths[0];
    });

    ipcMain.handle('lmx:showAgentBrowser', (e) => fromOurUI(e.senderFrame?.url));

    ipcMain.handle('lmx:blobPut', (e, id: unknown, data: unknown) => {
      if (!fromOurUI(e.senderFrame?.url) || typeof id !== 'string' || !BLOB_ID.test(id) || typeof data !== 'string') return false;
      if (vault.state().enabled && !vault.state().unlocked) return false;
      fsSync.mkdirSync(BLOB_DIR(), { recursive: true });
      fsSync.writeFileSync(path.join(BLOB_DIR(), `${id}.bin`), vault.seal(Buffer.from(data, 'utf8')));
      return true;
    });
    ipcMain.handle('lmx:blobGet', (e, id: unknown) => {
      if (!fromOurUI(e.senderFrame?.url) || typeof id !== 'string' || !BLOB_ID.test(id)) return null;
      try {
        return vault.open(fsSync.readFileSync(path.join(BLOB_DIR(), `${id}.bin`)))?.toString('utf8') ?? null;
      } catch {
        return null;
      }
    });
    ipcMain.handle('lmx:blobDrop', (e, ids: unknown) => {
      if (!fromOurUI(e.senderFrame?.url) || !Array.isArray(ids)) return false;
      for (const id of ids) if (typeof id === 'string' && BLOB_ID.test(id)) fsSync.rmSync(path.join(BLOB_DIR(), `${id}.bin`), { force: true });
      return true;
    });

    let lastUpdate: UpdateInfo | null = null;
    ipcMain.handle('lmx:updateCheck', async (e) => {
      if (!fromOurUI(e.senderFrame?.url)) return null;
      lastUpdate = await checkUpdate();
      return lastUpdate;
    });
    ipcMain.handle('lmx:updateInstall', async (e) => {
      if (!fromOurUI(e.senderFrame?.url) || !lastUpdate) return 'Check for updates first.';
      return installUpdate(lastUpdate, (done, total) => toUI({ type: 'update_progress', done, total }));
    });

    ipcMain.handle('lmx:pickFiles', async (e) => {
      if (!fromOurUI(e.senderFrame?.url) || !win) return [];
      const r = await dialog.showOpenDialog(win, { title: 'Add files to the chat', properties: ['openFile', 'multiSelections'] });
      if (r.canceled) return [];
      return r.filePaths.slice(0, 20).map(readAttachment);
    });

    ipcMain.handle('lmx:readFiles', (e, paths: unknown) => {
      if (!fromOurUI(e.senderFrame?.url) || !Array.isArray(paths)) return [];
      return paths.filter((p): p is string => typeof p === 'string' && path.isAbsolute(p)).slice(0, 20).map(readAttachment);
    });

    ipcMain.handle('lmx:lockState', (e) => (fromOurUI(e.senderFrame?.url) ? vault.state() : null));
    ipcMain.handle('lmx:unlock', (e, pin: unknown) => {
      if (!fromOurUI(e.senderFrame?.url) || !validPin(pin)) return { ok: false, left: vault.state().max - vault.state().fails, wipe: false };
      const r = vault.unlock(pin);
      if (!r.ok && r.wipe) setTimeout(() => void panic(), 900);
      return r;
    });
    ipcMain.handle('lmx:lockEnable', (e, pin: unknown, data: unknown, plain: unknown) => {
      if (!fromOurUI(e.senderFrame?.url) || !validPin(pin) || !data || typeof data !== 'object') return false;
      vault.enable(pin, data as Record<string, unknown>, blobFiles());
      fsSync.writeFileSync(RESTORE_FILE(), JSON.stringify(plain && typeof plain === 'object' ? plain : {}));
      fsSync.writeFileSync(PURGE_FLAG(), '1');
      setTimeout(() => {
        app.relaunch();
        app.exit(0);
      }, 1600);
      return true;
    });
    ipcMain.handle('lmx:lsRestore', (e) => {
      if (!fromOurUI(e.senderFrame?.url)) return null;
      try {
        const v = JSON.parse(fsSync.readFileSync(RESTORE_FILE(), 'utf8')) as Record<string, string>;
        fsSync.rmSync(RESTORE_FILE(), { force: true });
        return v;
      } catch {
        return null;
      }
    });
    ipcMain.handle('lmx:lockDisable', (e, pin: unknown) => {
      if (!fromOurUI(e.senderFrame?.url) || !validPin(pin)) return { ok: false, left: 0, wipe: false };
      const r = vault.disable(pin, blobFiles());
      if (!r.ok && r.wipe) setTimeout(() => void panic(), 900);
      return r;
    });
    ipcMain.handle('lmx:vaultSave', (e, data: unknown) => {
      if (!fromOurUI(e.senderFrame?.url) || !data || typeof data !== 'object') return false;
      return vault.save(data as Record<string, unknown>);
    });
    ipcMain.handle('lmx:lockNow', (e) => {
      if (!fromOurUI(e.senderFrame?.url) || !vault.state().enabled) return false;
      vault.lock();
      agentBrowser.close();
      win?.webContents.reload();
      return true;
    });
    ipcMain.handle('lmx:panic', async (e) => {
      if (!fromOurUI(e.senderFrame?.url)) return null;
      return panic();
    });

    let awake = -1;
    ipcMain.handle('lmx:keepAwake', (e, on: unknown) => {
      if (!fromOurUI(e.senderFrame?.url)) return false;
      if (on === true && awake < 0) awake = powerSaveBlocker.start('prevent-app-suspension');
      if (on !== true && awake >= 0) {
        powerSaveBlocker.stop(awake);
        awake = -1;
      }
      return true;
    });

    ipcMain.handle('lmx:browserBounds', (e, r: unknown) => {
      if (!fromOurUI(e.senderFrame?.url) || !win) return false;
      const ok = r && typeof r === 'object' && ['x', 'y', 'width', 'height'].every((k) => typeof (r as Record<string, unknown>)[k] === 'number');
      agentBrowser.show(ok ? { x: Math.round((r as Electron.Rectangle).x), y: Math.round((r as Electron.Rectangle).y), width: Math.round((r as Electron.Rectangle).width), height: Math.round((r as Electron.Rectangle).height) } : null);
      return true;
    });

    ipcMain.handle('lmx:browserNav', (e, action: unknown, arg: unknown) => {
      if (!fromOurUI(e.senderFrame?.url) || typeof action !== 'string') return false;
      return agentBrowser.userNav(action, typeof arg === 'number' || typeof arg === 'string' ? arg : undefined);
    });

    ipcMain.handle('lmx:showItem', (e, p: unknown) => {
      if (!fromOurUI(e.senderFrame?.url) || typeof p !== 'string' || !fsSync.existsSync(p)) return false;
      shell.showItemInFolder(p);
      return true;
    });

    ipcMain.handle('lmx:copy', (e, text: unknown) => {
      if (!fromOurUI(e.senderFrame?.url) || typeof text !== 'string' || text.length > 8_000_000) return false;
      clipboard.writeText(text);
      return true;
    });

    ipcMain.handle('lmx:reveal', async (e, req: unknown) => {
      if (!fromOurUI(e.senderFrame?.url) || !req || typeof req !== 'object') return false;
      const { model, variant } = req as { model?: unknown; variant?: unknown };
      if (typeof model !== 'string' || typeof variant !== 'string') return false;
      const dir = downloads.folder(model, variant);
      if (!dir) return false;
      const target = fsSync.existsSync(dir) ? dir : modelsDir();
      return (await shell.openPath(target)) === '';
    });

    ipcMain.handle('lmx:chooseModelsDir', async (e) => {
      if (!fromOurUI(e.senderFrame?.url) || !win) return null;
      if (downloads.busy()) return { dir: modelsDir(), error: 'Pause downloads before changing the model folder.' };
      const r = await dialog.showOpenDialog(win, { title: 'Choose a folder for model files', defaultPath: modelsDir(), properties: ['openDirectory', 'createDirectory'] });
      if (r.canceled || !r.filePaths[0]) return { dir: modelsDir(), error: null };
      settings = { ...settings, modelsDir: r.filePaths[0] };
      saveSettings(settings);
      const old = engine;
      engine = null;
      old?.removeAllListeners();
      old?.stop();
      setTimeout(startEngine, 900);
      return { dir: modelsDir(), error: null };
    });

    downloads.on('state', (s) => toUI({ type: 'download', ...s }));

    ipcMain.handle('lmx:setIcon', (e, dataUrl: unknown) => {
      if (!fromOurUI(e.senderFrame?.url) || !win) return false;
      if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/png;base64,') || dataUrl.length > 2_000_000) return false;
      const img = nativeImage.createFromDataURL(dataUrl);
      if (img.isEmpty()) return false;
      win.setIcon(img);
      return true;
    });

    startEngine();
    createWindow();
    void downloads.list().then((items) => {
      for (const it of items) {
        if (it.variant === 'turbo' || it.status !== 'done' || !downloads.find(it.model, 'turbo')) continue;
        const t = items.find((x) => x.model === it.model && x.variant === 'turbo');
        if (!t || (t.status !== 'done' && t.status !== 'downloading')) void downloads.start(it.model, 'turbo');
      }
    }).catch(() => undefined);
  });

  app.on('web-contents-created', (_e, contents) => {
    contents.on('will-navigate', (ev, url) => {
      if (!url.startsWith(ORIGIN + '/')) ev.preventDefault();
    });
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-attach-webview', (ev) => ev.preventDefault());
    contents.on('context-menu', (_ev, p) => {
      const f = p.editFlags;
      const items: Electron.MenuItemConstructorOptions[] = [];
      if (p.isEditable) {
        items.push({ role: 'undo', enabled: f.canUndo }, { role: 'redo', enabled: f.canRedo }, { type: 'separator' });
        items.push({ role: 'cut', enabled: f.canCut }, { role: 'copy', enabled: f.canCopy }, { role: 'paste', enabled: f.canPaste }, { type: 'separator' }, { role: 'selectAll' });
      } else if (p.selectionText.trim()) {
        items.push({ role: 'copy' }, { type: 'separator' }, { role: 'selectAll' });
      } else {
        items.push({ role: 'selectAll' });
      }
      Menu.buildFromTemplate(items).popup();
    });  });

  app.on('before-quit', () => {
    downloads.pauseAll();
    agentBrowser.close();
    engine?.stop();
  });
  app.on('will-quit', () => engine?.killNow());
  app.on('window-all-closed', () => app.quit());
}
