import { h, icon } from './dom.js';
import { highlight } from './highlight.js';

export function copyButton(getText: () => string, label = 'Copy'): HTMLButtonElement {
  const text = h('span', null, label);
  const btn = h('button', { class: 'copy-btn', type: 'button', title: 'Copy to clipboard' }, icon('copy', 14), text) as HTMLButtonElement;
  let timer: number | undefined;
  btn.addEventListener('click', async (e) => {
    e.stopPropagation();
    const ok = await window.lmx.copy(getText());
    text.textContent = ok ? 'Copied' : 'Copy failed';
    btn.classList.toggle('done', ok);
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      text.textContent = label;
      btn.classList.remove('done');
    }, 1600);
  });
  return btn;
}

function inline(text: string): Node[] {
  const out: Node[] = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)\s]+\)|\*[^*\s][^*]*\*|~~[^~]+~~)/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    const i = m.index ?? 0;
    if (i > last) out.push(document.createTextNode(text.slice(last, i)));
    const tok = m[0];
    if (tok.startsWith('**')) out.push(h('strong', null, ...inline(tok.slice(2, -2))));
    else if (tok.startsWith('`')) out.push(h('code', null, tok.slice(1, -1)));
    else if (tok.startsWith('~~')) out.push(h('del', null, tok.slice(2, -2)));
    else if (tok.startsWith('[')) {
      const lm = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(tok);
      out.push(h('span', { class: 'md-link', title: lm ? lm[2] : '' }, lm ? lm[1] : tok));
    } else out.push(h('em', null, tok.slice(1, -1)));
    last = i + tok.length;
  }
  if (last < text.length) out.push(document.createTextNode(text.slice(last)));
  return out;
}

const SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

function cells(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const out: string[] = [];
  let cur = '';
  let code = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '`') code = !code;
    if (c === '\\' && s[i + 1] === '|') {
      cur += '|';
      i++;
      continue;
    }
    if (c === '|' && !code) {
      out.push(cur.trim());
      cur = '';
    } else cur += c;
  }
  out.push(cur.trim());
  return out;
}

function table(header: string, sep: string, rows: string[]): HTMLElement {
  const heads = cells(header);
  const aligns = cells(sep).map((a) => (a.startsWith(':') && a.endsWith(':') ? 'center' : a.endsWith(':') ? 'right' : 'left'));
  const cell = (tag: 'th' | 'td', text: string, k: number) => h(tag, { style: { textAlign: aligns[k] ?? 'left' } }, ...inline(text));
  const body = rows.map((r) => {
    const cs = cells(r);
    return h('tr', null, ...heads.map((_, k) => cell('td', cs[k] ?? '', k)));
  });
  return h('div', { class: 'md-table' }, h('table', null, h('thead', null, h('tr', null, ...heads.map((t, k) => cell('th', t, k)))), h('tbody', null, ...body)));
}

export function renderMarkdown(src: string): DocumentFragment {
  const frag = document.createDocumentFragment();
  const lines = src.replace(/\r\n/g, '\n').split('\n');
  let i = 0;
  let para: string[] = [];
  const flush = () => {
    if (para.length) {
      frag.appendChild(h('p', null, ...inline(para.join(' '))));
      para = [];
    }
  };
  while (i < lines.length) {
    const line = lines[i];
    if (line.startsWith('```')) {
      flush();
      const lang = line.slice(3).trim();
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i].startsWith('```')) body.push(lines[i++]);
      i++;
      const code = body.join('\n');
      frag.appendChild(
        h('div', { class: 'code-block' },
          h('div', { class: 'code-head' }, h('span', { class: 'code-lang' }, lang || 'text'), copyButton(() => code)),
          h('pre', { class: 'code', 'data-lang': lang || null }, h('code', null, highlight(code, lang))),
        ),
      );
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && SEP.test(lines[i + 1]) && lines[i + 1].includes('-')) {
      flush();
      const header = line;
      const sep = lines[i + 1];
      i += 2;
      const rows: string[] = [];
      while (i < lines.length && lines[i].trim() !== '' && lines[i].includes('|')) rows.push(lines[i++]);
      frag.appendChild(table(header, sep, rows));
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      const level = heading[1].length;
      frag.appendChild(h(level === 1 ? 'h3' : level === 2 ? 'h4' : 'h5', null, ...inline(heading[2].replace(/\s+#+\s*$/, ''))));
      i++;
      continue;
    }
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      flush();
      frag.appendChild(h('hr', null));
      i++;
      continue;
    }
    if (/^\s*>/.test(line)) {
      flush();
      const quote: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) quote.push(lines[i++].replace(/^\s*>\s?/, ''));
      const bq = h('blockquote', null);
      bq.appendChild(renderMarkdown(quote.join('\n')));
      frag.appendChild(bq);
      continue;
    }
    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      flush();
      const ordered = /^\s*\d+[.)]/.test(line);
      const list = h(ordered ? 'ol' : 'ul', null);
      while (i < lines.length && (/^\s*([-*+]|\d+[.)])\s+/.test(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && list.lastElementChild))) {
        const l = lines[i];
        if (/^\s*([-*+]|\d+[.)])\s+/.test(l)) {
          const nested = /^\s{2,}/.test(l) && list.lastElementChild;
          const item = h('li', null, ...inline(l.replace(/^\s*([-*+]|\d+[.)])\s+/, '')));
          if (nested) {
            const parent = list.lastElementChild as HTMLElement;
            let sub = parent.querySelector(':scope > ul, :scope > ol');
            if (!sub) {
              sub = h(/^\s*\d+[.)]/.test(l) ? 'ol' : 'ul', null);
              parent.appendChild(sub);
            }
            sub.appendChild(item);
          } else list.appendChild(item);
        } else (list.lastElementChild as HTMLElement).append(' ', ...inline(l.trim()));
        i++;
      }
      frag.appendChild(list);
      continue;
    }
    if (line.trim() === '') flush();
    else para.push(line);
    i++;
  }
  flush();
  return frag;
}
