#!/usr/bin/env node
// Checks extraction records against schema.json. No dependencies, no AI, no network.
//
//   node validate.mjs library/some-file.json [more.json ...]
//   node validate.mjs library/some-file.json --text pages.txt
//
// --text takes the text of the same PDF and checks that every quote appears in it.
// Given a copy made by skills/pdf-to-json/build_text.py, it also checks the quote is on the page
// it cites. It applies to one record at a time.
//
// Exit code 0 when every file passes, 1 otherwise.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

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
      errors.push(`${path}: must not be empty`);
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
      if (!(key in value)) errors.push(`${path}: missing "${key}"`);
    }
    for (const [key, child] of Object.entries(value)) {
      const sub = schema.properties?.[key];
      if (sub) check(child, sub, root, `${path}.${key}`, errors);
      else if (schema.additionalProperties === false) {
        errors.push(`${path}: "${key}" is not a field in the schema`);
      }
    }
  }
  return errors;
}

// Rules a JSON Schema cannot express.
export function checkConsistency(record) {
  const errors = [];
  const warnings = [];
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

// Lowercase, straighten quotes, and drop hyphens, dashes and whitespace. PDF text
// extraction breaks lines and spaces unpredictably, and a hyphen at a line end may be
// part of the word ("co-operate") or only a line break ("oper-ate"), so neither counts.
const squash = (s) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[‘’‚′]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[-­‐-―−]/g, "")
    .replace(/\s+/g, "");

// A text copy made by skills/pdf-to-json/build_text.py has one "## PDF p. N" heading per page.
// With one, each quote is checked on the page it cites; with plain text, anywhere.
export function splitPages(sourceText) {
  const parts = sourceText.split(/^## PDF p\. (\d+).*$/m);
  if (parts.length < 3) return null;
  const pages = new Map();
  for (let i = 1; i < parts.length - 1; i += 2) {
    pages.set(Number(parts[i]), parts[i + 1].replace(/^~{4,}(?:text)?$/gm, ""));
  }
  return pages;
}

export function checkQuotes(record, sourceText) {
  const pages = splitPages(sourceText);
  const whole = squash(pages ? [...pages.values()].join("\n") : sourceText);
  const problems = [];
  (record.quotes ?? []).forEach((q, i) => {
    if (typeof q?.text !== "string") return;
    // An ellipsis marks an omission, so each part must appear on its own.
    const parts = q.text.split(/\s*(?:\.{3}|\u2026|\[\.{3}\]|\[\u2026\])\s*/).map(squash).filter((p) => p.length > 0);
    const within = (haystack) => parts.every((p) => haystack.includes(p));
    if (!within(whole)) {
      problems.push(`$.quotes[${i}] (page ${q.page}): not found word for word in the source text`);
    } else if (pages) {
      // A quote may run over onto the next page.
      const cited = squash((pages.get(q.page) ?? "") + "\n" + (pages.get(q.page + 1) ?? ""));
      if (!within(cited)) {
        const actual = [...pages.keys()].filter((n) => within(squash(pages.get(n) + "\n" + (pages.get(n + 1) ?? ""))));
        problems.push(`$.quotes[${i}]: cited to page ${q.page} but found on page ${actual.join(", ") || "another page"}`);
      }
    }
  });
  return problems;
}

function main(argv) {
  const files = [];
  let textFile = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--text") textFile = argv[++i];
    else files.push(argv[i]);
  }
  if (files.length === 0 || (textFile && files.length !== 1) || argv.includes("--help")) {
    console.error("Usage: node validate.mjs <record.json> [more.json ...]\n       node validate.mjs <record.json> --text <pdf-text.txt>");
    return 2;
  }

  const schema = JSON.parse(readFileSync(join(here, "schema.json"), "utf8"));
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
    const consistency = typeOf(record) === "object" ? checkConsistency(record) : { errors: [], warnings: [] };
    errors.push(...consistency.errors);
    if (textFile && typeOf(record) === "object") {
      errors.push(...checkQuotes(record, readFileSync(textFile, "utf8")));
    }

    if (errors.length > 0) {
      failed++;
      console.log(`FAIL  ${file}`);
      for (const e of errors) console.log(`  ${e}`);
    } else {
      const counts = `${record.key_points.length} key points, ${record.quotes.length} quotes, ${record.sections.length} sections`;
      console.log(`OK    ${file}  (${counts}${textFile ? ", quotes checked against text" : ""})`);
    }
    for (const w of consistency.warnings) console.log(`  warning: ${w}`);
  }
  return failed > 0 ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = main(process.argv.slice(2));
}
