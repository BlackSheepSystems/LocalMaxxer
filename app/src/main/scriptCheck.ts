import * as vm from 'node:vm';

interface Open {
  ch: string;
  line: number;
}

interface Trouble {
  line: number;
  text: string;
}

const PAIR: Record<string, string> = { ')': '(', ']': '[', '}': '{' };
const CLOSES: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
const MAX_LISTED = 12;

const indentOf = (s: string): number => s.length - s.trimStart().length;

function bracketTrouble(source: string): Trouble[] {
  const lines = source.split(/\r?\n/);
  const found: Trouble[] = [];
  const stack: Open[] = [];
  const templates: number[] = [];
  let state: 'code' | 'block' | 'template' = 'code';
  let before = '';

  const tooEarly = (ch: string, n: number, from: number): boolean => {
    if (from >= n || /^[)\]}]/.test(lines[n].trim()) || indentOf(lines[n]) <= indentOf(lines[from])) return false;
    for (let i = n + 1; i < lines.length; i++) {
      const t = lines[i].trim();
      if (!t) continue;
      if (/^[)\]}]/.test(t)) return t[0] === ch && indentOf(lines[i]) === indentOf(lines[from]);
      return indentOf(lines[i]) === indentOf(lines[n]);
    }
    return false;
  };

  const close = (ch: string, n: number): void => {
    const want = PAIR[ch];
    const top = stack[stack.length - 1];
    if (!top) {
      found.push({ line: n, text: `one "${ch}" too many, or a missing "${want}" before it` });
      return;
    }
    if (top.ch === want) {
      if (tooEarly(ch, n, top.line)) {
        found.push({ line: n, text: `one "${ch}" too many, or a missing "${want}" at the start: it closes the "${want}" from line ${top.line + 1} too early` });
        return;
      }
      if (lines[n].trim()[0] === ch && indentOf(lines[n]) < indentOf(lines[top.line])) {
        let j = stack.length - 2;
        while (j >= 0 && !(stack[j].ch === want && indentOf(lines[stack[j].line]) === indentOf(lines[n]))) j--;
        if (j >= 0) {
          found.push({ line: top.line, text: `the "${top.ch}" is never closed with "${CLOSES[top.ch]}" before line ${n + 1}` });
          stack.length = j;
          return;
        }
      }
      stack.pop();
      return;
    }
    let k = stack.length - 1;
    while (k >= 0 && stack[k].ch !== want) k--;
    if (k >= 0 && (stack[k].line === n || top.line === n)) {
      found.push({ line: top.line, text: `the "${top.ch}" is never closed with "${CLOSES[top.ch]}"` });
      stack.length = k;
      return;
    }
    found.push({ line: n, text: `one "${ch}" too many, or a missing "${want}" before it` });
  };

  for (let n = 0; n < lines.length; n++) {
    const s = lines[n];
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (state === 'block') {
        if (c === '*' && s[i + 1] === '/') {
          state = 'code';
          i++;
        }
        continue;
      }
      if (state === 'template') {
        if (c === '\\') i++;
        else if (c === '`') {
          state = 'code';
          before = '`';
        } else if (c === '$' && s[i + 1] === '{') {
          templates.push(stack.length);
          stack.push({ ch: '{', line: n });
          state = 'code';
          before = '{';
          i++;
        }
        continue;
      }
      if (c === '/' && s[i + 1] === '/') break;
      if (c === '/' && s[i + 1] === '*') {
        state = 'block';
        i++;
        continue;
      }
      if (c === '"' || c === "'") {
        let j = i + 1;
        while (j < s.length && s[j] !== c) j += s[j] === '\\' ? 2 : 1;
        if (j >= s.length) {
          found.push({ line: n, text: `the text that starts with ${c} is never closed` });
          break;
        }
        i = j;
        before = c;
        continue;
      }
      if (c === '`') {
        state = 'template';
        continue;
      }
      if (c === '/' && (!before || /[(,=:[!&|?{};+\-*%<>~^]/.test(before) || /\b(return|typeof|case|in|of)\s*$/.test(s.slice(0, i)))) {
        let j = i + 1;
        let set = false;
        while (j < s.length && (set || s[j] !== '/')) {
          if (s[j] === '\\') j++;
          else if (s[j] === '[') set = true;
          else if (s[j] === ']') set = false;
          j++;
        }
        if (j < s.length) {
          i = j;
          before = '/';
          continue;
        }
      }
      if (CLOSES[c]) stack.push({ ch: c, line: n });
      else if (PAIR[c]) {
        if (c === '}' && templates.length && stack.length - 1 === templates[templates.length - 1]) {
          templates.pop();
          stack.pop();
          state = 'template';
          continue;
        }
        close(c, n);
      }
      if (!/\s/.test(c)) before = c;
    }
  }
  if (state === 'template') found.push({ line: lines.length - 1, text: 'a text that starts with ` is never closed' });
  for (const o of stack.slice(-3)) found.push({ line: o.line, text: `the "${o.ch}" is never closed with "${CLOSES[o.ch]}"` });
  const first = new Map<number, Trouble>();
  for (const t of found) if (!first.has(t.line)) first.set(t.line, t);
  return [...first.values()].sort((a, b) => a.line - b.line);
}

export function showLine(source: string, line: number): string {
  const s = source.split(/\r?\n/)[line - 1];
  return s === undefined ? '' : `\nLine ${line}: ${s.trim().slice(0, 220)}`;
}

export function syntaxProblem(source: string): string | null {
  const script = source.replace(/^(\s*)export\s+default\s+/gm, '$1').replace(/^(\s*)export\s+(?=(const|let|var|function|async|class)\b)/gm, '$1');
  try {
    new vm.Script(`"use strict";(function () {${script}\n})`, { filename: 'script.js' });
    return null;
  } catch (e) {
    const err = e as Error;
    const at = Number(/script\.js:(\d+)/.exec(String(err.stack ?? ''))?.[1] ?? 0);
    const why = `The script did not run: ${err.name}: ${err.message}`;
    const trouble = bracketTrouble(script);
    const how = 'Change it with the edit tool, then render again. Do not check or change the script with shell commands: rendering checks it and names the line.';
    if (!trouble.length) return at ? `${why} (line ${at}).${showLine(script, at)}\n${how}` : `${why}. ${how}`;
    const listed = trouble.slice(0, MAX_LISTED);
    const more = trouble.length > listed.length ? `\n…and ${trouble.length - listed.length} more lines like these.` : '';
    const wrong = !at || trouble.some((t) => t.line + 1 === at) ? '' : trouble[0].line + 1 < at ? ` JavaScript stopped at line ${at}, but the mistake is earlier, in the brackets or quotes.` : ` JavaScript stopped at line ${at}.`;
    return `${why}.${wrong} Fix ${listed.length > 1 ? `all of these ${listed.length} lines` : 'this line'}:${listed.map((t) => `${showLine(script, t.line + 1)}\n  → ${t.text}.`).join('')}${more}\n${how}`;
  }
}
