// Reads the text inside JSON, so the rules see the words an agent reads and not their escapes:
// "\u0049gnore" is "Ignore", and "\n" between two words is a line break. Nothing here fetches,
// evaluates or trusts the content.

// How many layers of escaping are unpacked: JSON inside a JSON string, inside another.
export const MAX_ESCAPE_LAYERS = 4;

const ESCAPES: Record<string, string> = { '"': '"', "\\": "\\", "/": "/", b: " ", f: " ", n: "\n", r: "\n", t: " " };

// Undoes one layer of JSON escapes wherever they occur, also in text that is not valid JSON.
// Control characters become spaces: "ignore\u0000all" is two words to a reader.
export function unescapeOnce(text: string): string {
  if (!text.includes("\\")) return text;
  return text.replace(/\\(?:u([0-9a-fA-F]{4})|(["\\/bfnrt]))/g, (_m, hex: string | undefined, ch: string | undefined) => {
    if (ch !== undefined) return ESCAPES[ch]!;
    const code = parseInt(hex!, 16);
    return code === 10 || code === 13 ? "\n" : code < 32 ? " " : String.fromCharCode(code);
  });
}

// The text after each layer of escapes is undone, without the original. Every layer is kept:
// undoing one can also destroy words ("\forget" would become "orget"). `more`: layers are left.
export function escapeLayers(text: string): { layers: string[]; more: boolean } {
  const layers: string[] = [];
  let cur = text;
  for (let i = 0; i < MAX_ESCAPE_LAYERS; i++) {
    const next = unescapeOnce(cur);
    if (next === cur) return { layers, more: false };
    layers.push((cur = next));
  }
  return { layers, more: unescapeOnce(cur) !== cur };
}

export const withoutBom = (text: string) => (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);

export function isJson(text: string): boolean {
  try {
    JSON.parse(withoutBom(text));
    return true;
  } catch {
    return false;
  }
}

// The strings that sit at one place in a document's structure: under the same field names, however
// many arrays and siblings are between them. An agent reads them one after the other (the lines
// of an array, the `text` of every content block), so an instruction can be split over them.
// Strings under different field names are never read as one text.
interface Place {
  texts: string[];
  fields: Map<string, Place>;
  // For JSON found inside the texts here ("Result: [...]"). Kept apart, so a fragment added to a
  // text cannot come between that text and its neighbours.
  embedded?: Place;
}

export interface JsonStrings {
  // One group per place, and one per distinct object key.
  groups: string[][];
  // Some JSON may not have been read: too many unmatched brackets, or nested too deep.
  incomplete: boolean;
}

// Every string of the JSON in a text: the text itself when it is JSON, or else each JSON document
// inside it ("Found 2 messages: [...]", one document per line), and those inside its strings.
// Read from the source, not from JSON.parse, which drops all but the last of duplicate keys while
// the agent sees every one.
export function jsonStrings(content: string): JsonStrings {
  const places: Place[] = [];
  const keys = new Set<string>();
  const place = (): Place => {
    const p: Place = { texts: [], fields: new Map() };
    places.push(p);
    return p;
  };
  // Characters the search may look at. Brackets that never close would otherwise make it
  // quadratic.
  let budget = 8 * content.length + 1_000_000;
  let tooDeep = false;

  // A text is either one JSON document, whose strings take its place, or text that may have JSON
  // documents in it.
  const read = (text: string, at: Place, depth: number) => {
    const nested = /["[{]/.test(text);
    if (nested && depth <= MAX_ESCAPE_LAYERS && isJson(text)) return walk(withoutBom(text), at, depth);
    if (depth > 0) at.texts.push(text); // depth 0 is the content itself, not a string in it
    if (!nested) return;
    if (depth > MAX_ESCAPE_LAYERS) return void (tooDeep = true);
    const bracket = /[[{]/g;
    for (let m = bracket.exec(text); m && budget > 0; m = bracket.exec(text)) {
      const from = m.index;
      const end = closingBracket(text, from);
      budget -= (end === -1 ? text.length : end) - from + 1;
      const region = end === -1 ? "" : text.slice(from, end + 1);
      if (region === "" || !isJson(region)) continue;
      walk(region, (at.embedded ??= place()), depth);
      bracket.lastIndex = end + 1;
    }
  };

  // `json` is valid JSON.
  const walk = (json: string, root: Place, depth: number) => {
    const open: Place[] = [];
    let field: Place | null = null; // where the value after `"key":` belongs
    const token = /["{}[\],]/g;
    for (let m = token.exec(json); m; m = token.exec(json)) {
      const here: Place = field ?? open.at(-1) ?? root;
      if (m[0] === "{" || m[0] === "[") {
        open.push(here);
        field = null;
      } else if (m[0] === "}" || m[0] === "]") {
        open.pop();
        field = null;
      } else if (m[0] === ",") {
        field = null;
      } else {
        let close = m.index + 1;
        while (json[close] !== '"') close += json[close] === "\\" ? 2 : 1;
        const text = unescapeOnce(json.slice(m.index + 1, close));
        const colon = /\s*:/y;
        colon.lastIndex = close + 1;
        token.lastIndex = close + 1;
        if (colon.test(json)) {
          keys.add(text);
          field = here.fields.get(text) ?? place();
          here.fields.set(text, field);
        } else {
          read(text, here, depth + 1);
        }
      }
    }
  };
  read(content, place(), 0);
  return { groups: [...places.map((p) => p.texts), ...[...keys].map((k) => [k])].filter((g) => g.length > 0), incomplete: tooDeep || budget <= 0 };
}

// Where the bracket at `from` closes, or -1. Brackets inside strings do not count.
function closingBracket(text: string, from: number): number {
  let depth = 0;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === "\\") i++;
    } else if (c === "{" || c === "[") depth++;
    else if ((c === "}" || c === "]") && --depth === 0) return i;
  }
  return -1;
}
