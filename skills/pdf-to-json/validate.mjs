#!/usr/bin/env node
// Checks extraction records against schema.json. No dependencies, no AI, no network.
//
//   node validate.mjs library/some-file.json [more.json ...]
//   node validate.mjs drafts/some-file.json --text text/some-file.md
//
// --text takes the text of the same PDF and checks the record against it. It applies to one
// record at a time. Given a copy made by skills/pdf-to-json/build_text.py, it checks that:
//   - the copy belongs to the PDF the record names, and page_count is the PDF's page count;
//   - every quote appears word for word and starts on the page it cites;
//   - the title, citation, authors, parties and bodies are printed somewhere in the document
//     (a warning when they are not).
// What it cannot check, it says: quotes on pages without text, quotes on OCR pages (the text
// layer itself may be wrong), quotes with an omission, and text the PDF hides from readers.
//
// Exit code 0 when every file passes, 1 when a record fails, 2 for a wrong command line.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

export const loadSchema = () => JSON.parse(readFileSync(join(here, "schema.json"), "utf8"));

const typeOf = (v) =>
  v === null ? "null" : Array.isArray(v) ? "array" : Number.isInteger(v) ? "integer" : typeof v;

const matchesType = (v, t) => typeOf(v) === t || (t === "number" && typeOf(v) === "integer");

// Supports the JSON Schema keywords that schema.json uses, and rejects the rest,
// so a schema edit can never be silently ignored.
const KNOWN = new Set([
  "$schema", "$defs", "$ref", "title", "description", "type", "const", "enum", "pattern",
  "minimum", "minLength", "minItems", "required", "properties", "additionalProperties", "items",
]);

