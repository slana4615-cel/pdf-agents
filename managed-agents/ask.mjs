#!/usr/bin/env node
// Asks the "Web researcher" agent a question and saves its report to reports/.
// This spends API credit. The question and, with --library, your records are uploaded to Anthropic,
// and the agent has open web access.
//
//   node managed-agents/ask.mjs "your question" [--budget 5] [--library library] [--name short-topic]
//
// Without --library the agent uses the web only.

import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const opts = { budget: "5", library: null, name: null };
const rest = [];
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  if (["--budget", "--library", "--name"].includes(argv[i])) opts[argv[i].slice(2)] = argv[++i];
  else rest.push(argv[i]);
}
const question = rest.join(" ").trim();
if (!question || !(Number(opts.budget) > 0)) {
  console.error('Usage: node managed-agents/ask.mjs "your question" [--budget 5] [--library library] [--name short-topic]');
  process.exit(2);
}
let records = [];
if (opts.library) {
  if (!existsSync(opts.library)) {
    console.error(`no such folder: ${opts.library}`);
    process.exit(2);
  }
  records = readdirSync(opts.library).filter((f) => f.endsWith(".json")).sort();
  if (records.length > 990) {
    console.error(`${records.length} records is more than one session can mount (999 files)`);
    process.exit(2);
  }
}

const { ROOT, upload, runSession, outputs, download, report } = await import("./lib.mjs");

const resources = [];
if (opts.library) {
  resources.push(await upload(join(ROOT, "skills", "pdf-to-json", "schema.json"), "/schema.json"));
  for (const f of records) resources.push(await upload(join(opts.library, f), `/library/${f}`));
  console.error(`mounted ${records.length} record(s)`);
}

const result = await runSession({
  agentPath: "./managed-agents/web-researcher/agent.md",
  environmentPath: "./managed-agents/web-researcher/environment.yaml",
  title: `Research: ${question.slice(0, 80)}`,
  resources,
  budgetDollars: opts.budget,
  events: [{ type: "user.message", content: [{ type: "text", text: question }] }],
});
report(result);

const file = (await outputs(result.sessionId)).find((f) => f.filename.endsWith("report.md"));
if (!file) {
  console.error("FAILED: the agent wrote no report.md");
  process.exit(1);
}
const slug = (opts.name ?? question).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").slice(0, 60) || "report";
mkdirSync("reports", { recursive: true });
let target = join("reports", `${slug}.md`);
for (let n = 2; existsSync(target); n++) target = join("reports", `${slug}-${n}.md`);
writeFileSync(target, await download(file.id));
console.log(target);
