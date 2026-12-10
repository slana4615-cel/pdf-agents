#!/usr/bin/env node
// Lists the PDFs in a folder that have no record in library/ yet, so nothing is extracted twice.
//
//   node todo.mjs <folder with PDFs> [--library <folder>] [--json]
//
// A PDF "a.pdf" counts as done when library/a.json is a valid record whose source_file is
// "a.pdf". Names are compared without regard to the Unicode form of accents or the case of
// ".pdf". A file in library/ that is not a valid record, or is named after a different PDF
// than its source_file says, does not count and is reported.
//
// Records are matched by file name alone, so two PDFs with the same name in different folders
// can have only one record between them: they are listed and must be renamed.

import { existsSync, readdirSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { readLibrary, stemOf } from "./validate.mjs";

// The form in which PDF names are compared.
export const nameKey = (pdfName) => stemOf(pdfName) + ".pdf";

// Map from name key to the record file, for every usable record.
export function extractedRecords(libraryDir) {
  const { records, ignored } = readLibrary(libraryDir);
  return { done: new Map(records.map(({ file, record }) => [nameKey(record.source_file), file])), ignored };
}

export function extractedNames(libraryDir) {
  return new Set(extractedRecords(libraryDir).done.keys());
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
  const { done, ignored } = extractedRecords(libraryDir);
  const seen = new Set();
  const todo = [], skipped = [], duplicates = [], changed = [];
  for (const path of findPdfs(pdfDir)) {
    const key = nameKey(basename(path));
    // Only one record can exist per file name, whether or not it exists yet.
    if (seen.has(key)) { duplicates.push(path); continue; }
    seen.add(key);
    if (!done.has(key)) { todo.push(path); continue; }
    skipped.push(path);
    if (statSync(path).mtimeMs > statSync(done.get(key)).mtimeMs) changed.push(path);
  }
  return { todo, skipped, duplicates, changed, ignored };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const json = args.includes("--json");
  const li = args.indexOf("--library");
  const libraryDir = li >= 0 ? args[li + 1] : "library";
  const pdfDir = args.find((a, i) => !a.startsWith("--") && (li < 0 || i !== li + 1));
  if (!pdfDir || !libraryDir) {
    console.error("Usage: node todo.mjs <folder with PDFs> [--library <folder>] [--json]");
    process.exit(2);
  }
  if (!existsSync(pdfDir) || !statSync(pdfDir).isDirectory()) {
    console.error(`not a folder: ${pdfDir}`);
    process.exit(2);
  }
  const result = plan(pdfDir, libraryDir);
  if (json) console.log(JSON.stringify(result, null, 2));
  else {
    const show = (p) => console.log(`  ${relative(".", p)}`);
    console.log(`${result.skipped.length} already extracted (skipped), ${result.todo.length} to extract`);
    result.todo.forEach(show);
    if (result.duplicates.length) {
      console.log(`${result.duplicates.length} more share a file name with a PDF counted above. A record is found by file name, so these have none of their own: rename them to extract them.`);
      result.duplicates.forEach(show);
    }
    if (result.changed.length) {
      console.log(`${result.changed.length} skipped PDF(s) are newer than their record. If the file was replaced, delete the record to extract it again:`);
      result.changed.forEach(show);
    }
    if (result.ignored.length) {
      console.log(`${result.ignored.length} file(s) in ${libraryDir} do not count as records:`);
      for (const { file, why } of result.ignored) console.log(`  ${relative(".", file)}: ${why}`);
    }
  }
}
