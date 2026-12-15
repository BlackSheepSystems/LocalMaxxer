import { h, icon } from './dom.js';
import { copyButton } from './markdown.js';

export type StepStatus = 'prep' | 'pending' | 'ask' | 'running' | 'done' | 'error' | 'denied' | 'question';

export interface Step {
  t: 'text' | 'tool';
  turn: number;
  text?: string;
  call?: string;
  name?: string;
  kind?: string;
  label?: string;
  args?: Record<string, string>;
  status?: StepStatus;
  preview?: string;
  title?: string;
  detail?: string;
  model?: string;
  path?: string;
  added?: number;
  removed?: number;
  ms?: number;
  question?: string;
  answer?: string;
  chars?: number;
  live?: string;
}

export interface ToolHandlers {
  decide(step: Step, allow: boolean, always: boolean): void;
  answer(step: Step, text: string): void;
  showItem(path: string): void;
  showBrowser(): void;
  preview?(path: string): void;
}

const KIND_ICON: Record<string, string> = { read: 'file', edit: 'edit', exec: 'terminal', web: 'globe', ask: 'info', other: 'agent' };

export function summary(s: Step): string {
  if (s.title) return s.title;
  const a = s.args ?? {};
  if (s.name === 'browser') {
    const verb: Record<string, string> = { search: 'Searching for', open: 'Opening', newtab: 'Opening', read: 'Reading the page', click: 'Clicking element', type: 'Typing into element', key: 'Pressing', scroll: 'Scrolling', back: 'Going back', tabs: 'Checking tabs', tab: 'Switching to tab', close: 'Closing tab' };
    const obj = a.query ?? a.url ?? (a.action === 'key' ? a.text : a.ref ?? a.index) ?? '';
    return `${verb[a.action ?? ''] ?? 'Browsing'}${obj ? ` ${obj}` : ''}`;
  }
  const pick = a.path ?? a.command ?? a.query ?? a.text ?? a.name ?? a.url ?? a.pattern ?? a.task ?? a.task_id ?? a.question ?? '';
  const short = pick.split('\n')[0];
  return `${s.label ?? s.name ?? 'Tool'}${short ? ` · ${short.length > 90 ? short.slice(0, 90) + '…' : short}` : ''}`;
}

function detailEl(text: string, diff: boolean): HTMLElement {
  const pre = h('pre', { class: 'tool-pre' });
  for (const line of text.split('\n')) {
    const cls = diff && line.startsWith('+') ? 'ln add' : diff && line.startsWith('-') ? 'ln del' : line.startsWith('$ ') ? 'ln cmd' : 'ln';
    pre.append(h('span', { class: cls }, line || ' '), '\n');
  }
  return pre;
}

const openRows = new WeakSet<Step>();

function liveText(raw: string): string {
  const k = raw.lastIndexOf('<parameter=content>');
  let t = k >= 0 ? raw.slice(k + 19).replace(/^\n/, '') : raw.replace(/<function=[^>]*>\n?/, '').replace(/<parameter=([^>]*)>\n?/g, '$1: ').replace(/<\/parameter>\n?/g, '\n');
  const end = t.indexOf('</parameter>');
  if (end >= 0) t = t.slice(0, end);
  return t.replace(/<\/?[a-z_]*$/, '');
}

