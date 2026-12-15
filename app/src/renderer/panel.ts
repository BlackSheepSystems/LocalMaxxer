import { fmt, h, icon } from './dom.js';
import * as store from './store.js';

export type PanelTab = 'tasks' | 'terminal' | 'browser' | 'context';

export interface PanelTask {
  id: string;
  title: string;
  kind: 'agent' | 'shell';
  started: number;
  ended?: number;
  state: string;
  chatId?: string;
  actions?: number;
  files?: number;
  added?: number;
  removed?: number;
  exit?: number;
  msgIndex?: number;
  last?: string;
  steps?: TaskStep[];
}

export interface TaskStep {
  title: string;
  kind: string;
  status: string;
  added?: number;
  removed?: number;
  path?: string;
}

export interface TermEntry {
  key: string;
  command: string;
  output: string;
  status: string;
  footer?: string;
  task?: string;
  kind?: string;
  diff?: boolean;
}

export interface CtxInfo {
  model: string;
  loaded: boolean;
  used: number;
  total: number;
  prompt?: number;
  reused?: number;
  speed?: number;
  ram_mb: number | null;
  vram_mb: number | null;
  messages: number;
  compacted: boolean;
  canCompact: boolean;
}

export interface BrowserInfo {
  tabs: { title: string; url: string; loading: boolean }[];
  active: number;
  busy?: string | null;
}

export interface PanelDeps {
  tasks(): PanelTask[];
  terminal(): TermEntry[];
  context(): CtxInfo;
  taskOutput(id: string): string | undefined;
  fetchOutput(id: string): void;
  stopTask(t: PanelTask): void;
  openChat(id: string, msgIndex?: number): void;
  showItem(path: string): void;
  preview?(path: string): void;
  clearFinished(): void;
  compact(): void;
}

const TABS: [PanelTab, string, string][] = [
  ['tasks', 'layers', 'Tasks'],
  ['terminal', 'terminal', 'Terminal'],
  ['browser', 'globe', 'Browser'],
  ['context', 'gauge', 'Context'],
];

const ago = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
};

const gb = (mb: number | null) => (mb === null ? '—' : `${fmt(mb / 1024, 1)} GB`);

function empty(ic: string, title: string, text: string): HTMLElement {
  return h('div', { class: 'sp-empty' }, h('div', { class: 'sp-empty-ic' }, icon(ic, 22)), h('div', { class: 'sp-empty-title' }, title), h('div', { class: 'sp-empty-text' }, text));
}

function hostOf(url: string): { secure: boolean; host: string; rest: string } {
  try {
    const u = new URL(url);
    if (u.protocol === 'file:') {
      const parts = decodeURIComponent(u.pathname).split('/').filter(Boolean);
      return { secure: true, host: 'Local file', rest: ` · ${parts.slice(-2).join('/')}` };
    }
    return { secure: u.protocol === 'https:', host: u.hostname.replace(/^www\./, ''), rest: `${u.pathname === '/' ? '' : u.pathname}${u.search}` };
  } catch {
    return { secure: false, host: url, rest: '' };
  }
}

