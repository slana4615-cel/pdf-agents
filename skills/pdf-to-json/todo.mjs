#!/usr/bin/env node
// Lists the PDFs in a folder that have no record in library/ yet, so nothing is extracted twice.
//
//   node todo.mjs <folder with PDFs> [--library <folder>] [--json]
//
// A PDF counts as done when a record's source_file equals its file name.

import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

export function extractedNames(libraryDir) {
  const names = new Set();
  if (!existsSync(libraryDir)) return names;
  for (const f of readdirSync(libraryDir)) {
    if (!f.endsWith(".json")) continue;
    try {
      const name = JSON.parse(readFileSync(join(libraryDir, f), "utf8")).source_file;
      if (typeof name === "string") names.add(name);
    } catch {
      // An unreadable record does not count as done.
    }
  }
  return names;
}

export function findPdfs(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...findPdfs(full));
    else if (entry.name.toLowerCase().endsWith(".pdf")) out.push(full);
  }
  return out.sort();
}

export function plan(pdfDir, libraryDir) {
  const done = extractedNames(libraryDir);
  const pdfs = findPdfs(pdfDir);
  const seen = new Map();
  const todo = [], skipped = [], duplicates = [];
  for (const path of pdfs) {
    const name = path.split("/").pop();
    if (done.has(name)) skipped.push(path);
    else if (seen.has(name)) duplicates.push(path);
    else { seen.set(name, path); todo.push(path); }
  }
  return { todo, skipped, duplicates };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const json = args.includes("--json");
  const li = args.indexOf("--library");
  const libraryDir = li >= 0 ? args[li + 1] : "library";
  const pdfDir = args.find((a, i) => !a.startsWith("--") && (li < 0 || i !== li + 1));
  if (!pdfDir) {
    console.error("Usage: node todo.mjs <folder with PDFs> [--library <folder>] [--json]");
    process.exit(2);
  }
  const result = plan(pdfDir, libraryDir);
  if (json) console.log(JSON.stringify(result, null, 2));
  else {
    console.log(`${result.skipped.length} already extracted (skipped), ${result.todo.length} to extract`);
    for (const p of result.todo) console.log(`  ${relative(".", p)}`);
    if (result.duplicates.length) {
      console.log(`${result.duplicates.length} more share a file name with one above; rename them to extract them separately:`);
      for (const p of result.duplicates) console.log(`  ${relative(".", p)}`);
    }
  }
}
