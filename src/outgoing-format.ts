/**
 * outgoing-format.ts: deterministic clean-up of outgoing Telegram messages.
 * Off by default; turn on with settings.outgoingFormat.enabled = true.
 *
 * Applied in Router.sendLongMessageRaw after the plugin "outgoing:format" hook
 * and before splitting, so it covers spawn answers, per-block messages and
 * Director auto-triggers. Short service replies of the router are not touched.
 *
 * Two rules, each can be switched off in settings:
 *   tables: Telegram does not render markdown tables. Pipe tables (2+ rows like
 *           | a | b |) become a ``` block with columns aligned by spaces; the
 *           |---| separator row is dropped.
 *   quotes: guillemets and curly double quotes -> straight ". Apostrophes and
 *           single curly quotes are kept.
 *
 * Never touched: ``` blocks, `inline code`, URLs and file paths.
 *
 * Style rules that depend on language and taste (emoji, dashes) are on purpose
 * not part of the core: write them as a plugin on the "outgoing:format" hook.
 */

// Special characters are written as code points so the source has no invisible characters.
const ch = (...codes: number[]) => String.fromCodePoint(...codes);
const QUOTES_RE = new RegExp(`[${ch(0xab, 0xbb, 0x201e, 0x201c, 0x201d)}]`, "g");

/** Guillemets and curly double quotes -> straight quotes. */
export function replaceQuotes(s: string): string {
  return s.replace(QUOTES_RE, '"');
}