export function check(value, schema, root = schema, path = "$", errors = []) {
  for (const key of Object.keys(schema)) {
    if (!KNOWN.has(key)) throw new Error(`validate.mjs does not support the schema keyword "${key}" (at ${path})`);
  }
  if (schema.$ref) {
    const target = schema.$ref.replace(/^#\//, "").split("/").reduce((node, part) => node?.[part], root);
    if (!target) throw new Error(`schema.json: cannot resolve ${schema.$ref}`);
    return check(value, target, root, path, errors);
  }
  if ("const" in schema && value !== schema.const) {
    errors.push(`${path}: must be ${JSON.stringify(schema.const)}, got ${JSON.stringify(value)}`);
  }
  if (schema.enum && !schema.enum.includes(value)) {
    errors.push(`${path}: must be one of ${schema.enum.join(", ")}; got ${JSON.stringify(value)}`);
  }
  if (schema.type) {
    const allowed = [].concat(schema.type);
    if (!allowed.some((t) => matchesType(value, t))) {
      errors.push(`${path}: must be ${allowed.join(" or ")}, got ${typeOf(value)}`);
      return errors;
    }
  }
  if (typeof value === "string") {
    if (schema.minLength !== undefined && value.trim().length < schema.minLength) {
      const orNull = [].concat(schema.type ?? []).includes("null") ? " (use null when the document does not say)" : "";
      errors.push(`${path}: must not be empty${orNull}`);
    }
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) {
      errors.push(`${path}: "${value}" does not match ${schema.pattern}`);
    }
  }
  if (typeof value === "number" && schema.minimum !== undefined && value < schema.minimum) {
    errors.push(`${path}: must be at least ${schema.minimum}, got ${value}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      errors.push(`${path}: needs at least ${schema.minItems} item(s)`);
    }
    if (schema.items) value.forEach((item, i) => check(item, schema.items, root, `${path}[${i}]`, errors));
  }
  if (typeOf(value) === "object") {
    for (const key of schema.required ?? []) {
      if (!Object.hasOwn(value, key)) errors.push(`${path}: missing "${key}"`);
    }
    for (const [key, child] of Object.entries(value)) {
      // Own properties only: "constructor" or "__proto__" must not pass as a known field.
      const sub = schema.properties && Object.hasOwn(schema.properties, key) ? schema.properties[key] : null;
      if (sub) check(child, sub, root, `${path}.${key}`, errors);
      else if (schema.additionalProperties === false) {
        errors.push(`${path}: "${key}" is not a field in the schema`);
      }
    }
  }
  return errors;
}

// True when the value is a record that follows schema.json. Used by todo.mjs, search.mjs and
// the managed-agents scripts, so that a broken file in library/ never counts as a record.
let cachedSchema = null;
export function isRecord(value) {
  cachedSchema ??= loadSchema();
  return typeOf(value) === "object" && check(value, cachedSchema).length === 0;
}

// A PDF "a.pdf" (or "a.PDF") has the record "a.json". Unicode forms differ between file
// systems (macOS decomposes accents), so names are compared in NFC.
export const stemOf = (pdfName) => String(pdfName).normalize("NFC").replace(/\.pdf$/i, "");
export const sameName = (a, b) => stemOf(a) === stemOf(b) && /\.pdf$/i.test(a) === /\.pdf$/i.test(b);

// Reads the records in a library folder. A file counts only when it is a valid record named
// after its PDF ("a.json" for "a.pdf"); everything else is listed in `ignored` with the reason,
// so that a draft, a broken file or some other JSON never passes as an extracted document.
export function readLibrary(dir) {
  const records = [], ignored = [];
  if (!existsSync(dir)) return { records, ignored };
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith(".json")) continue;
    const file = join(dir, name);
    let record;
    try {
      record = JSON.parse(readFileSync(file, "utf8"));
    } catch (err) {
      ignored.push({ file, why: `not readable as JSON (${err.message})` });
      continue;
    }
    if (!isRecord(record)) ignored.push({ file, why: "does not follow schema.json (run validate.mjs on it)" });
    else if (stemOf(record.source_file) !== name.slice(0, -5).normalize("NFC")) {
      ignored.push({ file, why: `its source_file is "${record.source_file}", so it should be named ${stemOf(record.source_file)}.json` });
    } else records.push({ file, record });
  }
  return { records, ignored };
}

const ISO_639_1 = new Set(
  ("aa ab ae af ak am an ar as av ay az ba be bg bh bi bm bn bo br bs ca ce ch co cr cs cu cv cy da de dv dz ee el en " +
   "eo es et eu fa ff fi fj fo fr fy ga gd gl gn gu gv ha he hi ho hr ht hu hy hz ia id ie ig ii ik io is it iu ja jv " +
   "ka kg ki kj kk kl km kn ko kr ks ku kv kw ky la lb lg li ln lo lt lu lv mg mh mi mk ml mn mr ms mt my na nb nd ne " +
   "ng nl nn no nr nv ny oc oj om or os pa pi pl ps pt qu rm rn ro ru rw sa sc sd se sg si sk sl sm sn so sq sr ss st " +
   "su sv sw ta te tg th ti tk tl tn to tr ts tt tw ty ug uk ur uz ve vi vo wa wo xh yi yo za zh zu").split(" "),
);

const isCalendarDate = (s) => {
  const [y, m, d] = s.split("-").map(Number);
  if (m !== undefined && (m < 1 || m > 12)) return false;
  if (d !== undefined && (d < 1 || d > new Date(Date.UTC(y, m, 0)).getUTCDate())) return false;
  return true;
};

// Rules a JSON Schema cannot express.
export function checkConsistency(record) {
  const errors = [];
  const warnings = [];
  if (typeof record.date === "string" && /^\d{4}(-\d{2}(-\d{2})?)?$/.test(record.date) && !isCalendarDate(record.date)) {
    errors.push(`$.date: "${record.date}" is not a calendar date`);
  }
  if (typeof record.language === "string" && !ISO_639_1.has(record.language)) {
    warnings.push(`$.language: "${record.language}" is not an ISO 639-1 code`);
  }
  const pages = record.page_count;
  if (!Number.isInteger(pages)) return { errors, warnings };

  const located = [
    ...(record.sections ?? []).map((s, i) => [`$.sections[${i}].page_start`, s?.page_start]),
    ...(record.key_points ?? []).map((k, i) => [`$.key_points[${i}].page`, k?.page]),
    ...(record.quotes ?? []).map((q, i) => [`$.quotes[${i}].page`, q?.page]),
  ];
  for (const [path, page] of located) {
    if (Number.isInteger(page) && page > pages) {
      errors.push(`${path}: page ${page} is beyond the document's ${pages} page(s)`);
    }
  }

  const starts = (record.sections ?? []).map((s) => s?.page_start).filter(Number.isInteger);
  if (starts.some((p, i) => i > 0 && p < starts[i - 1])) {
    warnings.push("$.sections: not in page order");
  }
  if ((record.key_points ?? []).length === 0) warnings.push("$.key_points: empty");
  (record.quotes ?? []).forEach((q, i) => {
    if (typeof q?.text === "string" && q.text.split(/\s+/).length > 60) {
      warnings.push(`$.quotes[${i}]: longer than 60 words; keep quotes short`);
    }
  });
  return { errors, warnings };
}

