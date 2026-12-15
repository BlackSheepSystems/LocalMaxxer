type Family = 'c' | 'py' | 'sh' | 'ps' | 'sql' | 'html' | 'css' | 'json' | 'yaml' | 'plain';

const ALIASES: Record<string, Family> = {
  js: 'c', javascript: 'c', jsx: 'c', ts: 'c', typescript: 'c', tsx: 'c', mjs: 'c', cjs: 'c',
  java: 'c', c: 'c', h: 'c', cpp: 'c', 'c++': 'c', cc: 'c', hpp: 'c', cs: 'c', csharp: 'c', go: 'c', golang: 'c',
  rust: 'c', rs: 'c', kotlin: 'c', kt: 'c', swift: 'c', php: 'c', dart: 'c', scala: 'c', zig: 'c', glsl: 'c', hlsl: 'c', wgsl: 'c',
  python: 'py', py: 'py', python3: 'py',
  bash: 'sh', sh: 'sh', shell: 'sh', zsh: 'sh', console: 'sh', terminal: 'sh',
  powershell: 'ps', ps1: 'ps', pwsh: 'ps', ps: 'ps', bat: 'ps', cmd: 'ps', batch: 'ps',
  sql: 'sql', mysql: 'sql', postgres: 'sql', postgresql: 'sql', sqlite: 'sql',
  html: 'html', xml: 'html', svg: 'html', vue: 'html', svelte: 'html', xaml: 'html',
  css: 'css', scss: 'css', sass: 'css', less: 'css',
  json: 'json', jsonc: 'json', json5: 'json',
  yaml: 'yaml', yml: 'yaml', toml: 'yaml', ini: 'yaml', env: 'yaml', dotenv: 'yaml',
};

const C_KW = 'abstract as async await break case catch class const continue crate debugger def default defer delete do dyn else enum export extends extern false final finally fn for foreach from func function get go goto if impl implements import in instanceof interface internal is let loop match mod move mut namespace new nil null of override package private protected pub public readonly ref return self Self set sizeof static struct super switch this throw throws trait true try type typeof union unsafe use using var virtual void volatile where while with yield';
const C_TYPES = 'bool boolean byte char double f32 f64 float i8 i16 i32 i64 i128 int isize long number object short str string String u8 u16 u32 u64 u128 uint usize Vec Option Result Some None Ok Err any unknown never undefined';
const PY_KW = 'and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return True try while with yield match case self print len range';
const SH_KW = 'if then else elif fi for while until do done case esac in function return exit export local readonly echo cd ls cp mv rm mkdir sudo source set unset shift break continue true false';
const PS_KW = 'begin break catch class continue data do dynamicparam else elseif end exit filter finally for foreach from function if in param process return switch throw trap try until using var while true false null';
const SQL_KW = 'select from where insert into values update set delete create table drop alter add column index primary key foreign references join left right inner outer full on group by order having limit offset as and or not null is in like between distinct union all case when then else end exists default unique view returning with';

function words(list: string, ci = false): RegExp {
  return new RegExp(`^(?:${list.split(' ').join('|')})$`, ci ? 'i' : '');
}

const C_KW_RE = words(C_KW);
const C_TYPE_RE = words(C_TYPES);
const PY_KW_RE = words(PY_KW);
const SH_KW_RE = words(SH_KW);
const PS_KW_RE = words(PS_KW, true);
const SQL_KW_RE = words(SQL_KW, true);

interface Spec {
  re: RegExp;
  classify: (groups: Record<string, string | undefined>, text: string, next: string) => string | null;
}

function ident(kw: RegExp, types: RegExp | null, text: string, next: string): string | null {
  if (kw.test(text)) return /^(true|false|null|nil|None|True|False|undefined)$/.test(text) ? 'lit' : 'kw';
  if (types && types.test(text)) return 'type';
  if (next === '(') return 'fn';
  if (/^[A-Z][A-Za-z0-9_]*$/.test(text) && text.length > 1) return 'type';
  return null;
}

