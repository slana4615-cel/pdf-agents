// Helpers for extract.mjs and ask.mjs that need neither the network nor the SDK.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve, sep } from "node:path";

export class UsageError extends Error {}

// "3" or "2.50" -> cents. Anything else ("1e3", "0x10", "Infinity", "0.004", "-1") is refused,
// because the API takes the amount as a string of cents and a misread number is real money.
export function parseDollars(text, name = "--budget") {
  if (typeof text !== "string" || !/^\d{1,5}(\.\d{1,2})?$/.test(text)) {
    throw new UsageError(`${name} must be a plain dollar amount such as 3 or 2.50 (at most 99999.99)`);
  }
  const [whole, part = ""] = text.split(".");
  const cents = Number(whole) * 100 + Number(part.padEnd(2, "0"));
  if (cents < 1) throw new UsageError(`${name} must be at least 0.01`);
  return cents;
}

export const dollars = (cents) => `$${(cents / 100).toFixed(2)}`;

// Splits argv into options and the rest. `flags` take no value, `values` take one.
export function parseArgs(argv, { flags = [], values = [] }) {
  const opts = {}, rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) rest.push(a);
    else if (flags.includes(a)) opts[a.slice(2)] = true;
    else if (values.includes(a)) {
      const value = argv[++i];
      if (value === undefined || value.startsWith("--")) throw new UsageError(`${a} needs a value`);
      opts[a.slice(2)] = value;
    } else throw new UsageError(`unknown option ${a}`);
  }
  return { opts, rest };
}

// The file the agent was told to write, by its exact name. "draft-record.json" is not "record.json".
// When the name occurs twice, the newest wins.
export function pickOutput(files, wanted) {
  return files
    .filter((f) => basename(String(f.filename ?? "")) === wanted)
    .sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")))[0] ?? null;
}

const PDF_LINE = /^- \*\*PDF:\*\* `(.+)`\s*$/m;
const NO_COPY_LINE = /^- `(.+?)`: (.+)$/;

// Finds the text copy build_text.py made for this PDF.
//
// A copy belongs to a PDF by the path in its "- **PDF:**" line, never by its file name alone:
// x/same.pdf and y/same.pdf have different copies, and the copy of one must not be used to
// extract or check the other. With the .source marker build_text.py leaves in the text folder
// the match is exact; without it, the copy's path must be the tail of the PDF's path.
//
// Returns { copy, older, noCopy }: `older` when the PDF was changed after the copy was built,
// `noCopy` the reason text/INDEX.md gives when it lists the PDF under "Files without a copy".
export function findCopy(textDir, pdfPath) {
  const none = { copy: null, older: false, noCopy: null };
  if (!existsSync(textDir)) return none;
  const pdf = resolve(pdfPath);
  const marker = join(textDir, ".source");
  const root = existsSync(marker) ? readFileSync(marker, "utf8").trim() : null;
  const belongs = (rel) => {
    const parts = rel.split("/");
    return root ? resolve(root, ...parts) === pdf : pdf.endsWith(sep + join(...parts));
  };

  const hits = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.name.endsWith(".md") && e.name !== "INDEX.md") {
        const rel = readFileSync(full, "utf8").slice(0, 4000).match(PDF_LINE)?.[1];
        if (rel && belongs(rel)) hits.push({ full, rel });
      }
    }
  };
  walk(textDir);
  if (hits.length > 0) {
    // Without the marker, "same.pdf" and "x/same.pdf" both end the path of x/same.pdf: the longer wins.
    hits.sort((a, b) => b.rel.length - a.rel.length);
    if (hits.length > 1 && hits[0].rel.length === hits[1].rel.length) {
      throw new Error(`two text copies claim ${pdfPath}: ${hits[0].full} and ${hits[1].full}. Run build_text.py again.`);
    }
    const copy = hits[0].full;
    return { copy, older: statSync(copy).mtimeMs < statSync(pdf).mtimeMs, noCopy: null };
  }

  const index = join(textDir, "INDEX.md");
  if (existsSync(index)) {
    let inList = false;
    for (const line of readFileSync(index, "utf8").split("\n")) {
      if (line.startsWith("## ")) inList = line.trim() === "## Files without a copy";
      else if (inList) {
        const m = line.match(NO_COPY_LINE);
        if (m && belongs(m[1])) return { ...none, noCopy: m[2] };
      }
    }
  }
  return none;
}

export function slugOf(text) {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").slice(0, 60) || "report";
}