// ---------------------------------------------------------------------------------------
// Comparing a quote with the text of a PDF.
//
// PDF text extraction breaks lines and spaces unpredictably, and a hyphen at a line end may
// be part of the word ("co-operate") or only a line break ("oper-ate"). So text is flattened
// before it is compared: lower case, straight quotes, no whitespace, no hyphens or dashes.
// Three things are kept, because dropping them lets a wrong quote pass:
//   - where words begin, so "lawful" does not match inside "unlawful";
//   - a dash between two numbers and a minus sign, so "35" does not match "3-5" or "5" "-5";
//   - where lines begin, to recognise a sentence that runs over a page break.

const QUOTE_MARKS = { "‘": "'", "’": "'", "‚": "'", "′": "'", "“": '"', "”": '"', "„": '"', "″": '"' };
const DASH = /[-­‐-―−]/;
const HYPHEN_AT_LINE_END = /^[-­‐‑][ \t]*\r?\n/;
const WORD_CHAR = /[\p{L}\p{N}]/u;
const DIGIT = /\p{Nd}/u;
const SPACE = /\s/;

export function flatten(text) {
  const src = String(text).normalize("NFC");
  const flat = { s: "", bound: [], soft: [], line: [], word: [], orig: [], src };
  let gap = ""; // the characters dropped since the last one kept
  const keep = (ch, at) => {
    const bound = flat.s.length === 0 || (SPACE.test(gap) && !HYPHEN_AT_LINE_END.test(gap));
    const line = flat.s.length === 0 || gap.includes("\n");
    const word = ch === "-" || WORD_CHAR.test(ch);
    const soft = DASH.test(gap); // a hyphen or dash was dropped here: one word or two, either reading is fair
    for (let u = 0; u < ch.length; u++) {
      flat.bound.push(u === 0 && bound);
      flat.soft.push(u === 0 && soft);
      flat.line.push(u === 0 && line);
      flat.word.push(word);
      flat.orig.push(at);
    }
    flat.s += ch;
    gap = "";
  };
  const points = Array.from(src);
  let at = 0;
  for (let i = 0; i < points.length; at += points[i].length, i++) {
    const c = points[i];
    if (SPACE.test(c)) { gap += c; continue; }
    if (DASH.test(c)) {
      let j = i + 1;
      while (j < points.length && SPACE.test(points[j])) j++;
      const next = points[j] ?? "";
      const afterDigit = flat.s.length > 0 && DIGIT.test(flat.s.at(-1));
      const range = afterDigit && DIGIT.test(next);                         // 3-5, 74 – 83
      const minus = j === i + 1 && DIGIT.test(next) &&                       // −5
        (flat.s.length === 0 || SPACE.test(gap) || !flat.word.at(-1));
      if (range || minus) keep("-", at);
      else gap += c;
      continue;
    }
    for (const ch of (QUOTE_MARKS[c] ?? c).normalize("NFKC").toLowerCase()) {
      if (SPACE.test(ch)) gap += ch;
      else keep(ch, at);
    }
  }
  return flat;
}

const joinFlat = (a, b) => ({
  s: a.s + b.s,
  bound: a.bound.concat(b.bound.map((v, i) => i === 0 || v)),
  soft: a.soft.concat(b.soft),
  line: a.line.concat(b.line.map((v, i) => i === 0 || v)),
  word: a.word.concat(b.word),
  orig: null,
  src: null,
});