export function toolRow(s: Step, on: ToolHandlers): HTMLElement {
  const busy = s.status === 'prep' || s.status === 'running' || s.status === 'pending';
  const stateIcon = busy ? h('span', { class: 'spinner-sm' }) : s.status === 'done' ? icon('check', 14) : s.status === 'ask' || s.status === 'question' ? icon('info', 14) : icon('close', 14);
  const isEdit = s.kind === 'edit';
  const delta = isEdit && (s.added || s.removed) ? h('span', { class: 'tool-delta' }, h('span', { class: 'plus' }, `+${s.added ?? 0}`), h('span', { class: 'minus' }, `−${s.removed ?? 0}`)) : null;
  const head = h('button', { class: 'tool-head', type: 'button' },
    h('span', { class: 'tool-icon' }, icon(KIND_ICON[s.kind ?? 'other'] ?? 'agent', 15)),
    h('span', { class: 'tool-title' }, s.status === 'prep' ? `Preparing ${s.name ? (s.label ?? s.name) : 'an action'}…${s.chars ? ` ${Math.round(s.chars / 4)} tokens` : ''}` : summary(s)),
    delta,
    s.ms !== undefined && s.status === 'done' && s.ms > 1500 ? h('span', { class: 'tool-ms' }, `${(s.ms / 1000).toFixed(1)}s`) : null,
    h('span', { class: `tool-state ${s.status}` }, stateIcon),
    h('span', { class: 'think-chev' }, icon('chevron', 13)),
  );
  const content = s.status === 'prep' ? liveText(s.live ?? '') : s.status === 'ask' ? s.preview ?? '' : s.detail ?? '';
  const body = h('div', { class: 'tool-body' },
    content ? detailEl(content, isEdit || (s.status === 'ask' && isEdit)) : s.status === 'denied' ? h('div', { class: 'tool-note' }, 'You declined this action.') : h('div', { class: 'tool-note' }, s.status === 'done' ? 'No output.' : 'Working…'),
    h('div', { class: 'tool-foot' },
      content ? copyButton(() => content) : null,
      s.path && /\.html?$/i.test(s.path) && on.preview ? h('button', { class: 'copy-btn', type: 'button', onclick: () => on.preview!(s.path!) }, icon('globe', 14), h('span', null, 'Preview')) : null,
      s.path ? h('button', { class: 'copy-btn', type: 'button', onclick: () => on.showItem(s.path!) }, icon('folder', 14), h('span', null, 'Show in folder')) : null,
      s.kind === 'web' ? h('button', { class: 'copy-btn', type: 'button', onclick: () => on.showBrowser() }, icon('globe', 14), h('span', null, 'Show browser')) : null,
    ),
  );
  const open = openRows.has(s) || s.status === 'ask' || s.status === 'question' || (s.status === 'error' && !!s.detail);
  const row = h('div', { class: `tool-row k-${s.kind ?? 'other'} s-${s.status ?? 'pending'} ${open ? 'open' : ''}` }, head, body);
  head.addEventListener('click', () => {
    const now = row.classList.toggle('open');
    if (now) openRows.add(s);
    else openRows.delete(s);
  });
  if (open && s.status === 'prep') {
    requestAnimationFrame(() => {
      const pre = body.querySelector('.tool-pre');
      if (pre) pre.scrollTop = pre.scrollHeight;
    });
  }
  if (s.status === 'ask') {
    const act = s.args?.action;
    const what = s.kind === 'exec' ? 'run this command' : s.kind === 'edit' ? (s.name === 'write' || s.name === 'write_file' ? 'write this file' : 'make this edit') : s.kind === 'web' ? (act === 'type' ? 'type this into the page' : act === 'click' ? 'click this on the page' : 'press this key on the page') : 'do this';
    row.append(
      h('div', { class: 'tool-ask' },
        h('span', { class: 'ask-text' }, `Allow the AI to ${what}?`),
        h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: () => on.decide(s, false, false) }, 'Deny'),
        h('button', { class: 'btn btn-sm btn-ghost', type: 'button', title: 'Allow this kind of action for the rest of this chat', onclick: () => on.decide(s, true, true) }, 'Allow for this chat'),
        h('button', { class: 'btn btn-sm btn-primary', type: 'button', onclick: () => on.decide(s, true, false) }, 'Allow'),
      ),
    );
  }
  if (s.status === 'question') {
    const input = h('input', { class: 'ask-input', type: 'text', placeholder: 'Type your answer…' }) as HTMLInputElement;
    const sendIt = () => {
      const v = input.value.trim();
      if (v) on.answer(s, v);
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') sendIt();
    });
    row.append(h('div', { class: 'tool-ask question' }, h('div', { class: 'ask-q' }, s.question ?? ''), h('div', { class: 'ask-line' }, input, h('button', { class: 'btn btn-sm btn-primary', type: 'button', onclick: sendIt }, 'Send'))));
    setTimeout(() => input.focus(), 0);
  }
  return row;
}

const hostOf = (u?: string): string => {
  if (!u) return '';
  try {
    return new URL(/^https?:/i.test(u) ? u : `https://${u}`).hostname.replace(/^www\./, '');
  } catch {
    return u;
  }
};
const fileOf = (p?: string): string => (p ?? '').split(/[\\/]/).filter(Boolean).pop() ?? '';
const actionOf = (s: Step): string => s.args?.action ?? (s.name === 'web_search' ? 'search' : s.name === 'web_fetch' ? 'open' : '');

