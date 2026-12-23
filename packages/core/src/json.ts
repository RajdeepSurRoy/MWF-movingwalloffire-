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

// A string in a JSON document. Neighbouring strings of one array share a `group`: together they
// can be one piece of writing (an array of lines). Values of different fields never do.
export interface JsonText {
  text: string;
  group: number;
}

// Every string of a valid JSON document in document order: values and (once each) object keys,
// and the strings of JSON held inside a string. Read from the source, not from JSON.parse, which
// drops all but the last of duplicate keys while the agent sees every one.
export function jsonTexts(json: string): JsonText[] {
  const out: JsonText[] = [];
  const keys = new Set<string>();
  let group = 0;
  const walk = (src: string, depth: number) => {
    let end = -1; // where the previous string value ended; -1 when nothing can continue it
    for (let at = src.indexOf('"'); at !== -1; ) {
      let close = at + 1;
      while (src[close] !== '"') close += src[close] === "\\" ? 2 : 1;
      const text = unescapeOnce(src.slice(at + 1, close));
      let after = close + 1;
      while (after < src.length && /\s/.test(src[after]!)) after++;
      if (src[after] === ":") {
        if (!keys.has(text)) {
          keys.add(text);
          out.push({ text, group: ++group });
        }
        end = -1;
      } else if (depth < MAX_ESCAPE_LAYERS && /^\s*["[{]/.test(text) && isJson(text)) {
        walk(text, depth + 1);
        end = -1;
      } else {
        if (end === -1 || !/^\s*,\s*$/.test(src.slice(end, at))) group++;
        out.push({ text, group });
        end = close + 1;
      }
      at = src.indexOf('"', close + 1);
    }
  };
  walk(withoutBom(json), 1);
  return out;
}