// Start positions in [from, to] where the needle sits in the haystack as whole words.
function* occurrences(hay, needle, from, to) {
  const n = needle.s.length;
  for (let i = hay.s.indexOf(needle.s, from); i >= 0 && i <= to; i = hay.s.indexOf(needle.s, i + 1)) {
    const end = i + n;
    const startOk = !needle.word[0] || i === 0 || hay.bound[i] || !hay.word[i - 1];
    const endOk = !needle.word[n - 1] || end === hay.s.length || hay.bound[end] || !hay.word[end];
    if (startOk && endOk) yield i;
  }
}

const sliceFlat = (f, a, b) => ({ s: f.s.slice(a, b), bound: f.bound.slice(a, b), soft: f.soft.slice(a, b), line: f.line.slice(a, b), word: f.word.slice(a, b) });

// True when the needle, matched at `i`, breaks into words differently from the text there:
// "invalid" against "in valid". Spacing is ignored when matching, because PDFs lose and gain
// spaces, so such a match is reported for a look at the page.
function spacingDiffers(hay, i, needle) {
  for (let k = 1; k < needle.s.length; k++) {
    if (needle.bound[k] !== hay.bound[i + k] && !needle.soft[k] && !hay.soft[i + k]) return true;
  }
  return false;
}

// Limits, in flattened characters (about six per word).
export const MAX_OMISSION = 600;    // what one "..." may stand for; a longer gap means two quotes
const MAX_FOOT_SKIP = 2400;         // footnotes and footer between a sentence and the page end
const MAX_HEAD_SKIP = 300;          // running header before the sentence continues

// Finds the parts of a quote in order. The first part must start before `startLimit` (on the
// cited page). `pageBreak` is where the next page begins, or null: a part may run over it,
// leaving out the footnotes, footer and header that lie between the two halves of a sentence.
// Returns { start, skipped, respaced } or null.
export function findQuote(parts, hay, startLimit = Infinity, pageBreak = null) {
  const place = (k, from) => {
    if (k === parts.length) return { skipped: 0, respaced: false };
    const part = parts[k];
    const last = k === 0 ? Math.min(startLimit - 1, hay.s.length) : from + MAX_OMISSION;
    for (const i of occurrences(hay, part, from, last)) {
      const rest = place(k + 1, i + part.s.length);
      if (rest) return { start: i, skipped: rest.skipped, respaced: rest.respaced || spacingDiffers(hay, i, part) };
    }
    if (pageBreak === null) return null;
    for (let cut = 1; cut < part.s.length; cut++) {
      if (!part.bound[cut]) continue; // split the quote between words only
      const head = sliceFlat(part, 0, cut);
      const tail = sliceFlat(part, cut);
      for (const i of occurrences(hay, head, from, Math.min(last, pageBreak - cut))) {
        const headEnd = i + cut;
        if (headEnd > pageBreak || pageBreak - headEnd > MAX_FOOT_SKIP) continue;
        if (headEnd < pageBreak && !hay.line[headEnd]) continue; // the first half must end a line
        for (const j of occurrences(hay, tail, pageBreak, pageBreak + MAX_HEAD_SKIP)) {
          if (!hay.line[j]) continue; // the second half must begin a line
          const skippedHere = (pageBreak - headEnd) + (j - pageBreak);
          if (skippedHere === 0) continue; // contiguous: found above if it fits
          const rest = place(k + 1, j + tail.s.length);
          if (rest) {
            const respaced = rest.respaced || spacingDiffers(hay, i, head) || spacingDiffers(hay, j, tail);
            return { start: i, skipped: rest.skipped + skippedHere, respaced };
          }
        }
      }
    }
    return null;
  };
  return place(0, 0);
}

// The words of a flattened text, as [start, end) ranges.
function wordsOf(flat) {
  const out = [];
  for (let a = 0, i = 1; i <= flat.s.length; i++) {
    if (i === flat.s.length || flat.bound[i]) { out.push([a, i]); a = i; }
  }
  return flat.s.length ? out : [];
}

function distance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

