import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { plan } from "../skills/pdf-to-json/todo.mjs";
import { search } from "../skills/pdf-to-json/search.mjs";

test("todo skips PDFs that already have a record and finds PDFs in subfolders", () => {
  const root = mkdtempSync(join(tmpdir(), "pdf-agents-"));
  const pdfs = join(root, "pdfs"), lib = join(root, "library");
  mkdirSync(join(pdfs, "cases"), { recursive: true });
  mkdirSync(lib);
  for (const f of ["a.pdf", "b.PDF", "cases/c.pdf", "notes.txt"]) writeFileSync(join(pdfs, f), "x");
  writeFileSync(join(lib, "a.json"), JSON.stringify({ source_file: "a.pdf" }));
  writeFileSync(join(lib, "broken.json"), "{not json");
  const r = plan(pdfs, lib);
  assert.deepEqual(r.skipped.map((p) => p.slice(pdfs.length + 1)), ["a.pdf"]);
  assert.deepEqual(r.todo.map((p) => p.slice(pdfs.length + 1)), ["b.PDF", "cases/c.pdf"]);
});

test("todo reports same-named PDFs in different folders instead of silently dropping one", () => {
  const root = mkdtempSync(join(tmpdir(), "pdf-agents-"));
  mkdirSync(join(root, "x"));
  mkdirSync(join(root, "y"));
  writeFileSync(join(root, "x", "same.pdf"), "1");
  writeFileSync(join(root, "y", "same.pdf"), "2");
  const r = plan(root, join(root, "none"));
  assert.equal(r.todo.length, 1);
  assert.equal(r.duplicates.length, 1);
});

const records = [
  {
    source_file: "mou.pdf", title: "Malta SAR MOU", keywords: ["search and rescue"], parties: [],
    summary: "Cooperation on rescue.", sections: [],
    key_points: [{ text: "Deliver survivors to a place of safety.", page: 2, printed_page: null, paragraph: "3.5" }],
    quotes: [{ text: "deliver them to a place of safety", page: 2, printed_page: null, paragraph: "3.5" }],
  },
  {
    source_file: "memorial.pdf", title: "Memorial", keywords: ["espionage"], parties: [],
    summary: "Arguments on espionage.", sections: [],
    key_points: [{ text: "No rule prohibits espionage.", page: 38, printed_page: "6", paragraph: "I.B.1.a" }],
    quotes: [],
  },
];

test("search requires every term by default and returns pages", () => {
  const r = search(records, ["place of safety", "deliver"]);
  assert.equal(r.total, 2);
  assert.ok(r.hits.every((h) => h.source_file === "mou.pdf" && h.page === 2));
  assert.equal(search(records, ["place of safety", "espionage"]).total, 0);
});

test("search --any accepts one term, and a document keyword can supply a missing term", () => {
  assert.ok(search(records, ["place of safety", "espionage"], { any: true }).total >= 2);
  const r = search(records, ["Malta", "safety"]);
  assert.ok(r.total >= 1 && r.hits[0].source_file === "mou.pdf");
});

test("search ignores case and honours the limit", () => {
  const r = search(records, ["ESPIONAGE"], { limit: 1 });
  assert.equal(r.hits.length, 1);
  assert.ok(r.total >= 2);
});