// Spans that must stay as they are: fenced blocks (also unclosed), inline code,
// URLs, Windows/UNC paths, unix paths (/a/b, ~/a/b).
const PROTECTED_RE = new RegExp(
  [
    /`[^`\n]+`/.source,
    // Guillemets and curly quotes count as part of a URL or path only when more of
    // it follows (C:\x\<<a>>.txt); a closing quote right after one is straightened.
    /https?:\/\/(?:[^\s)\]\u00ab\u00bb\u201e\u201c\u201d]|[\u00ab\u00bb\u201e\u201c\u201d](?=[\w\/\\]|[.\-]\w))+/.source,
    /(?:[A-Za-z]:|\\\\[\w.$-]+)\\(?:[^\s`'"<>|\u00ab\u00bb\u201e\u201c\u201d]|[\u00ab\u00bb\u201e\u201c\u201d](?=[\w\/\\]|[.\-]\w))*/.source,
    /(?<![\w.:\/])~?\/(?:(?:[^\s\/`'"<>|()\u00ab\u00bb\u201e\u201c\u201d]|[\u00ab\u00bb\u201e\u201c\u201d](?=[\w\/\\]|[.\-]\w))+\/)+(?:[^\s\/`'"<>|(),\u00ab\u00bb\u201e\u201c\u201d]|[\u00ab\u00bb\u201e\u201c\u201d](?=[\w\/\\]|[.\-]\w))*/.source,
  ].join("|"),
  "g",
);

/** Apply fn to the parts of the text outside protected spans. */
function outsideProtected(text: string, fn: (s: string) => string): string {
  return eachOutside(text, FENCE_RE, (part) => eachOutside(part, PROTECTED_RE, fn));
}

// Fenced blocks (also unclosed) are found first over the whole text, the same way
// the router's markdown renderer does, so a ``` right after inline code still opens a block.
const FENCE_RE = /```[\s\S]*?(?:```|$)/g;

function eachOutside(text: string, re: RegExp, fn: (s: string) => string): string {
  let out = "";
  let last = 0;
  for (const m of text.matchAll(re)) {
    const at = m.index ?? 0;
    out += fn(text.slice(last, at)) + m[0];
    last = at + m[0].length;
  }
  return out + fn(text.slice(last));
}

/** Split a table row into cells on "|", but not on pipes inside `inline code`. */
function splitCells(row: string): string[] {
  const inner = row.trim().replace(/^\|/, "").replace(/\|$/, "");
  const cells: string[] = [];
  let cur = "";
  let inCode = false;
  for (let k = 0; k < inner.length; k++) {
    const c = inner[k];
    if (c === "`") inCode = !inCode;
    // Escaped \| is a literal pipe inside a cell.
    if (c === "\\" && inner[k + 1] === "|" && !inCode) { cur += "|"; k++; continue; }
    if (c === "|" && !inCode) { cells.push(cur); cur = ""; continue; }
    cur += c;
  }
  cells.push(cur);
  return cells;
}

const IS_ROW = /^\s*\|.*\|\s*$/;
// Tested on the trimmed line; one \s* per position keeps it linear.
const IS_SEP = /^\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?$/;
const SEP_CHARS = /^[\s|:-]+$/;
const isSep = (l: string) => l.includes("|") && SEP_CHARS.test(l) && IS_SEP.test(l.trim());
/** A whole cell in **bold** (a common header style) is unwrapped; anything else,
 *  including ** inside a cell or inside `code`, is kept as written. */
const BOLD_CELL_RE = /^\*\*((?:(?!\*\*)[^`])+)\*\*$/;
const unbold = (c: string) => c.replace(BOLD_CELL_RE, "$1");

/**
 * Pipe tables outside code fences -> aligned ``` blocks. A table is a header
 * row, a |---| separator row right below it (GFM), then any further rows.
 * Adjacent lines with pipes but no separator row are left as they are.
 * `cell` is applied to every cell text (used for the quotes rule).
 */
export function pipeTablesToCode(text: string, cell: (s: string) => string = (s) => s): string {
  const lines = text.split("\n");
  const out: string[] = [];
  let inFence = false;
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    // A line with an odd number of ``` opens or closes a fence, wherever it stands in the line.
    const fences = l.includes("```") ? l.split("```").length - 1 : 0;
    if (fences % 2 === 1) { inFence = !inFence; out.push(l); i++; continue; }
    if (inFence || !IS_ROW.test(l) || l.includes("```")) { out.push(l); i++; continue; }
    const sep = lines[i + 1];
    if (sep === undefined || !isSep(sep)) { out.push(l); i++; continue; }
    let j = i + 2;
    while (j < lines.length && IS_ROW.test(lines[j]) && !lines[j].includes("```")) j++;
    const rows = [lines[i], ...lines.slice(i + 2, j)].map((r) =>
      splitCells(r).map((c) => cell(unbold(c.trim()))));
    const cols = Math.max(...rows.map((r) => r.length));
    const width = Array.from({ length: cols }, (_, c) => Math.max(...rows.map((r) => (r[c] ?? "").length)));
    out.push("```");
    for (const r of rows) out.push(width.map((w, c) => (r[c] ?? "").padEnd(w)).join("  ").trimEnd());
    out.push("```");
    i = j;
  }
  return out.join("\n");
}

export interface OutgoingFormatOptions {
  tables?: boolean;
  quotes?: boolean;
}

export function formatOutgoing(text: string, opts: OutgoingFormatOptions = {}): string {
  if (!text) return text;
  const o = { tables: true, quotes: true, ...opts };
  let s = text.replace(/\r\n/g, "\n");
  if (o.tables) {
    // Inline code inside cells keeps its quotes; the rest of a cell follows the quotes rule.
    const cell = o.quotes ? (c: string) => outsideProtected(c, replaceQuotes) : undefined;
    s = pipeTablesToCode(s, cell);
  }
  if (o.quotes) s = outsideProtected(s, replaceQuotes);
  return s;
}

export interface OutgoingFormatSettings extends OutgoingFormatOptions {
  enabled?: boolean;
}

/** Options from settings.outgoingFormat, or null when the feature is off. */
export function outgoingFormatOptions(cfg: OutgoingFormatSettings | undefined): Required<OutgoingFormatOptions> | null {
  if (cfg?.enabled !== true) return null;
  return { tables: cfg.tables !== false, quotes: cfg.quotes !== false };
}