// Whether OCR could have turned one word into the other: a misread character or two, never
// a different word. Short words made of letters must match exactly, because "not" and "now",
// "no" and "so" are one character apart; a prefix such as "un" or "in" is two characters,
// so a word may not change its length by more than one.
const LETTERS_ONLY = /^\p{L}+$/u;
const LEADING_MARKS = /^[^\p{L}\p{N}]+/u, TRAILING_MARKS = /[^\p{L}\p{N}]+$/u;
function misread(a, b) {
  if (a === b) return true;
  const short = Math.min(a.length, b.length);
  if (Math.abs(a.length - b.length) > 1) return false;
  if (short < 4 && LETTERS_ONLY.test(a) && LETTERS_ONLY.test(b)) return false;
  return distance(a, b) <= (short < 8 ? 1 : 2);
}

// For OCR pages only: finds the part word by word, each word the same or a plausible
// misreading, with at most one word in five misread. The first word must start in
// [from, to]. Returns { start, end } or null.
function findMisread(hay, hayWords, part, from, to) {
  const words = wordsOf(part).map(([a, b]) => part.s.slice(a, b));
  const allowed = Math.max(1, Math.floor(words.length / 5));
  for (let w = 0; w + words.length <= hayWords.length; w++) {
    const start = hayWords[w][0];
    if (start < from) continue;
    if (start > to) break;
    let differing = 0, ok = true;
    for (let t = 0; t < words.length && ok; t++) {
      const [a, b] = hayWords[w + t];
      const word = hay.s.slice(a, b);
      if (word === words[t]) continue;
      // A quote may start or stop inside a sentence: punctuation on its outer edges is not a difference.
      const edge = t === 0 ? LEADING_MARKS : t === words.length - 1 ? TRAILING_MARKS : null;
      if (edge && word.replace(edge, "") === words[t].replace(edge, "")) continue;
      ok = misread(word, words[t]) && ++differing <= allowed;
    }
    if (ok) return { start, end: hayWords[w + words.length - 1][1] };
  }
  return null;
}

const kindOf = (tag) =>
  /scan|no text/i.test(tag) ? "notext" : /OCR/.test(tag) ? "ocr" : /hidden text/i.test(tag) ? "hidden" : "text";

// A text copy made by skills/pdf-to-json/build_text.py has one "## PDF p. N" heading per page,
// with the page's text in a fenced block. Headings inside a block are part of the PDF's own
// text and never start a page. Returns { pdf, pages: Map(n -> { text, kind }) }, or null for
// plain text without page headings.
export function parseCopy(sourceText) {
  const pages = new Map();
  let pdf = null, current = null, fence = null;
  for (const line of String(sourceText).split(/\r?\n/)) {
    if (fence) {
      if (line === fence) fence = null;
      else current.lines.push(line);
      continue;
    }
    const open = /^(~{4,})text$/.exec(line);
    if (open && current) { fence = open[1]; continue; }
    const head = /^## PDF p\. (\d+)(.*)$/.exec(line);
    if (head) {
      current = { lines: [], kind: kindOf(head[2]) };
      if (!pages.has(Number(head[1]))) pages.set(Number(head[1]), current);
      continue;
    }
    if (current) current.lines.push(line);
    else if (pdf === null) pdf = /^- \*\*PDF:\*\* `(.+)`$/.exec(line)?.[1] ?? null;
  }
  if (pages.size === 0) return null;
  for (const page of pages.values()) page.text = page.lines.join("\n");
  return { pdf, pages };
}

// Kept for callers of the earlier interface: page number -> text.
export function splitPages(sourceText) {
  const copy = parseCopy(sourceText);
  return copy && new Map([...copy.pages].map(([n, p]) => [n, p.text]));
}

const ELLIPSIS = /\s*(?:\[\s*(?:\.{3}|…)\s*\]|\.{3}|…)\s*/;
const clip = (s, n = 160) => { const t = s.replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n) + "…" : t; };

