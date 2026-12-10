// Shared by the tests: a complete record, a text copy in build_text.py's format, a tiny PDF writer.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const tmp = () => mkdtempSync(join(tmpdir(), "pdf-agents-"));

export const record = (over = {}) => ({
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
  ...over,
});

export const quote = (text, page, more = {}) => ({ text, page, printed_page: null, paragraph: null, ...more });

// pages: [text] or [[text, " · OCR"]]. The same layout build_text.py writes.
export function copy(pages, pdf = "sample.pdf") {
  const head = [`# SEARCH COPY, NOT A SOURCE: \`${pdf.split("/").pop()}\``, "", `- **PDF:** \`${pdf}\``, `- **PDF pages:** ${pages.length}.`, ""];
  const body = pages.map((p, i) => {
    const [text, tag = ""] = Array.isArray(p) ? p : [p];
    return `## PDF p. ${i + 1}${tag}\n\n~~~~text\n${text}\n~~~~\n`;
  });
  return head.join("\n") + "\n" + body.join("\n");
}

// A valid PDF with one content stream per page. Each page is { lines, hidden, scan }:
// `lines` are drawn as text, `hidden` lines in invisible rendering mode, `scan` adds a
// full-page grey image.
export function pdf(pages) {
  const objects = [];
  const add = (body) => objects.push(body) && objects.length;
  const esc = (s) => s.replace(/[\\()]/g, (c) => "\\" + c);
  const stream = (dict, data) => `<< ${dict} /Length ${Buffer.byteLength(data, "latin1")} >>\nstream\n${data}\nendstream`;
  const catalog = add(""), tree = add("");
  const font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const image = add(stream("/Type /XObject /Subtype /Image /Width 85 /Height 110 /ColorSpace /DeviceGray /BitsPerComponent 8", "\x80".repeat(85 * 110)));
  const kids = pages.map((page) => {
    const show = (lines, mode, y) => `BT /F1 11 Tf ${mode} Tr 72 ${y} Td 14 TL ${lines.map((l) => `(${esc(l)}) Tj T*`).join(" ")} ET`;
    const parts = [];
    if (page.scan) parts.push("q 612 0 0 792 0 0 cm /Im1 Do Q");
    if (page.lines?.length) parts.push(show(page.lines, 0, 720));
    if (page.hidden?.length) parts.push(show(page.hidden, 3, 400));
    const content = add(stream("", parts.join("\n")));
    return add(`<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 612 792] /Contents ${content} 0 R /Resources << /Font << /F1 ${font} 0 R >> /XObject << /Im1 ${image} 0 R >> >> >>`);
  });
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${tree} 0 R >>`;
  objects[tree - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`;
  let out = "%PDF-1.4\n";
  const offsets = objects.map((body, i) => {
    const at = Buffer.byteLength(out, "latin1");
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}
