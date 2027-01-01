const VOID_ELEMENTS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

const INLINE_ELEMENTS = new Set([
  'a',
  'abbr',
  'b',
  'bdi',
  'bdo',
  'br',
  'cite',
  'code',
  'data',
  'del',
  'dfn',
  'em',
  'i',
  'ins',
  'kbd',
  'mark',
  'q',
  'rp',
  'rt',
  'ruby',
  's',
  'samp',
  'small',
  'span',
  'strong',
  'sub',
  'sup',
  'time',
  'u',
  'var',
  'wbr',
]);

const RAW_TEXT_ELEMENTS = new Set(['script', 'style', 'pre', 'textarea', 'title']);

type HtmlToken =
  | { kind: 'open'; raw: string; name: string; selfClosing: boolean }
  | { kind: 'close'; raw: string; name: string }
  | { kind: 'comment' | 'doctype'; raw: string }
  | { kind: 'text' | 'raw'; raw: string };

function findTagEnd(source: string, from: number): number {
  let quote = '';
  for (let index = from; index < source.length; index += 1) {
    const character = source[index];
    if (quote) {
      if (character === quote) quote = '';
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (character === '>') {
      return index;
    }
  }
  return -1;
}

function findClosingTagStart(source: string, name: string, from: number): number {
  const pattern = new RegExp(`</${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*>`, 'i');
  const match = pattern.exec(source.slice(from));
  return match ? from + match.index : -1;
}

function tokenizeHtml(source: string): HtmlToken[] {
  const tokens: HtmlToken[] = [];
  let index = 0;

  while (index < source.length) {
    if (source[index] !== '<') {
      const next = source.indexOf('<', index);
      const end = next === -1 ? source.length : next;
      tokens.push({ kind: 'text', raw: source.slice(index, end) });
      index = end;
      continue;
    }

    if (source.startsWith('<!--', index)) {
      const close = source.indexOf('-->', index + 4);
      const end = close === -1 ? source.length : close + 3;
      tokens.push({ kind: 'comment', raw: source.slice(index, end) });
      index = end;
      continue;
    }

    if (source.startsWith('<!', index) || source.startsWith('<?', index)) {
      const end = findTagEnd(source, index + 1);
      const finish = end === -1 ? source.length : end + 1;
      tokens.push({ kind: 'doctype', raw: source.slice(index, finish) });
      index = finish;
      continue;
    }

    if (source.startsWith('</', index)) {
      const end = findTagEnd(source, index + 2);
      if (end === -1) {
        tokens.push({ kind: 'text', raw: source.slice(index) });
        break;
      }
      const raw = source.slice(index, end + 1);
      const name = /^<\/\s*([a-zA-Z][\w:-]*)/.exec(raw)?.[1]?.toLowerCase();
      if (name) {
        tokens.push({ kind: 'close', raw, name });
        index = end + 1;
      } else {
        tokens.push({ kind: 'text', raw });
        index = end + 1;
      }
      continue;
    }

    const end = findTagEnd(source, index + 1);
    const raw = end === -1 ? '' : source.slice(index, end + 1);
    const name = /^<\s*([a-zA-Z][\w:-]*)/.exec(raw)?.[1]?.toLowerCase();
    if (end === -1 || !name) {
      // A bare "<" in text content is not a tag.
      tokens.push({ kind: 'text', raw: '<' });
      index += 1;
      continue;
    }

    const selfClosing = /\/\s*>$/.test(raw);
    tokens.push({ kind: 'open', raw, name, selfClosing });
    index = end + 1;

    if (!selfClosing && RAW_TEXT_ELEMENTS.has(name)) {
      const closeStart = findClosingTagStart(source, name, index);
      if (closeStart !== -1) {
        if (closeStart > index) {
          tokens.push({ kind: 'raw', raw: source.slice(index, closeStart) });
        }
        index = closeStart;
      }
    }
  }

  return tokens;
}

/**
 * Indents an HTML fragment for the "view source" block. It preserves raw text
 * element bodies (style/script/pre/textarea) and does not try to validate or
 * rewrite markup; malformed source is shown as well as possible.
 */
export function formatHtmlSource(source: string): string {
  const input = source.replace(/\r\n?/g, '\n').trim();
  if (!input) return '';

  const lines: string[] = [];
  let depth = 0;
  let line = '';

  const indent = (value: number) => '  '.repeat(Math.max(0, value));
  const flush = () => {
    const trimmed = line.replace(/[ \t]+$/g, '');
    if (trimmed.trim()) lines.push(`${indent(depth)}${trimmed.trimStart()}`);
    line = '';
  };
  const append = (value: string) => {
    line = line ? `${line}${value}` : value.trimStart();
  };

  for (const token of tokenizeHtml(input)) {
    if (token.kind === 'text') {
      const normalized = token.raw.replace(/\s+/g, ' ');
      if (!normalized.trim()) {
        if (line && !line.endsWith(' ')) line += ' ';
      } else {
        append(normalized);
      }
      continue;
    }

    if (token.kind === 'raw') {
      flush();
      const rawLines = token.raw.split('\n');
      while (rawLines.length > 0 && !rawLines[0].trim()) rawLines.shift();
      while (rawLines.length > 0 && !rawLines[rawLines.length - 1].trim()) rawLines.pop();
      for (const rawLine of rawLines) lines.push(`${indent(depth)}${rawLine}`);
      continue;
    }

    if (token.kind === 'comment' || token.kind === 'doctype') {
      flush();
      const rawLines = token.raw.split('\n');
      lines.push(`${indent(depth)}${rawLines[0]}`);
      for (const rawLine of rawLines.slice(1)) lines.push(`${indent(depth)}${rawLine}`);
      continue;
    }

    if (token.kind === 'close') {
      if (INLINE_ELEMENTS.has(token.name)) {
        append(token.raw);
      } else {
        flush();
        depth = Math.max(0, depth - 1);
        lines.push(`${indent(depth)}${token.raw}`);
      }
      continue;
    }

    if (token.kind !== 'open') continue;

    if (INLINE_ELEMENTS.has(token.name)) {
      append(token.raw);
      continue;
    }

    flush();
    lines.push(`${indent(depth)}${token.raw}`);
    if (!token.selfClosing && !VOID_ELEMENTS.has(token.name)) depth += 1;
  }

  flush();
  return lines.join('\n');
}
