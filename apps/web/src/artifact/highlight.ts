// Quiet colours for code in the artifact tile: comments, texts, numbers, key words. Deliberately no parser; what it does
// not know stays plain. The result is HTML with everything from the file escaped.
const C_WORDS = 'abstract|as|async|auto|await|bool|boolean|break|case|catch|char|class|const|constexpr|continue|default|defer|delete|do|double|else|enum|explicit|export|extends|extern|false|final|finally|float|fn|for|from|func|function|go|goto|if|impl|implements|import|in|inline|instanceof|int|interface|let|long|match|mod|mut|namespace|new|nil|null|nullptr|of|override|package|private|protected|pub|public|readonly|register|return|self|short|signed|sizeof|static|struct|super|switch|template|this|throw|trait|true|try|type|typedef|typename|typeof|undefined|union|unsigned|use|using|var|virtual|void|volatile|where|while|yield';
const HASH_WORDS = 'and|as|assert|async|await|begin|break|case|class|continue|def|del|do|done|elif|else|elseif|end|esac|except|export|false|False|fi|finally|for|foreach|from|function|global|if|import|in|is|lambda|local|None|nonlocal|not|null|or|param|pass|process|raise|return|self|set|switch|then|true|True|try|until|unset|while|with|yield';
const SQL_WORDS = 'add|all|alter|and|as|asc|begin|between|by|case|cast|commit|constraint|create|default|delete|desc|distinct|drop|else|end|exists|foreign|from|group|having|if|in|index|inner|insert|into|is|join|key|left|like|limit|not|null|on|or|order|outer|primary|references|right|rollback|select|set|table|then|union|unique|update|values|view|when|where|with';

const DQ = '"(?:\\\\.|[^"\\\\\\n])*"?', SQ = "'(?:\\\\.|[^'\\\\\\n])*'?", BQ = '`(?:\\\\.|[^`\\\\])*`?';
const NUM = '\\b(?:0x[\\da-fA-F]+|\\d[\\d_]*(?:\\.\\d+)?)\\w*\\b';
/** groups: 1 comment, 2 text, 3 number, 4 key word */
const rules = (comment: string, text: string, words: string, flags = 'g') => new RegExp(`(${comment})|(${text})|(${NUM})|(\\b(?:${words})\\b)`, flags);
const C = rules('/\\*[\\s\\S]*?(?:\\*/|$)|//[^\\n]*', `${DQ}|${SQ}|${BQ}`, C_WORDS);
const HASH = rules('(?<![\\w$&])#[^\\n]*', `"""[\\s\\S]*?(?:"""|$)|${DQ}|${SQ}`, HASH_WORDS);
const SQL = rules('--[^\\n]*|/\\*[\\s\\S]*?(?:\\*/|$)', `${SQ}|${DQ}`, SQL_WORDS, 'gi');
const MARKUP = rules('<!--[\\s\\S]*?(?:-->|$)', `${DQ}`, '(?!)');
const LISP = rules('(?!)', DQ, '(?!)');

const BY_EXT: Record<string, RegExp> = {};
const put = (re: RegExp, exts: string) => { for (const e of exts.split(' ')) BY_EXT[e] = re; };
put(C, 'c h cc cpp cxx hpp hh ino ts tsx mts cts js jsx mjs cjs java kt kts cs go rs swift php css scss less json jsonc json5 dts dtsi overlay zig dart glsl proto');
put(HASH, 'py pyi sh bash zsh ps1 psm1 rb pl r yml yaml toml ini cfg conf cmake mk makefile dockerfile env properties gitignore nix tcl');
put(SQL, 'sql');
put(MARKUP, 'html htm xml svg vue svelte xaml csproj');
put(LISP, 'kicad_sch kicad_pcb kicad_sym kicad_mod kicad_pro lisp el scm');

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const CLASS = ['', 'hc', 'hs', 'hn', 'hk'];

export const knows = (ext: string) => ext in BY_EXT;

export function highlight(text: string, ext: string): string {
  const re = BY_EXT[ext];
  if (!re) return esc(text);
  let out = '', at = 0;
  for (const m of text.matchAll(re)) {
    if (!m[0]) continue;
    const g = m[1] ? 1 : m[2] ? 2 : m[3] ? 3 : 4;
    out += `${esc(text.slice(at, m.index))}<span class="${CLASS[g]}">${esc(m[0])}</span>`;
    at = m.index + m[0].length;
  }
  return out + esc(text.slice(at));
}
