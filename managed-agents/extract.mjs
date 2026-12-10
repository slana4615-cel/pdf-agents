#!/usr/bin/env node
// Extracts one PDF into library/<name>.json with the "PDF extractor" agent on Claude Managed Agents.
// This spends API credit. The PDF and its text copy are uploaded to Anthropic.
//
//   node managed-agents/extract.mjs <file.pdf> [--budget 3] [--force] [--text text] [--library library]
//
// A PDF that already has a record is skipped unless --force is given.

import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { extractedNames } from "../skills/pdf-to-json/todo.mjs";

function parse(argv) {
  const opts = { budget: "3", force: false, text: "text", library: "library" };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--force") opts.force = true;
    else if (["--budget", "--text", "--library"].includes(a)) opts[a.slice(2)] = argv[++i];
    else rest.push(a);
  }
  return { ...opts, pdf: rest[0] };
}

// The copy made by build_text.py: same name as the PDF, ending .md or .ocr.md, in any subfolder.
function findCopy(dir, stem) {
  if (!existsSync(dir)) return null;
  const hits = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) walk(join(d, e.name));
      else if (e.name === `${stem}.md` || e.name === `${stem}.ocr.md`) hits.push(join(d, e.name));
    }
  };
  walk(dir);
  if (hits.length > 1) throw new Error(`more than one text copy is named ${stem}: ${hits.join(", ")}`);
  return hits[0] ?? null;
}

const opts = parse(process.argv.slice(2));
if (!opts.pdf || !existsSync(opts.pdf)) {
  console.error("Usage: node managed-agents/extract.mjs <file.pdf> [--budget 3] [--force] [--text text] [--library library]");
  process.exit(2);
}
if (!(Number(opts.budget) > 0)) {
  console.error("--budget must be a dollar amount above 0");
  process.exit(2);
}
const name = basename(opts.pdf);
const stem = name.replace(/\.pdf$/i, "");
const target = join(opts.library, `${stem}.json`);

// Checked before anything is uploaded or billed.
if (!opts.force && (extractedNames(opts.library).has(name) || existsSync(target))) {
  console.error(`skipped: ${name} already has a record (use --force to redo it)`);
  process.exit(0);
}

const { ROOT, upload, runSession, outputs, download, report } = await import("./lib.mjs");
const SKILL = join(ROOT, "skills", "pdf-to-json");

const copy = findCopy(opts.text, stem);
console.error(copy ? `text copy: ${copy}` : "no text copy: the agent will read the pages as images");

const resources = [
  await upload(join(SKILL, "extractor.md"), "/extractor.md"),
  await upload(join(SKILL, "schema.json"), "/schema.json"),
  await upload(join(SKILL, "validate.mjs"), "/validate.mjs"),
  await upload(resolve(opts.pdf), "/source.pdf"),
];
if (copy) resources.push(await upload(copy, copy.endsWith(".ocr.md") ? "/source.ocr.md" : "/source.md"));

const result = await runSession({
  agentPath: "./managed-agents/pdf-extractor/agent.md",
  environmentPath: "./managed-agents/pdf-extractor/environment.yaml",
  title: `Extract ${name}`,
  resources,
  budgetDollars: opts.budget,
  events: [{ type: "user.message", content: [{ type: "text", text: `Extract the PDF. Its original file name is: ${name}` }] }],
});
report(result);

const record = (await outputs(result.sessionId)).find((f) => f.filename.endsWith("record.json"));
if (!record) {
  console.error("FAILED: the agent wrote no record.json");
  process.exit(1);
}
mkdirSync(opts.library, { recursive: true });
writeFileSync(target, await download(record.id));

// The agent's own check is not trusted: validate the downloaded record here.
const args = [join(SKILL, "validate.mjs"), target];
if (copy) args.push("--text", copy);
const check = spawnSync(process.execPath, args, { stdio: "inherit" });
if (check.status !== 0) {
  console.error(`The record was saved to ${target} but does not pass validation. Fix it or delete it before relying on it.`);
  process.exit(1);
}
