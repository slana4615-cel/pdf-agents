import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { plan } from "../skills/pdf-to-json/todo.mjs";
import { loadLibrary, search } from "../skills/pdf-to-json/search.mjs";
import { quote, record, tmp } from "./helpers.mjs";

const script = (name) => fileURLToPath(new URL(`../skills/pdf-to-json/${name}`, import.meta.url));

// A folder of PDFs and a library; `records` maps a record file name to its content.
function project(pdfs, records = {}) {
  const root = tmp();
  const pdfDir = join(root, "pdfs"), lib = join(root, "library");
  mkdirSync(lib);
  for (const f of pdfs) {
    mkdirSync(join(pdfDir, f, ".."), { recursive: true });
    writeFileSync(join(pdfDir, f), "x");
  }
  for (const [name, content] of Object.entries(records)) {
    writeFileSync(join(lib, name), typeof content === "string" ? content : JSON.stringify(content));
  }
  const names = (list) => list.map((p) => p.slice(pdfDir.length + 1));
  return { pdfDir, lib, names };
}

// ---- todo ----

test("todo skips PDFs that already have a record and finds PDFs in subfolders", () => {
  const { pdfDir, lib, names } = project(["a.pdf", "b.PDF", "cases/c.pdf", "notes.txt"], {
    "a.json": record({ source_file: "a.pdf" }),
    "broken.json": "{not json",
  });
  const r = plan(pdfDir, lib);
  assert.deepEqual(names(r.skipped), ["a.pdf"]);
  assert.deepEqual(names(r.todo), ["b.PDF", "cases/c.pdf"]);
  assert.deepEqual(r.ignored.map((i) => i.file.slice(lib.length + 1)), ["broken.json"]);
});

test("a file in the library counts only if it is a valid record named after its PDF", () => {
  const { pdfDir, lib, names } = project(["a.pdf", "b.pdf", "c.pdf"], {
    "a.json": { source_file: "a.pdf" },                    // a draft, not a record
    "b.json": record({ source_file: "c.pdf" }),            // wrong source_file: would hide c.pdf
    "c.json.rejected": record({ source_file: "c.pdf" }),   // set aside by extract.mjs
  });
  const r = plan(pdfDir, lib);
  assert.deepEqual(names(r.todo), ["a.pdf", "b.pdf", "c.pdf"]);
  assert.equal(r.ignored.length, 2);
});

test("names match whatever the form of their accents and the case of .pdf", () => {
  const nfd = "Convención.pdf", nfc = "Convención.pdf";
  const { pdfDir, lib, names } = project([nfd, "Report.PDF"], {
    "Convención.json": record({ source_file: nfc }),
    "Report.json": record({ source_file: "Report.pdf" }),
  });
  const r = plan(pdfDir, lib);
  assert.deepEqual(names(r.todo), []);
  assert.equal(r.skipped.length, 2);
});

test("same-named PDFs in different folders are reported, before and after one is extracted", () => {
  const { pdfDir, lib, names } = project(["x/same.pdf", "y/same.pdf"]);
  let r = plan(pdfDir, lib);
  assert.deepEqual([names(r.todo), names(r.duplicates)], [["x/same.pdf"], ["y/same.pdf"]]);
  writeFileSync(join(lib, "same.json"), JSON.stringify(record({ source_file: "same.pdf" })));
  r = plan(pdfDir, lib);
  assert.deepEqual([names(r.todo), names(r.skipped), names(r.duplicates)], [[], ["x/same.pdf"], ["y/same.pdf"]]);
});

test("a PDF changed after its record was made is pointed out", () => {
  const { pdfDir, lib, names } = project(["a.pdf"], { "a.json": record({ source_file: "a.pdf" }) });
  const later = new Date(Date.now() + 60_000);
  utimesSync(join(pdfDir, "a.pdf"), later, later);
  assert.deepEqual(names(plan(pdfDir, lib).changed), ["a.pdf"]);
});

test("todo on a missing folder says so", () => {
  const r = spawnSync(process.execPath, [script("todo.mjs"), join(tmp(), "nope")], { encoding: "utf8" });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /not a folder/);
  assert.doesNotMatch(r.stderr, /at .*node:/);
});

// ---- search ----