// Checks every quote against the text. Returns { errors, warnings, checked }, where `checked`
// counts the quotes found word for word.
export function verifyQuotes(record, sourceText) {
  const copy = parseCopy(sourceText);
  const errors = [], warnings = [];
  let checked = 0;
  const flats = new Map();
  const flatPage = (n) => {
    if (!flats.has(n)) flats.set(n, flatten(copy.pages.get(n)?.text ?? ""));
    return flats.get(n);
  };
  const plain = copy ? null : flatten(sourceText);
  const numbers = copy ? [...copy.pages.keys()].sort((a, b) => a - b) : [];
  const searchFrom = (parts, n) => {
    const page = flatPage(n);
    return findQuote(parts, joinFlat(page, flatPage(n + 1)), page.s.length, page.s.length);
  };

  (record.quotes ?? []).forEach((q, i) => {
    if (typeof q?.text !== "string") return;
    const at = `$.quotes[${i}]`;
    // An ellipsis marks an omission: the parts must follow one another, close together.
    const parts = q.text.split(ELLIPSIS).map(flatten).filter((p) => p.s.length > 0);
    if (!parts.some((p) => p.word.some(Boolean))) {
      errors.push(`${at}: has no words to check`);
      return;
    }
    const omits = parts.length > 1;

    if (!copy) {
      const hit = findQuote(parts, plain);
      if (hit?.respaced) warnings.push(`${at}: matches only when word spacing is ignored (as "in valid" would match "invalid"); compare the wording with the page`);
      if (hit) checked++;
      else errors.push(`${at} (page ${q.page}): not found word for word in the source text`);
      if (omits) warnings.push(`${at}: has an omission ("..."); check that nothing left out changes the meaning`);
      return;
    }
    if (!Number.isInteger(q.page)) return; // reported by the schema check
    const page = copy.pages.get(q.page);
    if (!page) {
      errors.push(`${at}: cites page ${q.page}, which the text copy does not have`);
      return;
    }
    if (page.kind === "notext") {
      warnings.push(`${at} (page ${q.page}): not checked, because the copy has no text for this page; confirm it against the page image`);
      return;
    }
    const found = searchFrom(parts, q.page);
    if (found) {
      checked++;
      if (found.skipped) warnings.push(`${at} (page ${q.page}): runs over the page break; ${found.skipped} characters of footnote, footer or header between the two halves were left out of the comparison`);
      if (omits) warnings.push(`${at}: has an omission ("..."); check that nothing left out changes the meaning`);
      if (found.respaced) warnings.push(`${at} (page ${q.page}): matches only when word spacing is ignored (as "in valid" would match "invalid"); compare the wording with the page`);
      if (page.kind === "ocr") warnings.push(`${at} (page ${q.page}): matches the OCR text, which can itself be wrong; confirm it against the page image`);
      if (page.kind === "hidden") warnings.push(`${at} (page ${q.page}): this page has text a reader cannot see; confirm the quote is visible on the page image`);
      return;
    }
    if (page.kind === "ocr") {
      // On an OCR page the text layer may be wrong where the quote, read from the image, is right.
      const src = flatPage(q.page);
      const hay = joinFlat(src, flatPage(q.page + 1));
      const hayWords = wordsOf(hay);
      const reads = [];
      let from = 0, to = src.s.length - 1, ok = true;
      for (const part of parts) {
        const hit = findMisread(hay, hayWords, part, from, to);
        if (!hit) { ok = false; break; }
        if (hit.start < src.s.length) reads.push(src.src.slice(src.orig[hit.start], (src.orig[Math.min(hit.end, src.s.length) - 1] ?? src.src.length) + 1));
        from = hit.end; to = hit.end + MAX_OMISSION;
      }
      if (ok) {
        warnings.push(`${at} (page ${q.page}): differs from the OCR text, which reads "${clip(reads.join(" ... "))}". Keep the quote if you read it from the page image; never change it to match the OCR text`);
        return;
      }
    }
    const elsewhere = numbers.filter((n) => n !== q.page && copy.pages.get(n).kind !== "notext" && searchFrom(parts, n));
    if (elsewhere.length) errors.push(`${at}: cited to page ${q.page} but found on page ${elsewhere.join(", ")}`);
    else errors.push(`${at} (page ${q.page}): not found word for word in the source text`);
  });
  return { errors, warnings, checked };
}

// The earlier interface: a list of problems.
export function checkQuotes(record, sourceText) {
  return verifyQuotes(record, sourceText).errors;
}