const SPECS: Record<Family, Spec> = {
  c: {
    re: /(?<com>\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|(?<str>`(?:\\[\s\S]|[^`\\])*`?|"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n]){0,8}'?)|(?<num>\b(?:0x[\da-fA-F_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)[a-zA-Z0-9]*\b)|(?<attr>#\[[^\]\n]*\]|@[A-Za-z_]\w*)|(?<id>[A-Za-z_$][\w$]*!?)/g,
    classify: (g, t, next) => {
      if (g.com) return 'com';
      if (g.str) return 'str';
      if (g.num) return 'num';
      if (g.attr) return 'attr';
      if (t.endsWith('!')) return 'fn';
      return ident(C_KW_RE, C_TYPE_RE, t, next);
    },
  },
  py: {
    re: /(?<com>#[^\n]*)|(?<str>(?:[rbfuRBFU]{1,2})?(?:"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)|"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?))|(?<num>\b\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?j?\b)|(?<attr>@[A-Za-z_][\w.]*)|(?<id>[A-Za-z_]\w*)/g,
    classify: (g, t, next) => (g.com ? 'com' : g.str ? 'str' : g.num ? 'num' : g.attr ? 'attr' : ident(PY_KW_RE, null, t, next)),
  },
  sh: {
    re: /(?<com>(?:^|(?<=\s))#[^\n]*)|(?<str>"(?:\\.|[^"\\])*"?|'[^']*'?)|(?<var>\$\{[^}\n]*\}|\$[A-Za-z_]\w*|\$[0-9@#?*$!])|(?<flag>(?<=\s)--?[A-Za-z][\w-]*)|(?<num>\b\d+\b)|(?<id>[A-Za-z_][\w.-]*)/gm,
    classify: (g, t) => (g.com ? 'com' : g.str ? 'str' : g.var ? 'var' : g.flag ? 'attr' : g.num ? 'num' : SH_KW_RE.test(t) ? 'kw' : null),
  },
  ps: {
    re: /(?<com>#[^\n]*|<#[\s\S]*?(?:#>|$)|(?:^|(?<=\s))(?:REM|::)[^\n]*)|(?<str>"(?:`.|[^"`])*"?|'[^']*'?)|(?<var>\$[A-Za-z_][\w:]*|%[A-Za-z_]\w*%)|(?<flag>(?<=\s)-[A-Za-z][\w]*)|(?<num>\b\d+(?:\.\d+)?\b)|(?<id>[A-Za-z_][\w-]*)/gm,
    classify: (g, t) => {
      if (g.com) return 'com';
      if (g.str) return 'str';
      if (g.var) return 'var';
      if (g.flag) return 'attr';
      if (g.num) return 'num';
      if (PS_KW_RE.test(t)) return 'kw';
      if (/^[A-Z][a-z]+-[A-Z][A-Za-z]+$/.test(t)) return 'fn';
      return null;
    },
  },
  sql: {
    re: /(?<com>--[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|(?<str>'(?:''|[^'])*'?|"[^"\n]*"?)|(?<num>\b\d+(?:\.\d+)?\b)|(?<id>[A-Za-z_]\w*)/g,
    classify: (g, t, next) => (g.com ? 'com' : g.str ? 'str' : g.num ? 'num' : SQL_KW_RE.test(t) ? 'kw' : next === '(' ? 'fn' : null),
  },
  html: {
    re: /(?<com><!--[\s\S]*?(?:-->|$))|(?<tag><\/?[A-Za-z][\w:-]*|\/?>)|(?<str>"[^"]*"?|'[^']*'?)|(?<attr>\b[A-Za-z_:][\w:.-]*(?==))/g,
    classify: (g) => (g.com ? 'com' : g.tag ? 'kw' : g.str ? 'str' : g.attr ? 'attr' : null),
  },
  css: {
    re: /(?<com>\/\*[\s\S]*?(?:\*\/|$))|(?<str>"[^"\n]*"?|'[^'\n]*'?)|(?<attr>[A-Za-z-]+(?=\s*:[^:]))|(?<num>#[\da-fA-F]{3,8}\b|-?\d*\.?\d+(?:px|em|rem|%|vh|vw|s|ms|deg|fr)?)|(?<id>@[A-Za-z-]+|[.#][A-Za-z_][\w-]*|[A-Za-z_][\w-]*)/g,
    classify: (g, t, next) => (g.com ? 'com' : g.str ? 'str' : g.attr ? 'attr' : g.num ? 'num' : t.startsWith('@') ? 'kw' : t.startsWith('.') || t.startsWith('#') ? 'type' : next === '(' ? 'fn' : null),
  },
  json: {
    re: /(?<key>"(?:\\.|[^"\\])*"(?=\s*:))|(?<str>"(?:\\.|[^"\\])*"?)|(?<num>-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)|(?<lit>\btrue\b|\bfalse\b|\bnull\b)|(?<com>\/\/[^\n]*)/g,
    classify: (g) => (g.key ? 'attr' : g.str ? 'str' : g.num ? 'num' : g.lit ? 'lit' : g.com ? 'com' : null),
  },
  yaml: {
    re: /(?<com>(?:^|(?<=\s))[#;][^\n]*)|(?<key>^[ \t-]*[A-Za-z_][\w.-]*(?=\s*[:=]))|(?<sec>^\s*\[[^\]\n]+\])|(?<str>"(?:\\.|[^"\\\n])*"?|'[^'\n]*'?)|(?<num>\b\d+(?:\.\d+)?\b)|(?<lit>\btrue\b|\bfalse\b|\bnull\b|\byes\b|\bno\b)/gm,
    classify: (g) => (g.com ? 'com' : g.key ? 'attr' : g.sec ? 'kw' : g.str ? 'str' : g.num ? 'num' : g.lit ? 'lit' : null),
  },
  plain: {
    re: /(?<com>(?:^|(?<=\s))(?:#|\/\/)[^\n]*)|(?<str>"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|(?<num>\b\d+(?:\.\d+)?\b)/gm,
    classify: (g) => (g.com ? 'com' : g.str ? 'str' : g.num ? 'num' : null),
  },
};

export function familyOf(lang: string): Family {
  const l = lang.trim().toLowerCase().split(/[\s{]/)[0];
  return ALIASES[l] ?? 'plain';
}

export function highlight(code: string, lang: string): DocumentFragment {
  const frag = document.createDocumentFragment();
  if (code.length > 200_000) {
    frag.append(code);
    return frag;
  }
  const spec = SPECS[familyOf(lang)];
  let last = 0;
  for (const m of code.matchAll(spec.re)) {
    const i = m.index ?? 0;
    const t = m[0];
    if (!t) continue;
    const cls = spec.classify(m.groups ?? {}, t, code[i + t.length] ?? '');
    if (!cls) continue;
    if (i > last) frag.append(code.slice(last, i));
    const s = document.createElement('span');
    s.className = `tok-${cls}`;
    s.textContent = t;
    frag.append(s);
    last = i + t.length;
  }
  if (last < code.length) frag.append(code.slice(last));
  return frag;
}
