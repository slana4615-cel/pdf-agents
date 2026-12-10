#!/usr/bin/env node
// Asks the "Web researcher" agent a question and saves its report to reports/.
// This spends API credit. The question and, with --library, your records are uploaded to Anthropic,
// and the agent can search and open web pages.
//
//   node managed-agents/ask.mjs "your question" [options]
//
//   --budget 5        spending cap in dollars. The service checks the cap before each model
//                     request, so a run can end one request above it.
//   --library library mount the records in this folder. Without it the agent uses the web only.
//   --only "a term"   with --library: mount only the records that contain the term
//                     (repeat the option for more terms; a record needs one of them)
//   --name topic      file name for the report
//   --timeout 15      minutes without any activity after which the session is interrupted
//   --delete-session  delete the session (event history, mounted copies) once the report is fetched
//
// Only valid records are mounted; other files in the folder are not uploaded.
// A report the agent did not finish is saved as reports/<name>.UNFINISHED.md and the exit code is 1.
// Exit code 3: the report is saved, but the agent was refused tool calls on the way.

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { readLibrary } from "../skills/pdf-to-json/validate.mjs";
import { search } from "../skills/pdf-to-json/search.mjs";
import { UsageError, parseArgs, parseDollars, slugOf } from "./util.mjs";

const USAGE = 'Usage: node managed-agents/ask.mjs "your question" [--budget 5] [--library library] [--only "a term"] [--name short-topic] [--timeout 15] [--delete-session]';

let opts, question, budgetCents, idleMs, records = [];
try {
  // --only may be given more than once.
  const argv = process.argv.slice(2), only = [];
  for (let i = argv.indexOf("--only"); i >= 0; i = argv.indexOf("--only")) {
    const [, term] = argv.splice(i, 2);
    if (term === undefined || term.startsWith("--")) throw new UsageError("--only needs a term");
    only.push(term);
  }
  const parsed = parseArgs(argv, { flags: ["--delete-session"], values: ["--budget", "--library", "--name", "--timeout"] });
  opts = { budget: "5", timeout: "15", ...parsed.opts };
  question = parsed.rest.join(" ").trim();
  if (!question) throw new UsageError("ask a question");
  budgetCents = parseDollars(opts.budget, "--budget");
  if (!/^\d{1,4}$/.test(opts.timeout) || Number(opts.timeout) < 1) throw new UsageError("--timeout must be a whole number of minutes");
  idleMs = Number(opts.timeout) * 60_000;
  if (only.length && !opts.library) throw new UsageError("--only needs --library");
  if (opts.library) {
    if (!existsSync(opts.library)) throw new UsageError(`no such folder: ${opts.library}`);
    const library = readLibrary(opts.library);
    for (const { file, why } of library.ignored) console.error(`not uploaded: ${file} (${why})`);
    records = library.records;
    if (only.length) {
      const wanted = new Set(search(records.map((r) => r.record), only, { any: true, limit: Infinity }).hits.map((h) => h.source_file));
      records = records.filter((r) => wanted.has(r.record.source_file));
    }
    if (records.length === 0) throw new UsageError(`no valid record${only.length ? " with these terms" : ""} in ${opts.library}`);
    if (records.length > 990) throw new UsageError(`${records.length} records is more than one session can mount (999 files). Narrow them with --only.`);
  }
} catch (err) {
  if (!(err instanceof UsageError)) throw err;
  console.error(`${err.message}\n${USAGE}`);
  process.exit(2);
}

const { ROOT, connect, resource, upload, removeUploads, runSession, output, download, deleteSession, report } = await import("./lib.mjs");

const uploaded = [];
let client, result, body = null;
try {
  const agent = resource("./managed-agents/web-researcher/agent.md");
  const environmentId = resource("./managed-agents/web-researcher/environment.yaml").id;
  client = await connect();
  const resources = [];
  if (opts.library) {
    resources.push(await upload(client, uploaded, join(ROOT, "skills", "pdf-to-json", "schema.json"), "/schema.json"));
    for (const { file } of records) resources.push(await upload(client, uploaded, file, `/library/${basename(file)}`));
    console.error(`mounted ${records.length} record(s)`);
  }
  result = await runSession({
    client, agent, environmentId, resources, budgetCents, idleMs,
    title: `Research: ${question.slice(0, 80)}`,
    text: question,
  });
  report(result);
  const file = await output(client, result.sessionId, "report.md", { tries: result.stop === "end_turn" ? 8 : 2 });
  if (file) body = await download(client, file.id);
  if (opts["delete-session"]) await deleteSession(client, result.sessionId);
} catch (err) {
  console.error(`FAILED: ${err.message}`);
} finally {
  if (client) await removeUploads(client, uploaded);
}
if (!body) {
  if (result) console.error("FAILED: the agent wrote no report.md");
  process.exit(1);
}

const finished = result.stop === "end_turn";
const refusedCalls = [...result.denied, ...result.blocked];
const notes = [];
if (!finished) notes.push(`> **UNFINISHED.** The agent stopped before completing this report (${result.stop}). Sections may be missing and the citations were not given their final check. Do not rely on it.`);
if (refusedCalls.length) notes.push(`> ${refusedCalls.length} tool call(s) of the researching agent were refused (${[...new Set(refusedCalls)].join(", ")}), so a step it wanted to take was not taken.`);
if (notes.length) body = Buffer.concat([Buffer.from(notes.join("\n>\n") + "\n\n"), body]);

const slug = slugOf(opts.name ?? question);
const ending = finished ? ".md" : ".UNFINISHED.md";
mkdirSync("reports", { recursive: true });
let target = join("reports", `${slug}${ending}`);
for (let n = 2; existsSync(target); n++) target = join("reports", `${slug}-${n}${ending}`);
writeFileSync(target, body);
console.log(target);
process.exit(!finished ? 1 : refusedCalls.length ? 3 : 0);