// Checks that tie the record to the PDF the copy was made from.
export function checkAgainstCopy(record, sourceText) {
  const errors = [], warnings = [];
  const copy = parseCopy(sourceText);
  if (!copy) return { errors, warnings };
  if (copy.pdf !== null && typeof record.source_file === "string" && !sameName(copy.pdf.split("/").pop(), record.source_file)) {
    errors.push(`$.source_file: the text copy was made from "${copy.pdf}", not from "${record.source_file}"; use this PDF's own copy`);
  }
  const last = Math.max(...copy.pages.keys());
  if (Number.isInteger(record.page_count) && record.page_count !== last) {
    errors.push(`$.page_count: is ${record.page_count}, but the PDF has ${last} page(s)`);
  }
  // Fields that must be copied from the document should be findable in its text.
  const whole = flatten([...copy.pages.values()].map((p) => p.text).join("\n")).s;
  const gaps = [...copy.pages.values()].some((p) => p.kind !== "text");
  const named = [
    ["$.title", record.title], ["$.citation", record.citation],
    ...["authors", "parties", "bodies"].flatMap((f) => (Array.isArray(record[f]) ? record[f] : []).map((v, i) => [`$.${f}[${i}]`, v])),
  ];
  for (const [path, value] of named) {
    if (typeof value !== "string" || flatten(value).s.length === 0) continue;
    if (!whole.includes(flatten(value).s)) {
      warnings.push(`${path}: "${clip(value, 80)}" is not printed word for word in the text copy; keep it only if the document itself prints it${gaps ? " (some pages have no reliable text, so it may be on one of them)" : ""}`);
    }
  }
  return { errors, warnings };
}

const USAGE = "Usage: node validate.mjs <record.json> [more.json ...]\n       node validate.mjs <record.json> --text <text copy of the PDF>";

function main(argv) {
  const files = [];
  let textFile = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--help") { console.error(USAGE); return 2; }
    if (argv[i] === "--text") {
      textFile = argv[++i];
      if (textFile === undefined || textFile.startsWith("--")) { console.error(`--text needs the path of a text copy\n${USAGE}`); return 2; }
    } else if (argv[i].startsWith("--")) { console.error(`unknown option ${argv[i]}\n${USAGE}`); return 2; }
    else files.push(argv[i]);
  }
  if (files.length === 0 || (textFile && files.length !== 1)) { console.error(USAGE); return 2; }
  if (textFile && !existsSync(textFile)) {
    console.error(`no such text copy: ${textFile}\nLook it up in text/INDEX.md: a copy sits in the same subfolder as its PDF and ends in .md or .ocr.md.\nLeave out --text only when the index lists the PDF under "Files without a copy".`);
    return 2;
  }

  const schema = loadSchema();
  const sourceText = textFile ? readFileSync(textFile, "utf8") : null;
  let failed = 0;

  for (const file of files) {
    let record;
    try {
      record = JSON.parse(readFileSync(file, "utf8"));
    } catch (err) {
      console.log(`FAIL  ${file}\n  not readable as JSON: ${err.message}`);
      failed++;
      continue;
    }
    const errors = check(record, schema);
    const warnings = [];
    let quoteNote = ", quotes not checked: no --text";
    if (typeOf(record) === "object") {
      const consistency = checkConsistency(record);
      errors.push(...consistency.errors);
      warnings.push(...consistency.warnings);
      if (typeof record.source_file === "string" && stemOf(record.source_file) !== basename(file, ".json").normalize("NFC")) {
        warnings.push(`$.source_file: "${record.source_file}" does not match this file's name; todo.mjs counts a PDF as extracted only when its record is named after it`);
      }
      if (sourceText !== null) {
        const tied = checkAgainstCopy(record, sourceText);
        const quotes = verifyQuotes(record, sourceText);
        errors.push(...tied.errors, ...quotes.errors);
        warnings.push(...tied.warnings, ...quotes.warnings);
        const total = (record.quotes ?? []).length;
        quoteNote = `, ${quotes.checked} of ${total} quotes found word for word in the text`;
      }
    }

    if (errors.length > 0) {
      failed++;
      console.log(`FAIL  ${file}`);
      for (const e of errors) console.log(`  ${e}`);
    } else {
      const counts = `${record.key_points.length} key points, ${record.quotes.length} quotes, ${record.sections.length} sections`;
      console.log(`OK    ${file}  (${counts}${quoteNote})`);
    }
    for (const w of warnings) console.log(`  warning: ${w}`);
  }
  return failed > 0 ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = main(process.argv.slice(2));
}
