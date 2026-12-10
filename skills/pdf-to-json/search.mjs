#!/usr/bin/env node
// Keyword filter over library/ records. No AI: it narrows hundreds of records down to
// the few passages worth giving to one.
//
//   node search.mjs "place of safety" rescue [--any] [--limit 20] [--library <folder>] [--json]
//
// By default a passage must contain every term; --any accepts passages with at least one.
// A term in quotes is matched as a phrase. Matching ignores case.

import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const norm = (s) => String(s ?? "").normalize("NFKC").toLowerCase();

function passages(record) {
  const out = [];
  const add = (kind, text, loc = {}) => text && out.push({ kind, text, ...loc });
  add("title", record.title);
  add("summary", record.summary);
  add("keywords", (record.keywords ?? []).join("; "));
  for (const s of record.sections ?? []) {
    add("section", [s.heading, s.summary].filter(Boolean).join(": "), { page: s.page_start, printed_page: s.printed_page_start });
  }
  for (const k of record.key_points ?? []) add("key_point", k.text, k);
  for (const q of record.quotes ?? []) add("quote", q.text, q);
  return out;
}

export function search(records, terms, { any = false, limit = 20 } = {}) {
  const wanted = terms.map(norm).filter(Boolean);
  const hits = [];
  for (const record of records) {
    // Document-level terms (title, keywords) count for every passage of that document,
    // so "Malta rescue" finds a rescue clause in the Malta MOU that never says "Malta".
    const docText = norm([record.title, (record.keywords ?? []).join(" "), (record.parties ?? []).join(" ")].join(" "));
    for (const p of passages(record)) {
      const text = norm(p.text);
      const inPassage = wanted.filter((t) => text.includes(t));
      const inDoc = wanted.filter((t) => !text.includes(t) && docText.includes(t));
      if (inPassage.length === 0) continue;
      const matched = inPassage.length + inDoc.length;
      if (!any && matched < wanted.length) continue;
      const weight = p.kind === "quote" || p.kind === "key_point" ? 2 : 1;
      hits.push({
        score: inPassage.length * 2 * weight + inDoc.length,
        source_file: record.source_file,
        kind: p.kind,
        page: p.page ?? null,
        printed_page: p.printed_page ?? null,
        paragraph: p.paragraph ?? null,
        text: p.text,
      });
    }
  }
  hits.sort((a, b) => b.score - a.score || a.source_file.localeCompare(b.source_file) || (a.page ?? 0) - (b.page ?? 0));
  return { total: hits.length, hits: hits.slice(0, limit) };
}

export function loadLibrary(dir) {
  if (!existsSync(dir)) return [];
  const records = [];
  for (const f of readdirSync(dir).sort()) {
    if (!f.endsWith(".json")) continue;
    try {
      records.push(JSON.parse(readFileSync(join(dir, f), "utf8")));
    } catch (err) {
      console.error(`skipped ${f}: ${err.message}`);
    }
  }
  return records;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const opt = (name, fallback) => {
    const i = args.indexOf(name);
    if (i < 0) return fallback;
    const [, value] = args.splice(i, 2);
    return value;
  };
  const flag = (name) => {
    const i = args.indexOf(name);
    if (i < 0) return false;
    args.splice(i, 1);
    return true;
  };
  const libraryDir = opt("--library", "library");
  const limit = Number(opt("--limit", "20"));
  const any = flag("--any");
  const json = flag("--json");
  if (args.length === 0) {
    console.error('Usage: node search.mjs <term> ["a phrase" ...] [--any] [--limit N] [--library <folder>] [--json]');
    process.exit(2);
  }
  const records = loadLibrary(libraryDir);
  const result = search(records, args, { any, limit });
  if (json) console.log(JSON.stringify(result, null, 2));
  else {
    console.log(`${result.total} passage(s) in ${records.length} record(s); showing ${result.hits.length}`);
    for (const h of result.hits) {
      const where = [h.page != null ? `PDF p. ${h.page}` : null, h.printed_page ? `printed ${h.printed_page}` : null, h.paragraph ? `para ${h.paragraph}` : null].filter(Boolean).join(", ");
      console.log(`\n[${h.kind}] ${h.source_file}${where ? ` (${where})` : ""}\n  ${h.text}`);
    }
  }
}