export function createPanel(deps: PanelDeps) {
  let open = false;
  let suspended = false;
  let tab: PanelTab = store.load<PanelTab>('panelTab', 'tasks');
  let width = store.load<number>('panelWidth', 460);
  let browser: BrowserInfo = { tabs: [], active: -1, busy: null };
  let followTerm = true;

  const tabsEl = h('div', { class: 'sp-tabs', role: 'tablist' });
  const closeBtn = h('button', { class: 'sp-close', type: 'button', title: 'Close panel', onclick: () => setOpen(false) }, icon('close', 15));
  const body = h('div', { class: 'sp-body' });
  const grip = h('div', { class: 'sp-grip', title: 'Drag to resize' });
  const el = h('aside', { class: 'side-panel hidden' }, grip, h('div', { class: 'sp-head' }, tabsEl, closeBtn), body);
  el.style.setProperty('--sp-w', `${width}px`);

  const bpView = h('div', { class: 'bp-view' });
  const bpTabs = h('div', { class: 'bp-tabs' });
  const bpBar = h('div', { class: 'bp-bar' });
  const bpWrap = h('div', { class: 'bp' }, bpTabs, bpBar, bpView);

  let lastBounds = '';
  function syncBounds() {
    const show = open && !suspended && tab === 'browser' && browser.tabs.length > 0 && bpView.isConnected;
    let r: { x: number; y: number; width: number; height: number } | null = null;
    if (show) {
      const b = bpView.getBoundingClientRect();
      if (b.width > 40 && b.height > 40) r = { x: Math.round(b.left), y: Math.round(b.top), width: Math.round(b.width), height: Math.round(b.height) };
    }
    const key = JSON.stringify(r);
    if (key === lastBounds) return;
    lastBounds = key;
    void window.lmx.browserBounds(r);
  }
  const ro = new ResizeObserver(() => syncBounds());
  ro.observe(bpView);
  ro.observe(el);
  window.addEventListener('resize', () => {
    syncBounds();
    window.setTimeout(syncBounds, 120);
    window.setTimeout(syncBounds, 400);
  });
  window.setInterval(() => {
    if (open && tab === 'browser') syncBounds();
  }, 500);

  grip.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    const x0 = e.clientX;
    const w0 = width;
    el.classList.add('resizing');
    const move = (ev: PointerEvent) => {
      width = Math.max(340, Math.min(Math.round(window.innerWidth * 0.62), w0 + (x0 - ev.clientX)));
      el.style.setProperty('--sp-w', `${width}px`);
      syncBounds();
    };
    const up = () => {
      el.classList.remove('resizing');
      grip.removeEventListener('pointermove', move);
      grip.removeEventListener('pointerup', up);
      store.save('panelWidth', width);
      syncBounds();
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', up);
  });

  function renderTabs() {
    const running = deps.tasks().filter((t) => t.state === 'running').length;
    const term = deps.terminal().length;
    tabsEl.replaceChildren(
      ...TABS.map(([id, ic, label]) => {
        const badge = id === 'tasks' && running ? h('span', { class: 'sp-badge live' }, String(running)) : id === 'terminal' && term ? h('span', { class: 'sp-badge' }, String(term)) : id === 'browser' && browser.busy ? h('span', { class: 'sp-dot' }) : null;
        return h('button', { class: `sp-tab ${tab === id ? 'on' : ''}`, type: 'button', role: 'tab', 'aria-selected': String(tab === id), onclick: () => setTab(id), 'data-tip': label }, icon(ic, 14), h('span', { class: 'sp-tab-label' }, label), badge);
      }),
    );
  }

  const expanded = new Set<string>();
  const KIND_IC: Record<string, string> = { read: 'file', edit: 'edit', exec: 'terminal', web: 'globe', ask: 'info', other: 'agent' };
  function renderTasks(): HTMLElement {
    const list = deps.tasks().sort((a, b) => b.started - a.started);
    if (!list.length) return empty('layers', 'No tasks yet', 'When the AI works with your files, runs commands or browses, the work shows up here. You can stop anything that is still running.');
    const running = list.filter((t) => t.state === 'running');
    const done = list.filter((t) => t.state !== 'running');
    const row = (t: PanelTask) => {
      const live = t.state === 'running';
      const meta = t.kind === 'agent'
        ? `${t.actions ?? 0} action${t.actions === 1 ? '' : 's'}${t.files ? ` · ${t.files} file${t.files === 1 ? '' : 's'}` : ''}`
        : live ? 'Running in the background' : t.state === 'stopped' ? 'Stopped' : `Exit code ${t.exit ?? '?'}`;
      const delta = t.kind === 'agent' && ((t.added ?? 0) + (t.removed ?? 0) > 0) ? h('span', { class: 'tool-delta' }, h('span', { class: 'plus' }, `+${t.added ?? 0}`), h('span', { class: 'minus' }, `−${t.removed ?? 0}`)) : null;
      const open = expanded.has(t.id);
      const stop = (e: Event) => e.stopPropagation();
      const card = h('div', { class: `sp-task ${live ? 'live' : t.state} ${open ? 'open' : ''}` },
        h('div', { class: 'sp-task-top', role: 'button', tabindex: '0', title: t.kind === 'agent' ? 'Show what the AI did' : 'Show output',
          onclick: () => {
            if (t.kind === 'shell') {
              deps.fetchOutput(t.id);
              setTab('terminal');
              return;
            }
            if (open) expanded.delete(t.id);
            else expanded.add(t.id);
            render();
          } },
          h('div', { class: 'sp-task-ic' }, live ? h('span', { class: 'spinner-sm' }) : icon(t.kind === 'agent' ? KIND_IC[['edit', 'exec', 'web', 'read', 'ask'].find((k) => t.steps?.some((s) => s.kind === k)) ?? 'other'] ?? 'agent' : 'terminal', 15)),
          h('div', { class: 'sp-task-main' },
            h('div', { class: 'sp-task-title', title: t.title }, t.title),
            t.last ? h('div', { class: 'sp-task-last', title: t.last }, t.last) : null,
            h('div', { class: 'sp-task-meta' }, h('span', null, meta), delta, live || (t.ended ?? 0) - t.started >= 1000 ? h('span', { class: 'sp-task-time' }, ago((t.ended ?? Date.now()) - t.started)) : h('span', { class: 'sp-task-time' }, new Date(t.started).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }))),
          ),
          h('div', { class: 'sp-task-acts', onclick: stop },
            t.kind === 'agent' && t.chatId ? h('button', { class: 'sp-icon-btn', type: 'button', title: 'Open this reply in the chat', onclick: () => deps.openChat(t.chatId!, t.msgIndex) }, icon('chat', 14)) : null,
            live ? h('button', { class: 'sp-stop', type: 'button', title: 'Stop', onclick: () => deps.stopTask(t) }, icon('stop', 12), h('span', null, 'Stop')) : null,
          ),
          t.kind === 'agent' ? h('span', { class: 'sp-task-chev' }, icon('chevron', 13)) : null,
        ),
        open && t.steps?.length
          ? h('div', { class: 'sp-steps' },
              ...t.steps.map((s) =>
                h('div', { class: `sp-step s-${s.status}`, title: s.title },
                  h('span', { class: 'sp-step-ic' }, s.status === 'running' || s.status === 'pending' || s.status === 'prep' ? h('span', { class: 'spinner-xs' }) : icon(KIND_IC[s.kind] ?? 'agent', 13)),
                  h('span', { class: 'sp-step-title' }, s.title),
                  (s.added ?? 0) + (s.removed ?? 0) > 0 ? h('span', { class: 'tool-delta' }, h('span', { class: 'plus' }, `+${s.added ?? 0}`), h('span', { class: 'minus' }, `−${s.removed ?? 0}`)) : null,
                  s.path && /\.html?$/i.test(s.path) ? h('button', { class: 'sp-icon-btn sm', type: 'button', title: 'Preview in the browser tab', onclick: () => void window.lmx.browserNav('preview', s.path!).then(() => setTab('browser')) }, icon('globe', 12)) : null,
                  s.path ? h('button', { class: 'sp-icon-btn sm', type: 'button', title: 'Show in folder', onclick: () => deps.showItem(s.path!) }, icon('folder', 12)) : null,
                  s.status === 'error' || s.status === 'denied' ? h('span', { class: 'sp-step-bad' }, icon('close', 11)) : null,
                ),
              ),
            )
          : null,
      );
      return card;
    };
    return h('div', { class: 'sp-scroll' },
      running.length ? h('div', { class: 'sp-section' }, h('div', { class: 'sp-label' }, `Running · ${running.length}`), ...running.map(row)) : null,
      done.length ? h('div', { class: 'sp-section' }, h('div', { class: 'sp-label' }, h('span', null, `Finished · ${done.length}`), h('button', { class: 'link-btn', type: 'button', onclick: () => deps.clearFinished() }, 'Clear')), ...done.map(row)) : null,
    );
  }

  const termScroll = h('div', { class: 'term-scroll' });
  const termWrap = h('div', { class: 'term' }, termScroll);
  termScroll.addEventListener('scroll', () => {
    followTerm = termScroll.scrollHeight - termScroll.scrollTop - termScroll.clientHeight < 40;
  });
  function renderTerminal(): HTMLElement {
    const list = deps.terminal();
    if (!list.length) return empty('terminal', 'Nothing here yet', 'Everything the AI does in this chat shows up here like a terminal log: commands with their output, files it reads and writes, and pages it opens.');
    const out = (e: TermEntry) => {
      if (!e.diff) return h('pre', { class: 'term-out' }, e.output);
      const pre = h('pre', { class: 'term-out' });
      for (const line of e.output.split('\n')) pre.append(h('span', { class: line.startsWith('+') ? 'tl add' : line.startsWith('-') ? 'tl del' : 'tl' }, line || ' '), '\n');
      return pre;
    };
    termScroll.replaceChildren(
      ...list.map((e) => {
        const live = e.status === 'running' || e.status === 'pending';
        return h('div', { class: `term-entry ${e.status} k-${e.kind ?? 'exec'}` },
          h('div', { class: 'term-cmd' },
            h('span', { class: 'term-prompt' }, e.kind && e.kind !== 'exec' ? '›' : '❯'),
            h('span', { class: 'term-text' }, e.command),
            live ? h('span', { class: 'spinner-sm' }) : null,
            e.task && live ? h('button', { class: 'term-stop', type: 'button', title: 'Stop this command', onclick: () => deps.stopTask({ id: e.task!, title: e.command, kind: 'shell', started: 0, state: 'running' }) }, icon('stop', 11)) : null,
          ),
          e.output ? out(e) : e.status === 'ask' ? h('div', { class: 'term-note' }, 'Waiting for your OK in the chat…') : e.status === 'denied' ? h('div', { class: 'term-note' }, 'You declined this command.') : null,
          e.footer ? h('div', { class: 'term-foot' }, e.footer) : null,
        );
      }),
    );
    if (followTerm) requestAnimationFrame(() => (termScroll.scrollTop = termScroll.scrollHeight));
    return termWrap;
  }

  function renderBrowser(): HTMLElement {
    const cur = browser.tabs[browser.active];
    bpTabs.replaceChildren(
      ...browser.tabs.map((t, i) =>
        h('div', { class: `bp-tab ${i === browser.active ? 'on' : ''}`, title: `${t.title}\n${t.url}`, onclick: () => void window.lmx.browserNav('switch', i) },
          t.loading ? h('span', { class: 'spinner-xs' }) : icon('globe', 12),
          h('span', { class: 'bp-tab-title' }, t.title || hostOf(t.url).host || 'New tab'),
          h('button', { class: 'bp-tab-x', type: 'button', title: 'Close tab', onclick: (e: Event) => { e.stopPropagation(); void window.lmx.browserNav('close', i); } }, icon('close', 11)),
        ),
      ),
    );
    bpTabs.append(h('button', { class: 'bp-newtab', type: 'button', title: 'New tab', onclick: () => void window.lmx.browserNav('newtab') }, icon('plus', 13)));
    bpTabs.classList.toggle('hidden', browser.tabs.length < 1);
    if (editingUrl) return bpWrap;
    const u = cur ? hostOf(cur.url) : null;
    const status = browser.busy
      ? h('span', { class: 'bp-status live' }, h('span', { class: 'sp-dot' }), `AI is ${browser.busy}`)
      : cur ? h('span', { class: 'bp-status', title: 'Click into the page to use it yourself, for example to sign in' }, 'You can take over') : h('span');
    bpBar.replaceChildren(
      h('button', { class: 'sp-icon-btn', type: 'button', title: 'Back', disabled: !cur, onclick: () => void window.lmx.browserNav('back') }, h('span', { class: 'mirror-x' }, icon('arrowRight', 14))),
      h('button', { class: 'sp-icon-btn', type: 'button', title: 'Forward', disabled: !cur, onclick: () => void window.lmx.browserNav('forward') }, icon('arrowRight', 14)),
      h('button', { class: 'sp-icon-btn', type: 'button', title: 'Reload', disabled: !cur, onclick: () => void window.lmx.browserNav('reload') }, icon('refresh', 14)),
      urlPill(cur?.url ?? '', u),
      status,
    );
    bpView.replaceChildren(...(browser.tabs.length ? [] : [empty('globe', 'Nothing open yet', 'When the AI uses the web, the page shows up here live. Click into it any time to take over, for example to sign in or finish a check.')]));
    return bpWrap;
  }

  let editingUrl = false;
  function urlPill(url: string, u: { secure: boolean; host: string; rest: string } | null): HTMLElement {
    const pill = h('div', { class: 'bp-url', title: url ? `${url}\nClick to type an address or search` : 'Type an address or search', role: 'button', tabindex: '0' },
      u ? h('span', { class: `bp-lock ${u.secure ? 'ok' : ''}` }, icon(u.secure ? 'check' : 'info', 11)) : icon('search', 12),
      u ? h('span', { class: 'bp-host' }, u.host) : h('span', { class: 'bp-host muted' }, 'Search or type an address'),
      u?.rest ? h('span', { class: 'bp-rest' }, u.rest) : null,
    );
    const edit = () => {
      editingUrl = true;
      const input = h('input', { class: 'bp-url-input', type: 'text', spellcheck: 'false', value: url, placeholder: 'Search or type an address' }) as HTMLInputElement;
      const done = (go: boolean) => {
        if (!editingUrl) return;
        editingUrl = false;
        if (go && input.value.trim()) void window.lmx.browserNav('go', input.value.trim());
        render();
      };
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') done(true);
        if (e.key === 'Escape') done(false);
      });
      input.addEventListener('blur', () => done(false));
      pill.replaceWith(h('div', { class: 'bp-url editing' }, icon('search', 12), input));
      input.focus();
      input.select();
    };
    pill.addEventListener('click', edit);
    pill.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') edit();
    });
    return pill;
  }

  function ring(frac: number, size: number, stroke: number): SVGElement {
    const r = (size - stroke) / 2;
    const c = 2 * Math.PI * r;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', `0 0 ${size} ${size}`);
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('class', `ctx-ring ${frac >= 0.95 ? 'full' : frac >= 0.8 ? 'warn' : ''}`);
    svg.innerHTML = `<circle cx="${size / 2}" cy="${size / 2}" r="${r}" class="ring-bg" stroke-width="${stroke}"/><circle cx="${size / 2}" cy="${size / 2}" r="${r}" class="ring-fg" stroke-width="${stroke}" stroke-dasharray="${(Math.max(0.002, frac) * c).toFixed(2)} ${c.toFixed(2)}" transform="rotate(-90 ${size / 2} ${size / 2})"/>`;
    return svg;
  }

  function renderContext(): HTMLElement {
    const c = deps.context();
    const frac = c.total ? Math.min(1, c.used / c.total) : 0;
    const k = (n: number) => (n >= 1000 ? `${fmt(n / 1000, n >= 100_000 ? 0 : 1)}K` : String(n));
    const reuse = c.prompt ? Math.round((100 * (c.reused ?? 0)) / c.prompt) : null;
    const stat = (label: string, value: string, sub?: string) => h('div', { class: 'cx-stat' }, h('div', { class: 'cx-stat-label' }, label), h('div', { class: 'cx-stat-val' }, value), sub ? h('div', { class: 'cx-stat-sub' }, sub) : null);
    return h('div', { class: 'sp-scroll cx' },
      h('div', { class: 'cx-hero' },
        h('div', { class: 'cx-ring-wrap' }, ring(frac, 112, 9), h('div', { class: 'cx-ring-mid' }, h('div', { class: 'cx-pct' }, `${fmt(frac * 100)}%`), h('div', { class: 'cx-pct-sub' }, 'used'))),
        h('div', { class: 'cx-hero-text' },
          h('div', { class: 'cx-big' }, `${k(c.used)} of ${k(c.total)} tokens`),
          h('div', { class: 'cx-small' }, c.compacted && !c.used ? 'This chat was compacted. The summary carries over.' : `${fmt(Math.max(0, c.total - c.used))} tokens free for this chat`),
        ),
      ),
      h('div', { class: 'cx-grid' },
        stat('Model', c.model, c.loaded ? 'Loaded' : 'Loads on your next message'),
        stat('Prompt cache', reuse === null ? '—' : `${reuse}%`, reuse === null ? 'After the next reply' : `${fmt(c.reused ?? 0)} of ${fmt(c.prompt ?? 0)} tokens reused`),
        stat('Speed', c.speed ? `${fmt(c.speed, 1)} tok/s` : '—', 'Last reply'),
        stat('Messages', String(c.messages), c.compacted ? 'Older ones compacted' : 'In this chat'),
        stat('RAM in use', gb(c.ram_mb)),
        stat('VRAM in use', gb(c.vram_mb)),
      ),
      h('div', { class: 'cx-compact' },
        h('div', { class: 'cx-compact-text' }, h('div', { class: 'cx-compact-title' }, 'Compact this chat'), h('div', { class: 'cx-small' }, 'Older messages become a short summary, so long chats keep going fast with room to spare.')),
        h('button', { class: 'btn btn-sm btn-ghost', type: 'button', disabled: !c.canCompact, onclick: () => deps.compact() }, icon('compress', 14), 'Compact'),
      ),
    );
  }

  function render() {
    if (!open) return;
    renderTabs();
    const keep = [...body.querySelectorAll('.sp-scroll, .term-scroll')].map((n) => (n as HTMLElement).scrollTop);
    const view = tab === 'tasks' ? renderTasks() : tab === 'terminal' ? renderTerminal() : tab === 'browser' ? renderBrowser() : renderContext();
    if (body.firstChild !== view) {
      body.replaceChildren(view);
      if (tab !== 'terminal') [...body.querySelectorAll('.sp-scroll')].forEach((n, i) => ((n as HTMLElement).scrollTop = keep[i] ?? 0));
    }
    syncBounds();
  }

  function setTab(t: PanelTab) {
    tab = t;
    store.save('panelTab', t);
    followTerm = true;
    render();
  }

  function setOpen(v: boolean, t?: PanelTab) {
    open = v;
    if (t) {
      tab = t;
      store.save('panelTab', t);
    }
    el.classList.toggle('hidden', !open);
    store.save('panelOpen', open);
    onToggle?.(open);
    render();
    syncBounds();
  }

  let onToggle: ((open: boolean) => void) | null = null;

  return {
    el,
    get open() {
      return open;
    },
    get tab() {
      return tab;
    },
    show: (t?: PanelTab) => setOpen(true, t),
    hide: () => setOpen(false),
    toggle: (t?: PanelTab) => setOpen(!open, t),
    onToggle: (f: (open: boolean) => void) => (onToggle = f),
    suspend(v: boolean) {
      suspended = v;
      el.classList.toggle('suspended', v);
      syncBounds();
    },
    render,
    renderIf(t: PanelTab | PanelTab[]) {
      if (open && (Array.isArray(t) ? t.includes(tab) : t === tab)) render();
      else if (open) renderTabs();
    },
    browser(s: BrowserInfo) {
      browser = { ...browser, ...s };
      if (open) {
        renderTabs();
        if (tab === 'browser') render();
      }
    },
    wasOpen: () => store.load<boolean>('panelOpen', false),
  };
}

export type Panel = ReturnType<typeof createPanel>;
