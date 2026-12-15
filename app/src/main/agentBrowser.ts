import { BaseWindow, BrowserWindow, Rectangle, WebContentsView, clipboard, session } from 'electron';
import { pathToFileURL } from 'node:url';
import * as fs from 'fs';
import * as path from 'path';

export type SearchEngine = 'duckduckgo' | 'bing' | 'brave';

const PARTITION = 'persist:lmx-agent';
const MAX_TEXT = 4_000;
const MAX_ELEMENTS = 50;

function chromeUA(): string {
  const v = process.versions.chrome ?? '140.0.0.0';
  const major = v.split('.')[0];
  const os = process.platform === 'win32' ? 'Windows NT 10.0; Win64; x64' : process.platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10_15_7' : 'X11; Linux x86_64';
  return `Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

const SNAPSHOT = `((maxText, maxEls, focus, from) => {
  const vis = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 2 && r.height > 2 && s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0'; };
  document.querySelectorAll('[data-lmx-ref]').forEach((e) => e.removeAttribute('data-lmx-ref'));
  const sel = 'a[href], button, input:not([type=hidden]), textarea, select, [role=button], [role=link], [role=tab], [role=menuitem], [role=checkbox], [role=combobox], [contenteditable=true]';
  const els = [];
  let n = 0;
  for (const el of document.querySelectorAll(sel)) {
    if (n >= maxEls) break;
    if (!vis(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.bottom < -200 || r.top > innerHeight * 3) continue;
    n += 1;
    el.setAttribute('data-lmx-ref', String(n));
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute('type') || '').toLowerCase();
    const role = el.getAttribute('role') || (tag === 'a' ? 'link' : tag === 'input' ? (type || 'text') + ' field' : tag === 'textarea' ? 'text area' : tag === 'select' ? 'dropdown' : tag);
    const name = (el.getAttribute('aria-label') || el.innerText || el.value || el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('alt') || '').replace(/\\s+/g, ' ').trim().slice(0, 80);
    const val = (tag === 'input' || tag === 'textarea') && type !== 'password' && el.value ? ' = "' + String(el.value).slice(0, 40) + '"' : '';
    els.push('[' + n + '] ' + role + (name ? ' "' + name + '"' : '') + val);
  }
  let pick = null;
  let best = 0;
  for (const c of document.querySelectorAll('main, [role="main"], article')) { const n = (c.innerText || '').length; if (n > best) { best = n; pick = c; } }
  const bodyN = document.body ? (document.body.innerText || '').length : 0;
  if (!pick || (best < 1500 && bodyN > best * 2)) pick = document.body;
  let text = '';
  if (pick) {
    const clone = pick.cloneNode(true);
    clone.querySelectorAll('script,style,noscript,svg,iframe,nav,footer,form,[aria-hidden="true"]').forEach((e) => e.remove());
    text = (clone.innerText || clone.textContent || '').replace(/\\n{3,}/g, '\\n\\n').replace(/[ \\t]{2,}/g, ' ').trim();
  }
  const blocked = /unusual traffic|captcha|are you a robot|verify you are human|press and hold/i.test((document.body && document.body.innerText || '').slice(0, 4000));
  const total = text.length;
  if (from > 0) {
    text = text.slice(from);
    return { title: document.title, url: location.href, text: text.slice(0, maxText), cut: text.length > maxText, elements: els, blocked, total, from };
  }
  if (text.length > maxText && focus) {
    const stop = new Set('the and for what how does with from that this are you your need there which when where who why can get about into have has was were will would should could much many more most than then them they their its also any all not but our out use using used like just only some such into over under after before between both each other same very what whats does did done find tell give list show make best'.split(' '));
    const terms = Array.from(new Set((focus.toLowerCase().match(/[\\p{L}\\p{N}]{3,}/gu) || []).filter((w) => !stop.has(w)).map((w) => w.slice(0, 6))));
    if (terms.length) {
      const blocks = text.split(/\\n+/).map((s) => s.trim()).filter(Boolean);
      const keep = new Set();
      let used = 0;
      for (let i = 0; i < blocks.length && used < maxText * 0.12; i++) { keep.add(i); used += blocks[i].length + 1; }
      const scored = blocks.map((b, i) => { const l = b.toLowerCase(); let s = 0; for (const t of terms) if (l.includes(t)) s += 1; if (s && /\\d/.test(b)) s += 0.5; return { i, s: s / Math.sqrt(1 + b.length / 500) }; }).filter((x) => x.s > 0).sort((a, b) => b.s - a.s);
      for (const x of scored) {
        if (used >= maxText) break;
        for (const j of [x.i, x.i + 1]) {
          if (j < blocks.length && !keep.has(j) && used < maxText) { keep.add(j); used += blocks[j].length + 1; }
        }
      }
      const parts = [];
      let prev = -1;
      for (const i of Array.from(keep).sort((a, b) => a - b)) { if (prev >= 0 && i > prev + 1) parts.push('…'); parts.push(blocks[i]); prev = i; }
      return { title: document.title, url: location.href, text: parts.join('\\n').slice(0, maxText + 400), cut: true, focused: true, elements: els, blocked, total, from: 0 };
    }
  }
  return { title: document.title, url: location.href, text: text.slice(0, maxText), cut: text.length > maxText, elements: els, blocked, total, from: 0 };
})`;

const CONSENT = `(() => {
  const ids = ['#onetrust-accept-btn-handler', '#accept-recommended-btn-handler', '#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll', '#CybotCookiebotDialogBodyButtonAccept', '#didomi-notice-agree-button', '.fc-cta-consent', '#L2AGLb', 'button[data-testid="uc-accept-all-button"]', '.cky-btn-accept', '#truste-consent-button', '.qc-cmp2-summary-buttons button[mode="primary"]', 'button.sp_choice_type_11', '#wt-cli-accept-all-btn', '.osano-cm-accept-all', '#axeptio_btn_acceptAll', '.iubenda-cs-accept-btn', '#hs-eu-confirmation-button', '.cc-allow', '.cc-accept-all', '.cc-dismiss', '[data-cookiefirst-action="accept"]', '.js-accept-cookies', '.cookie-accept', '#cookie-accept', '#acceptAllButton', '[data-action="accept-all"]'];
  const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 2 && r.height > 2 && getComputedStyle(el).visibility !== 'hidden'; };
  for (const s of ids) { const el = document.querySelector(s); if (el && shown(el)) { el.click(); return s; } }
  const words = /^(accept|accept all|accept all cookies|accept cookies|accept and close|accept and continue|accept & close|accept & continue|allow|allow all|allow all cookies|allow cookies|agree|i agree|agree and close|agree and continue|agree & close|agree & continue|i accept|yes, i agree|got it|ok|okay|i understand|continue|alle akzeptieren|akzeptieren|alle zulassen|zustimmen|tout accepter|accepter|accepter et fermer|j'accepte|aceptar|aceptar todo|aceptar todas|accetta|accetta tutto|accetta tutti|aceitar|aceitar todos|alles accepteren|accepteren|zaakceptuj|zaakceptuj wszystko|prihvati|prihvati sve|прихвати|прихвати све|принять|принять все|souhlasím|elfogadom|kabul et)$/i;
  const hint = /cookie|consent|gdpr|privacy|cmp|terms|tos|banner|notice/i;
  const inBox = (el) => {
    for (let p = el.parentElement, d = 0; p && p !== document.body && d < 14; p = p.parentElement, d++) {
      const tag = ((p.id || '') + ' ' + (typeof p.className === 'string' ? p.className : '') + ' ' + (p.getAttribute('aria-label') || '')).toLowerCase();
      if (hint.test(tag)) return true;
      const cs = getComputedStyle(p);
      if ((cs.position === 'fixed' || cs.position === 'sticky' || p.getAttribute('role') === 'dialog' || p.tagName === 'DIALOG') && /cookie|privacy|consent|terms|personal data|partners|tracking/i.test((p.innerText || '').slice(0, 2000))) return true;
    }
    return false;
  };
  for (const el of document.querySelectorAll('button, [role=button], input[type=button], input[type=submit], a')) {
    const t = (el.innerText || el.value || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().replace(/[.!]$/, '');
    if (!t || t.length > 40 || !words.test(t) || !shown(el) || !inBox(el)) continue;
    el.click();
    return t;
  }
  return '';
})()`;

const RESULTS = `(() => {
  const out = [];
  const seen = new Set();
  const host = location.hostname.replace(/^www\\./, '');
  const add = (a, s) => {
    if (!a || !/^https?:/.test(a.href) || seen.has(a.href)) return;
    try { if (new URL(a.href).hostname.endsWith(host)) return; } catch { return; }
    const title = (a.innerText || '').trim();
    if (title.length < 3) return;
    seen.add(a.href);
    out.push({ title, url: a.href, snippet: s ? (s.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 260) : '' });
  };
  document.querySelectorAll('article[data-testid="result"]').forEach((r) => add(r.querySelector('a[data-testid="result-title-a"]'), r.querySelector('[data-result="snippet"]')));
  document.querySelectorAll('li.b_algo').forEach((r) => add(r.querySelector('h2 a'), r.querySelector('.b_caption p, p')));
  document.querySelectorAll('#results .snippet, [data-type="web"]').forEach((r) => add(r.querySelector('a[href^="http"]'), r.querySelector('.snippet-description, .generic-snippet, p')));
  if (out.length < 3) document.querySelectorAll('a[href^="http"]').forEach((a) => { if (out.length < 6 && (a.innerText || '').trim().length > 25) add(a, null); });
  const blocked = /unusual traffic|captcha|are you a robot|verify you are human/i.test((document.body && document.body.innerText || '').slice(0, 4000));
  return { results: out.slice(0, 6), blocked };
})()`;

interface Tab {
  view: WebContentsView;
  parent: BaseWindow | null;
  cdp: boolean;
}

export interface BrowserState {
  tabs: { title: string; url: string; loading: boolean }[];
  active: number;
  busy: string | null;
}

export interface BrowserResult {
  ok: boolean;
  text: string;
  title: string;
  path?: string;
}

const VERB: Record<string, string> = { search: 'searching the web', open: 'opening a page', newtab: 'opening a page', read: 'reading the page', find: 'searching the page', click: 'clicking', rightclick: 'right-clicking', hover: 'hovering', type: 'typing', select: 'choosing an option', key: 'pressing a key', copy: 'copying', scroll: 'scrolling', back: 'going back', download: 'downloading', upload: 'uploading a file', tab: 'switching tabs', close: 'closing a tab', tabs: 'checking tabs' };

const KEYS: Record<string, [string, string, number]> = {
  enter: ['Enter', 'Enter', 13], return: ['Enter', 'Enter', 13], tab: ['Tab', 'Tab', 9], escape: ['Escape', 'Escape', 27], esc: ['Escape', 'Escape', 27],
  backspace: ['Backspace', 'Backspace', 8], delete: ['Delete', 'Delete', 46], up: ['ArrowUp', 'ArrowUp', 38], down: ['ArrowDown', 'ArrowDown', 40],
  left: ['ArrowLeft', 'ArrowLeft', 37], right: ['ArrowRight', 'ArrowRight', 39], arrowup: ['ArrowUp', 'ArrowUp', 38], arrowdown: ['ArrowDown', 'ArrowDown', 40],
  arrowleft: ['ArrowLeft', 'ArrowLeft', 37], arrowright: ['ArrowRight', 'ArrowRight', 39], space: [' ', 'Space', 32], pageup: ['PageUp', 'PageUp', 33],
  pagedown: ['PageDown', 'PageDown', 34], home: ['Home', 'Home', 36], end: ['End', 'End', 35],
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function hostName(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '') || url;
  } catch {
    return url;
  }
}

function blockedHost(url: string): boolean {
  try {
    const h = new URL(url).hostname;
    return /^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.|\[?::1\]?$)/.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h);
  } catch {
    return true;
  }
}

export class AgentBrowser {
  engine: SearchEngine = 'duckduckgo';
  private tabs: Tab[] = [];
  private active = -1;
  private host: BrowserWindow | null = null;
  private shadow: BaseWindow | null = null;
  private bounds: Rectangle | null = null;
  private busy: string | null = null;
  private onState: (s: BrowserState) => void;
  private sesReady = false;
  private downloadDir = '';
  private lastDownload: { resolve: (p: string | null) => void } | null = null;
  private from = 0;

  constructor(onState: (s: BrowserState) => void) {
    this.onState = onState;
  }

  private ses() {
    const s = session.fromPartition(PARTITION);
    if (this.sesReady) return s;
    this.sesReady = true;
    s.setUserAgent(chromeUA(), 'en-US,en;q=0.9');
    s.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
    s.setPermissionCheckHandler(() => false);
    s.on('will-download', (e, item) => {
      const want = this.lastDownload;
      if (!this.downloadDir) {
        e.preventDefault();
        return;
      }
      fs.mkdirSync(this.downloadDir, { recursive: true });
      let name = item.getFilename().replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') || 'download';
      let target = path.join(this.downloadDir, name);
      for (let i = 1; fs.existsSync(target); i++) target = path.join(this.downloadDir, `${path.parse(name).name} (${i})${path.parse(name).ext}`);
      item.setSavePath(target);
      item.once('done', (_ev, state) => {
        if (want) {
          this.lastDownload = null;
          want.resolve(state === 'completed' ? target : null);
        }
      });
    });
    return s;
  }

  state(): BrowserState {
    return { tabs: this.tabs.map((t) => ({ title: t.view.webContents.getTitle() || 'New tab', url: t.view.webContents.getURL(), loading: t.view.webContents.isLoading() })), active: this.active, busy: this.busy };
  }

  private emit() {
    this.onState(this.state());
  }

  private shadowHost(): BaseWindow {
    if (!this.shadow || this.shadow.isDestroyed()) {
      this.shadow = new BaseWindow({ show: false, width: 1280, height: 860, skipTaskbar: true, focusable: false, title: 'LocalMaxxer browser' });
    }
    return this.shadow;
  }

  private place(t: Tab, visible: boolean) {
    const target: BaseWindow = visible && this.host && !this.host.isDestroyed() ? this.host : this.shadowHost();
    if (t.parent && t.parent !== target && !t.parent.isDestroyed()) t.parent.contentView.removeChildView(t.view);
    target.contentView.addChildView(t.view);
    t.parent = target;
    if (target === this.host && this.bounds) t.view.setBounds(this.bounds);
    else {
      const [w, h] = target.getContentSize();
      t.view.setBounds({ x: 0, y: 0, width: w, height: h });
    }
  }

  private layout() {
    const shown = !!(this.bounds && this.bounds.width > 40 && this.bounds.height > 40 && this.host && !this.host.isDestroyed() && !this.host.isMinimized());
    this.tabs.forEach((t, i) => this.place(t, shown && i === this.active));
  }

  private async cdp(t: Tab, method: string, params: Record<string, unknown> = {}): Promise<any> {
    const d = t.view.webContents.debugger;
    if (!t.cdp) {
      try {
        if (!d.isAttached()) d.attach('1.3');
        t.cdp = true;
        await d.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => undefined);
      } catch {
        t.cdp = false;
      }
    }
    if (!t.cdp) throw new Error('browser control is unavailable while DevTools is open on this page');
    return d.sendCommand(method, params);
  }

  private newTab(): Tab {
    this.ses();
    const view = new WebContentsView({ webPreferences: { partition: PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false, backgroundThrottling: false, autoplayPolicy: 'user-gesture-required' } });
    view.setBackgroundColor('#ffffff');
    const wc = view.webContents;
    wc.setAudioMuted(true);
    wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    wc.setWindowOpenHandler(({ url }) => {
      if (/^https?:/.test(url)) {
        const t = this.newTab();
        void t.view.webContents.loadURL(url);
        this.switchTo(this.tabs.length - 1);
      }
      return { action: 'deny' };
    });
    for (const ev of ['did-start-loading', 'did-stop-loading', 'page-title-updated', 'did-navigate', 'did-navigate-in-page'] as const) wc.on(ev as 'did-stop-loading', () => this.emit());
    const tab: Tab = { view, parent: null, cdp: false };
    this.tabs.push(tab);
    this.place(tab, false);
    return tab;
  }

  private cur(): Tab {
    if (this.active < 0 || !this.tabs[this.active]) {
      this.newTab();
      this.switchTo(this.tabs.length - 1);
    }
    return this.tabs[this.active];
  }

  private switchTo(i: number) {
    if (!this.tabs[i]) return;
    this.active = i;
    this.layout();
    this.emit();
  }

  setHost(host: BrowserWindow) {
    this.host = host;
    for (const ev of ['minimize', 'restore', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen'] as const) host.on(ev as 'minimize', () => this.layout());
  }

  show(bounds: Rectangle | null) {
    this.bounds = bounds;
    this.layout();
  }

  userNav(action: string, arg?: number | string) {
    const wc = this.tabs[this.active]?.view.webContents;
    if (action === 'back') {
      if (wc?.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
    } else if (action === 'forward') {
      if (wc?.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
    } else if (action === 'reload') wc?.reload();
    else if (action === 'go' && typeof arg === 'string' && arg.trim()) {
      let url = arg.trim();
      if (!/^https?:\/\//i.test(url)) url = /^[^\s/]+\.[^\s/]{2,}(\/.*)?$/.test(url) ? `https://${url}` : `https://duckduckgo.com/?q=${encodeURIComponent(url)}`;
      void this.cur().view.webContents.loadURL(url).catch(() => undefined);
    } else if (action === 'newtab') {
      this.newTab();
      this.switchTo(this.tabs.length - 1);
      void this.cur().view.webContents.loadURL('https://duckduckgo.com/').catch(() => undefined);
    } else if (action === 'preview' && typeof arg === 'string') {
      const full = path.resolve(arg);
      if (/\.html?$/i.test(full) && fs.existsSync(full)) {
        this.newTab();
        this.switchTo(this.tabs.length - 1);
        void this.cur().view.webContents.loadURL(pathToFileURL(full).toString()).catch(() => undefined);
      }
    } else if (action === 'switch' && typeof arg === 'number') this.switchTo(arg);
    else if (action === 'close' && typeof arg === 'number') this.closeTab(arg);
    this.emit();
    return this.state();
  }

  private closeTab(i: number) {
    const t = this.tabs[i];
    if (!t) return;
    if (t.parent && !t.parent.isDestroyed()) t.parent.contentView.removeChildView(t.view);
    t.view.webContents.close();
    this.tabs.splice(i, 1);
    if (this.active >= this.tabs.length) this.active = this.tabs.length - 1;
    if (this.tabs.length) this.switchTo(Math.max(0, this.active));
    else this.active = -1;
    this.emit();
  }

  private async load(url: string) {
    const wc = this.cur().view.webContents;
    this.from = 0;
    const ready = new Promise<void>((resolve) => {
      const done = () => {
        wc.off('dom-ready', done);
        wc.off('did-fail-load', done);
        wc.off('did-stop-loading', done);
        resolve();
      };
      wc.on('dom-ready', done);
      wc.on('did-fail-load', done);
      wc.on('did-stop-loading', done);
    });
    void wc.loadURL(url).catch(() => undefined);
    await Promise.race([ready, sleep(15_000)]);
    await this.settle();
    await this.consent();
  }

  private async settle(ms = 400) {
    const wc = this.cur().view.webContents;
    const t0 = Date.now();
    while (wc.isLoading() && Date.now() - t0 < 8_000) {
      if (Date.now() - t0 > 2_000) {
        const n = await this.js<number>('(document.body && document.body.innerText || "").length').catch(() => 0);
        if (n > 1_500) break;
      }
      await sleep(150);
    }
    await sleep(ms);
  }

  private async consent() {
    const wc = this.cur().view.webContents;
    let hit = '';
    try {
      const frames = [wc.mainFrame, ...wc.mainFrame.framesInSubtree.filter((f) => f !== wc.mainFrame)].slice(0, 8);
      for (const f of frames) {
        hit = String((await Promise.race([f.executeJavaScript(CONSENT, true).catch(() => ''), sleep(1_500).then(() => '')])) ?? '');
        if (hit) break;
      }
    } catch {
      hit = '';
    }
    if (hit) await sleep(500);
  }

  private js<T>(code: string, ms = 10_000): Promise<T> {
    const run = this.cur().view.webContents.executeJavaScript(code, true) as Promise<T>;
    return Promise.race([run, sleep(ms).then(() => Promise.reject(new Error('The page stopped responding. Try another page.')))]);
  }

  private async snapshot(withText = true, focus = '', maxText = MAX_TEXT, maxEls = MAX_ELEMENTS) {
    const s = await this.js<{ title: string; url: string; text: string; cut: boolean; focused?: boolean; elements: string[]; blocked: boolean; total: number; from: number }>(`${SNAPSHOT}(${withText ? maxText : 600}, ${maxEls}, ${JSON.stringify(withText ? focus.slice(0, 600) : '')}, ${withText ? this.from : 0})`);
    const human = s.blocked ? '\n\nThe page is asking for a human check. Use ask so the user can complete it in the browser panel, then continue.' : '';
    const more = s.focused ? `\n… (showing the parts of this ${Math.round(s.total / 1000)}K-character page that match the question; use find for anything else)` : s.cut ? '\n… (scroll down for the next part, or use find)' : '';
    if (s.from > 0 && !s.text) {
      this.from = Math.max(0, s.total - maxText);
      return `${s.title}\n${s.url}\n\n(This is the end of the page. Answer with what you found.)`;
    }
    const where = s.from > 0 ? `[Characters ${s.from}–${s.from + s.text.length} of ${s.total}]\n` : '';
    return `${s.title}\n${s.url}\n\n${where}${s.text}${more}\n\nElements:\n${s.elements.join('\n') || '(none)'}${human}`;
  }

  private async point(ref: number): Promise<{ x: number; y: number } | null> {
    return this.js<{ x: number; y: number } | null>(`(() => { const el = document.querySelector('[data-lmx-ref="${ref}"]'); if (!el) return null; el.scrollIntoView({ block: 'center', inline: 'center' }); const r = el.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
  }

  private async mouse(ref: number, button: 'left' | 'right' | 'none'): Promise<boolean> {
    const p = await this.point(ref);
    if (!p) return false;
    const t = this.cur();
    await this.cdp(t, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
    if (button === 'none') return true;
    await sleep(30 + Math.random() * 50);
    await this.cdp(t, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button, clickCount: 1 });
    await sleep(30 + Math.random() * 40);
    await this.cdp(t, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button, clickCount: 1 });
    return true;
  }

  private async key(combo: string) {
    const t = this.cur();
    const parts = combo.split('+').map((s) => s.trim()).filter(Boolean);
    const name = parts.pop() ?? 'Enter';
    let mods = 0;
    for (const m of parts.map((x) => x.toLowerCase())) mods |= m === 'alt' ? 1 : m === 'ctrl' || m === 'control' ? 2 : m === 'meta' || m === 'cmd' ? 4 : m === 'shift' ? 8 : 0;
    const k = KEYS[name.toLowerCase()];
    const key = k ? k[0] : name.length === 1 ? name : name;
    const code = k ? k[1] : name.length === 1 ? (/[a-z]/i.test(name) ? `Key${name.toUpperCase()}` : /\d/.test(name) ? `Digit${name}` : '') : name;
    const vk = k ? k[2] : name.length === 1 ? name.toUpperCase().charCodeAt(0) : 0;
    const text = key === 'Enter' ? '\r' : name.length === 1 && !(mods & 6) ? name : undefined;
    await this.cdp(t, 'Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, modifiers: mods, text, unmodifiedText: text });
    await this.cdp(t, 'Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers: mods });
  }

  private async labelOf(ref: number): Promise<string> {
    const s = await this.js<string | null>(`(() => { const el = document.querySelector('[data-lmx-ref="${ref}"]'); if (!el) return null; return (el.getAttribute('aria-label') || el.innerText || el.value || el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('alt') || '').replace(/\\s+/g, ' ').trim().slice(0, 48); })()`).catch(() => null);
    return s ? `“${s}”` : `element ${ref}`;
  }

  private notFound(ref: string | undefined): BrowserResult {
    return { ok: false, text: `There is no element [${ref}]. Use read to get fresh refs.`, title: `Element ${ref} not found` };
  }

  async run(args: Record<string, string>, ctx: { workspace?: string; focus?: string } = {}): Promise<BrowserResult> {
    const action = String(args.action ?? '').trim().toLowerCase();
    const ref = Number(args.ref);
    const focus = String(ctx.focus ?? '');
    if (!['scroll', 'read', 'find', 'copy'].includes(action)) this.from = 0;
    if (ctx.workspace) this.downloadDir = path.join(ctx.workspace, 'Downloads');
    this.busy = VERB[action] ?? 'browsing';
    this.emit();
    try {
      if (action === 'search') {
        const q = String(args.query ?? args.text ?? '').trim();
        if (!q) return { ok: false, text: 'search needs a query.', title: 'Search' };
        const e = encodeURIComponent(q);
        await this.load(this.engine === 'bing' ? `https://www.bing.com/search?q=${e}` : this.engine === 'brave' ? `https://search.brave.com/search?q=${e}` : `https://duckduckgo.com/?q=${e}`);
        let r = await this.js<{ results: { title: string; url: string; snippet: string }[]; blocked: boolean }>(RESULTS);
        if (!r.results.length && !r.blocked) {
          await sleep(1000);
          r = await this.js(RESULTS);
        }
        if (r.blocked) return { ok: false, text: 'The search page wants a human check. Use ask so the user can complete it in the browser panel.', title: `Search blocked for “${q}”` };
        if (!r.results.length) return { ok: false, text: 'No results found.', title: `No results for “${q}”` };
        return { ok: true, text: r.results.map((x, i) => `${i + 1}. ${x.title}\n   ${x.url}${x.snippet ? `\n   ${x.snippet}` : ''}`).join('\n'), title: `Searched the web for “${q}”` };
      }
      if (action === 'open' || action === 'newtab') {
        let url = String(args.url ?? args.text ?? '').trim();
        if (url && !/^https?:\/\//i.test(url)) url = `https://${url}`;
        if (blockedHost(url)) return { ok: false, text: 'That address is not allowed (it is invalid, or on this PC or its local network).', title: 'Blocked address' };
        if (action === 'newtab' || this.active < 0) {
          this.newTab();
          this.switchTo(this.tabs.length - 1);
        }
        await this.load(url);
        return { ok: true, text: await this.snapshot(true, focus, 2_600, 10), title: `Opened ${hostName(this.cur().view.webContents.getURL() || url)}` };
      }
      if (action === 'read') return { ok: true, text: await this.snapshot(true, this.from > 0 ? '' : focus), title: `Read ${this.cur().view.webContents.getTitle() || 'the page'}` };
      if (action === 'find') {
        const q = String(args.text ?? args.query ?? '').trim();
        if (!q) return { ok: false, text: 'find needs text.', title: 'Find' };
        await this.snapshot(false);
        const r = await this.js<{ lines: string[]; refs: string[] }>(`((q) => {
          const ql = q.toLowerCase();
          const lines = (document.body ? document.body.innerText : '').split('\\n').map((s) => s.trim()).filter((s) => s && s.toLowerCase().includes(ql)).slice(0, 30).map((s) => s.slice(0, 300));
          const refs = Array.from(document.querySelectorAll('[data-lmx-ref]')).filter((el) => ((el.getAttribute('aria-label') || '') + ' ' + (el.innerText || '') + ' ' + (el.value || '') + ' ' + (el.getAttribute('placeholder') || '')).toLowerCase().includes(ql)).slice(0, 15).map((el) => '[' + el.getAttribute('data-lmx-ref') + '] ' + (el.innerText || el.value || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().slice(0, 80));
          return { lines, refs };
        })(${JSON.stringify(q)})`);
        if (!r.lines.length && !r.refs.length) return { ok: true, text: `“${q}” does not appear on this page.`, title: `No “${q}” on the page` };
        return { ok: true, text: `${r.lines.join('\n')}${r.refs.length ? `\n\nMatching elements:\n${r.refs.join('\n')}` : ''}`, title: `Found “${q}” · ${r.lines.length} line${r.lines.length === 1 ? '' : 's'}` };
      }
      if (action === 'click' || action === 'rightclick' || action === 'hover') {
        const what = await this.labelOf(ref);
        if (!(await this.mouse(ref, action === 'rightclick' ? 'right' : action === 'hover' ? 'none' : 'left'))) return this.notFound(args.ref);
        await this.settle(action === 'hover' ? 300 : 700);
        return { ok: true, text: await this.snapshot(false), title: `${action === 'rightclick' ? 'Right-clicked' : action === 'hover' ? 'Hovered over' : 'Clicked'} ${what}` };
      }
      if (action === 'type') {
        const what = await this.labelOf(ref);
        if (!(await this.mouse(ref, 'left'))) return this.notFound(args.ref);
        await this.js(`(() => { const el = document.querySelector('[data-lmx-ref="${ref}"]'); if (el && typeof el.select === 'function') el.select(); else if (el && el.isContentEditable) document.execCommand('selectAll'); })()`);
        await this.cdp(this.cur(), 'Input.insertText', { text: String(args.text ?? '') });
        return { ok: true, text: `Typed into [${ref}]. Use key with Enter to submit, or click a button.`, title: `Typed into ${what}` };
      }
      if (action === 'select') {
        const want = String(args.text ?? '').trim();
        const r = await this.js<{ ok: boolean; picked?: string; options?: string[]; custom?: boolean }>(`((ref, want) => {
          const el = document.querySelector('[data-lmx-ref="' + ref + '"]');
          if (!el) return { ok: false };
          if (el.tagName !== 'SELECT') return { ok: false, custom: true };
          const opts = Array.from(el.options);
          const w = want.toLowerCase();
          const o = opts.find((x) => x.text.trim().toLowerCase() === w) || opts.find((x) => x.value.toLowerCase() === w) || opts.find((x) => x.text.toLowerCase().includes(w));
          if (!o) return { ok: false, options: opts.slice(0, 60).map((x) => x.text.trim()) };
          el.value = o.value;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          return { ok: true, picked: o.text.trim() };
        })(${ref}, ${JSON.stringify(want)})`);
        if (r.ok) return { ok: true, text: `Chose “${r.picked}”.`, title: `Chose “${r.picked}”` };
        if (r.custom) {
          if (!(await this.mouse(ref, 'left'))) return this.notFound(args.ref);
          await this.settle(500);
          return { ok: true, text: `That is a custom dropdown, so it was clicked open. Use find with “${want}” and click the matching option.\n\n${await this.snapshot(false)}`, title: `Opened dropdown ${ref}` };
        }
        if (r.options) return { ok: false, text: `No option matches “${want}”. Options:\n${r.options.join('\n')}`, title: `No option “${want}”` };
        return this.notFound(args.ref);
      }
      if (action === 'key') {
        await this.key(String(args.text ?? 'Enter'));
        await this.settle(700);
        return { ok: true, text: await this.snapshot(false), title: `Pressed ${args.text ?? 'Enter'}` };
      }
      if (action === 'copy') {
        const text = await this.js<string | null>(`(() => { const el = ${Number.isFinite(ref) ? `document.querySelector('[data-lmx-ref="${ref}"]')` : 'null'}; const s = el ? (el.value || el.innerText || '') : String(getSelection() || ''); return s; })()`);
        if (text === null) return this.notFound(args.ref);
        clipboard.writeText(text);
        return { ok: true, text: text.slice(0, 4000) || '(nothing to copy)', title: `Copied ${text.length} characters from the page` };
      }
      if (action === 'scroll') {
        const up = /up/i.test(String(args.text ?? ''));
        await this.js(`(() => { window.scrollTo({ top: Math.max(0, scrollY ${up ? '-' : '+'} Math.round(innerHeight * 0.85)), behavior: 'instant' }); return scrollY; })()`);
        this.from = up ? Math.max(0, this.from - 2_600) : this.from + 2_600;
        await sleep(200);
        return { ok: true, text: await this.snapshot(true, '', 2_600, 10), title: up ? 'Scrolled up' : 'Scrolled down' };
      }
      if (action === 'back') {
        const wc = this.cur().view.webContents;
        if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
        await this.settle();
        return { ok: true, text: await this.snapshot(false), title: 'Went back' };
      }
      if (action === 'download') {
        if (!ctx.workspace) return { ok: false, text: 'No working folder to save into.', title: 'Download failed' };
        const done = new Promise<string | null>((resolve) => (this.lastDownload = { resolve }));
        let url = String(args.url ?? '').trim();
        if (!url && Number.isFinite(ref)) url = (await this.js<string | null>(`(() => { const el = document.querySelector('[data-lmx-ref="${ref}"]'); return el ? (el.href || el.src || null) : null; })()`)) ?? '';
        if (!url) return this.notFound(args.ref);
        if (blockedHost(url)) return { ok: false, text: 'That address is not allowed.', title: 'Blocked address' };
        this.cur().view.webContents.downloadURL(url);
        const saved = await Promise.race([done, sleep(120_000).then(() => null)]);
        this.lastDownload = null;
        if (!saved) return { ok: false, text: 'The download did not finish.', title: 'Download failed' };
        const size = fs.statSync(saved).size;
        return { ok: true, text: `Saved to ${saved} (${(size / 1024).toFixed(0)} KB).`, title: `Downloaded ${path.basename(saved)}`, path: saved };
      }
      if (action === 'upload') {
        const p = String(args.path ?? '').trim();
        const full = path.isAbsolute(p) ? p : path.join(ctx.workspace ?? '', p);
        if (!p || !fs.existsSync(full)) return { ok: false, text: `File not found: ${full}`, title: 'Upload failed' };
        const t = this.cur();
        const doc = await this.cdp(t, 'DOM.getDocument', { depth: 0 });
        const q = await this.cdp(t, 'DOM.querySelector', { nodeId: doc.root.nodeId, selector: `[data-lmx-ref="${ref}"]` });
        if (!q?.nodeId) return this.notFound(args.ref);
        await this.cdp(t, 'DOM.setFileInputFiles', { files: [full], nodeId: q.nodeId });
        await this.settle(400);
        return { ok: true, text: `Attached ${path.basename(full)}. Click the page's submit or upload button next if there is one.`, title: `Attached ${path.basename(full)}` };
      }
      if (action === 'tabs') {
        const s = this.state();
        return { ok: true, text: s.tabs.map((t, i) => `${i}${i === s.active ? ' (active)' : ''}: ${t.title} · ${t.url}`).join('\n') || '(no tabs)', title: `Checked tabs · ${s.tabs.length} open` };
      }
      if (action === 'tab' || action === 'close') {
        const i = Number(args.index ?? args.ref);
        if (!this.tabs[i]) return { ok: false, text: `There is no tab ${args.index}.`, title: 'No such tab' };
        if (action === 'tab') {
          this.switchTo(i);
          return { ok: true, text: await this.snapshot(false), title: `Switched to ${this.cur().view.webContents.getTitle() || `tab ${i}`}` };
        }
        this.closeTab(i);
        return { ok: true, text: `Closed tab ${i}.`, title: `Closed a tab` };
      }
      return { ok: false, text: `Unknown browser action "${action}".`, title: 'Unknown action' };
    } catch (e) {
      return { ok: false, text: String(e instanceof Error ? e.message : e), title: 'Browser error' };
    } finally {
      this.busy = null;
      this.emit();
    }
  }

  close(): void {
    for (const t of this.tabs) {
      try {
        if (t.view.webContents.debugger.isAttached()) t.view.webContents.debugger.detach();
      } catch {}
      t.view.webContents.close();
    }
    this.tabs = [];
    this.active = -1;
    if (this.shadow && !this.shadow.isDestroyed()) this.shadow.destroy();
    this.shadow = null;
  }
}