export function groupTitle(ss: Step[]): string {
  const parts: string[] = [];
  const web = ss.filter((s) => s.kind === 'web');
  if (web.length) {
    const searches = web.filter((s) => actionOf(s) === 'search').map((s) => s.args?.query ?? s.args?.text ?? '');
    const hosts = [...new Set(web.filter((s) => ['open', 'newtab'].includes(actionOf(s))).map((s) => hostOf(s.args?.url)).filter(Boolean))];
    if (searches.length) parts.push(`searched the web for “${searches[0]}”${searches.length > 1 ? ` and ${searches.length - 1} more` : ''}`);
    if (hosts.length) parts.push(`opened ${hosts[0]}${hosts.length > 1 ? ` and ${hosts.length - 1} more site${hosts.length > 2 ? 's' : ''}` : ''} in browser`);
    if (!parts.length) parts.push('used the browser');
  }
  const edits = ss.filter((s) => s.kind === 'edit');
  if (edits.length) {
    const files = [...new Set(edits.map((s) => fileOf(s.args?.path)))].filter(Boolean);
    const created = edits.every((s) => /^Created/.test(s.title ?? ''));
    parts.push(`${created ? 'created' : 'edited'} ${files.length === 1 ? files[0] : `${files.length} files`}`);
  }
  const reads = ss.filter((s) => s.kind === 'read');
  if (reads.length) {
    const files = [...new Set(reads.map((s) => fileOf(s.args?.path)))].filter(Boolean);
    parts.push(files.length === 1 && reads.length === 1 ? `read ${files[0]}` : reads.every((s) => s.name === 'find' || s.name === 'grep' || s.name === 'search_files') ? 'searched your files' : `looked through ${reads.length} files`);
  }
  const exec = ss.filter((s) => s.kind === 'exec');
  if (exec.length) parts.push(exec.length === 1 ? 'ran a command' : `ran ${exec.length} commands`);
  const ask = ss.filter((s) => s.kind === 'ask');
  if (ask.length) parts.push('asked you a question');
  const t = parts.slice(0, 3).join(', ');
  return t.charAt(0).toUpperCase() + t.slice(1);
}

export function toolGroup(ss: Step[], on: ToolHandlers, openSet: Set<string>): HTMLElement {
  const key = ss[0].call ?? String(ss[0].turn);
  const busy = ss.some((s) => s.status === 'prep' || s.status === 'running' || s.status === 'pending');
  const needs = ss.some((s) => s.status === 'ask' || s.status === 'question');
  const bad = ss.some((s) => s.status === 'error' || s.status === 'denied');
  const last = ss[ss.length - 1];
  const kinds = ss.map((s) => s.kind ?? 'other');
  const main = ['edit', 'exec', 'web', 'read', 'ask'].find((k) => kinds.includes(k)) ?? 'other';
  const added = ss.reduce((n, s) => n + (s.kind === 'edit' ? s.added ?? 0 : 0), 0);
  const removed = ss.reduce((n, s) => n + (s.kind === 'edit' ? s.removed ?? 0 : 0), 0);
  const title = busy ? `${summary(last).replace(/…$/, '')}…` : groupTitle(ss);
  const head = h('button', { class: 'tool-head tg-head', type: 'button' },
    h('span', { class: 'tool-icon' }, icon(KIND_ICON[main] ?? 'agent', 15)),
    h('span', { class: 'tool-title' }, title),
    added + removed > 0 ? h('span', { class: 'tool-delta' }, h('span', { class: 'plus' }, `+${added}`), h('span', { class: 'minus' }, `−${removed}`)) : null,
    h('span', { class: 'tg-count' }, `${ss.length} steps`),
    h('span', { class: `tool-state ${busy ? 'running' : needs ? 'ask' : bad ? 'error' : 'done'}` }, busy ? h('span', { class: 'spinner-sm' }) : needs ? icon('info', 14) : bad ? icon('alert', 14) : icon('check', 14)),
    h('span', { class: 'think-chev' }, icon('chevron', 13)),
  );
  const open = needs || openSet.has(key);
  const box = h('div', { class: `tool-group ${open ? 'open' : ''}` }, head, h('div', { class: 'tg-body' }, ...ss.map((s) => toolRow(s, on))));
  head.addEventListener('click', () => {
    const now = !box.classList.contains('open');
    box.classList.toggle('open', now);
    if (now) openSet.add(key);
    else openSet.delete(key);
  });
  return box;
}

export interface EngineMsg {
  role: string;
  content: string;
  reasoning?: string;
  tool_calls?: { name: string; args: Record<string, string> }[];
  images?: string[];
}

export function agentHistory(steps: Step[], finalText: string): EngineMsg[] {
  const out: EngineMsg[] = [];
  const turns = Array.from(new Set(steps.map((s) => s.turn))).sort((a, b) => a - b);
  for (const t of turns) {
    const ss = steps.filter((s) => s.turn === t);
    const text = ss.filter((s) => s.t === 'text').map((s) => s.text ?? '').join('').trim();
    const calls = ss.filter((s) => s.t === 'tool' && s.status !== 'prep' && s.name);
    out.push({ role: 'assistant', content: text, tool_calls: calls.length ? calls.map((c) => ({ name: c.name!, args: c.args ?? {} })) : undefined });
    for (const c of calls) out.push({ role: 'tool', content: c.model ?? c.title ?? '' });
  }
  if (!out.length) out.push({ role: 'assistant', content: finalText });
  return out;
}
