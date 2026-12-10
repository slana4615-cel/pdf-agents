import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { check, checkConsistency, checkQuotes } from "../skills/pdf-to-json/validate.mjs";

const schema = JSON.parse(
  readFileSync(new URL("../skills/pdf-to-json/schema.json", import.meta.url), "utf8"),
);

const valid = () => ({
  schema_version: "1.0",
  source_file: "sample.pdf",
  title: "Sample Agreement",
  authors: [],
  date: "2001-03",
  language: "en",
  doc_type: "treaty",
  citation: null,
  page_count: 4,
  summary: "A sample agreement between two states.",
  sections: [{ heading: "Article 1", page_start: 1, printed_page_start: "1", summary: null }],
  key_points: [{ text: "Each party shall cooperate.", page: 2, printed_page: "2", paragraph: "Art. 2" }],
  quotes: [{ text: "The Parties shall co-operate in good faith", page: 2, printed_page: "2", paragraph: null }],
  keywords: ["cooperation"],
  parties: ["State A", "State B"],
  bodies: [],
  extraction_notes: [],
});

test("a complete record passes", () => {
  assert.deepEqual(check(valid(), schema), []);
  assert.deepEqual(checkConsistency(valid()).errors, []);
});

test("unknown fields are rejected", () => {
  const r = { ...valid(), confidence: 0.9 };
  assert.match(check(r, schema).join("\n"), /"confidence" is not a field/);
});

test("missing fields are reported by name", () => {
  const r = valid();
  delete r.extraction_notes;
  assert.match(check(r, schema).join("\n"), /missing "extraction_notes"/);
});

test("absent values must be null, not invented placeholders of the wrong type", () => {
  const r = { ...valid(), title: null, date: null, language: null };
  assert.deepEqual(check(r, schema), []);
  assert.match(check({ ...valid(), date: "March 2001" }, schema).join("\n"), /\$\.date/);
  assert.match(check({ ...valid(), authors: null }, schema).join("\n"), /\$\.authors: must be array/);
});

test("doc_type must come from the list", () => {
  assert.match(check({ ...valid(), doc_type: "judgment" }, schema).join("\n"), /\$\.doc_type/);
});

test("page numbers must be whole numbers from 1", () => {
  const r = valid();
  r.key_points[0].page = 0;
  r.quotes[0].page = "2";
  const out = check(r, schema).join("\n");
  assert.match(out, /\$\.key_points\[0\]\.page: must be at least 1/);
  assert.match(out, /\$\.quotes\[0\]\.page: must be integer, got string/);
});

test("a page beyond the end of the document is an error", () => {
  const r = valid();
  r.quotes[0].page = 9;
  assert.match(checkConsistency(r).errors.join("\n"), /page 9 is beyond the document's 4 page/);
});

test("quotes are found despite line breaks, hyphenation and curly quotes", () => {
  const r = valid();
  r.quotes = [
    { text: "The Parties shall co-operate in good faith", page: 2, printed_page: null, paragraph: null },
    { text: "the “place of safety” ... shall be determined", page: 3, printed_page: null, paragraph: null },
  ];
  const source = 'Article 2\nThe Parties shall co-\noperate in good\nfaith.\nArticle 3 the "place of safety" for survivors shall be determined jointly.';
  assert.deepEqual(checkQuotes(r, source), []);
});

test("a quote that is not in the source is reported", () => {
  const r = valid();
  r.quotes[0].text = "The Parties shall cooperate fully and unconditionally";
  assert.equal(checkQuotes(r, "The Parties shall co-operate in good faith.").length, 1);
});

test("an unsupported schema keyword stops the run instead of being ignored", () => {
  assert.throws(() => check("x", { type: "string", maxLength: 3 }), /does not support the schema keyword "maxLength"/);
});

test("with a page-by-page copy, a quote must be on the page it cites", () => {
  const copy = "# SEARCH COPY\n\n## PDF p. 1\n\n~~~~text\nPreamble text.\n~~~~\n\n## PDF p. 2 · OCR\n\n~~~~text\nThe Parties shall co-operate in good\n~~~~\n\n## PDF p. 3\n\n~~~~text\nfaith. Another rule.\n~~~~\n";
  const r = valid();
  assert.deepEqual(checkQuotes(r, copy), [], "a quote running from page 2 onto page 3 is accepted at page 2");
  r.quotes[0].page = 1;
  assert.match(checkQuotes(r, copy).join("\n"), /cited to page 1 but found on page 2/);
});