const records = [
  record({
    source_file: "mou.pdf", title: "Malta SAR MOU", keywords: ["search and rescue", "espionage"], parties: ["Malta", "Italy"],
    citation: "ITLOS Case No. 2", bodies: ["International Tribunal for the Law of the Sea"], authors: ["R. Wolfrum"],
    summary: "Cooperation on rescue.", sections: [],
    key_points: [quote("Deliver survivors to a place of safety.", 2, { paragraph: "3.5" })],
    quotes: [
      quote("deliver them to a place of safety", 2, { paragraph: "3.5" }),
      quote("The flag State’s duty of co-operation\nis not met by non-refoulement alone", 3, { paragraph: "155", attribution: "Dissenting opinion of Judge X" }),
      quote("la Convención se aplica", 4),
    ],
  }),
  record({
    source_file: "memorial.pdf", title: "Memorial", keywords: ["espionage"], parties: [],
    summary: "Arguments on espionage.", sections: [],
    key_points: [quote("No rule prohibits espionage.", 38, { printed_page: "6", paragraph: "I.B.1.a" })],
    quotes: [],
  }),
];

test("search requires every term by default and returns pages", () => {
  const r = search(records, ["place of safety", "deliver"]);
  assert.equal(r.total, 2);
  assert.ok(r.hits.every((h) => h.source_file === "mou.pdf" && h.page === 2));
  assert.equal(search(records, ["place of safety", "prohibits"]).total, 0);
});

test("search --any accepts one term", () => {
  assert.ok(search(records, ["place of safety", "prohibits"], { any: true }).total >= 3);
});

test("a term in the title or parties counts for the document's passages, and is marked", () => {
  const r = search(records, ["Malta", "safety"]);
  assert.ok(r.total >= 2);
  assert.ok(r.hits.every((h) => h.source_file === "mou.pdf"));
  assert.deepEqual(r.hits.find((h) => h.kind === "quote").document_level_terms, ["malta"]);
});

test("a keyword chosen by the extractor does not count for every passage of its document", () => {
  // "espionage" is a keyword of mou.pdf, but no passage about a place of safety mentions it.
  const r = search(records, ["espionage", "place of safety"]);
  assert.equal(r.total, 0);
  assert.deepEqual(search(records, ["espionage"]).hits.map((h) => h.kind).sort(), ["key_point", "keywords", "keywords", "summary"]);
});

test("search ignores case, accents, quote shapes, hyphens and line breaks", () => {
  for (const term of ["ESPIONAGE", "State's duty", "cooperation", "co operation", "co-operation is not", "nonrefoulement", "convencion"]) {
    assert.ok(search(records, [term]).total >= 1, term);
  }
});

test("search covers citation, bodies, authors, paragraph numbers and attribution", () => {
  for (const term of ["ITLOS Case No. 2", "Tribunal for the Law of the Sea", "Wolfrum", "155", "dissenting opinion"]) {
    assert.ok(search(records, [term]).total >= 1, term);
  }
  const hit = search(records, ["non-refoulement"]).hits[0];
  assert.equal(hit.attribution, "Dissenting opinion of Judge X");
});

test("search honours the limit", () => {
  const r = search(records, ["espionage"], { limit: 1 });
  assert.equal(r.hits.length, 1);
  assert.ok(r.total >= 2);
});

test("files that are not valid records are left out of a search instead of crashing it", () => {
  const { lib } = project([], {
    "mou.json": records[0],
    "null.json": "null",
    "odd.json": { ...record({ source_file: "odd.pdf" }), keywords: "rescue" },
    "package.json": { name: "x" },
  });
  const loaded = loadLibrary(lib);
  assert.deepEqual(loaded.map((r) => r.source_file), ["mou.pdf"]);
  const run = (...args) => spawnSync(process.execPath, [script("search.mjs"), ...args, "--library", lib], { encoding: "utf8" });
  const ok = run("rescue");
  assert.equal(ok.status, 0);
  assert.match(ok.stderr, /left out .*null\.json/);
  assert.match(ok.stdout, /^\s+\| /m, "text from records is marked as material");
  assert.equal(run("rescue", "--limit", "abc").status, 2);
  assert.equal(run("rescue", "--limt", "3").status, 2);
});
