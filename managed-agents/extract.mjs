#!/usr/bin/env node
// Extracts PDFs into library/<name>.json with the "PDF extractor" agent on Claude Managed Agents.
// This spends API credit. Each PDF and its text copy are uploaded to Anthropic.
//
//   node managed-agents/extract.mjs <file.pdf | folder> [more ...] [options]
//
//   --budget 3        spending cap per PDF, in dollars. The service checks the cap before each
//                     model request, so a run can end one request above it.
//   --total 20        cap on the whole run; required when more than one PDF would be extracted.
//                     No new PDF is started once its --budget no longer fits under what is left.
//   --force           redo a PDF that already has a record (single files only)
//   --retry           try again a PDF whose last record was rejected
//   --no-text         extract a PDF that has no text copy by reading its page images
//   --timeout 15      minutes without any activity after which a session is interrupted
//   --text text       folder with the text copies made by build_text.py
//   --library library folder for the records
//   --delete-session  delete each session (event history, mounted copies) once its record is fetched
//
// A folder is searched for PDFs without a record, as todo.mjs lists them.
//
// A record reaches the library only when the agent finished on its own and the record passes
// validate.mjs here. Anything else is written to library/<name>.json.rejected, which no tool
// reads as a record, and an existing record is left as it was.
//
// Exit code: 0 all saved or skipped; 1 at least one PDF failed or was rejected; 2 usage;
// 3 saved, but the agent was refused tool calls on the way (noted in the record).

import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { extractedRecords, nameKey, plan } from "../skills/pdf-to-json/todo.mjs";
import { UsageError, dollars, findCopy, parseArgs, parseDollars } from "./util.mjs";

const USAGE = "Usage: node managed-agents/extract.mjs <file.pdf | folder> [more ...] [--budget 3] [--total 20] [--force] [--retry] [--no-text] [--timeout 15] [--text text] [--library library] [--delete-session]";

let opts, inputs, budgetCents, totalCents, idleMs;
try {
  const parsed = parseArgs(process.argv.slice(2), {
    flags: ["--force", "--retry", "--no-text", "--delete-session"],
    values: ["--budget", "--total", "--timeout", "--text", "--library"],
  });
  opts = { budget: "3", timeout: "15", text: "text", library: "library", ...parsed.opts };
  inputs = parsed.rest;
  if (inputs.length === 0) throw new UsageError("name a PDF or a folder");
  budgetCents = parseDollars(opts.budget, "--budget");
  totalCents = opts.total === undefined ? null : parseDollars(opts.total, "--total");
  if (!/^\d{1,4}$/.test(opts.timeout) || Number(opts.timeout) < 1) throw new UsageError("--timeout must be a whole number of minutes");
  idleMs = Number(opts.timeout) * 60_000;
  for (const input of inputs) if (!existsSync(input)) throw new UsageError(`no such file or folder: ${input}`);
} catch (err) {
  if (!(err instanceof UsageError)) throw err;
  console.error(`${err.message}\n${USAGE}`);
  process.exit(2);
}

// Decide what to do with every PDF before anything is uploaded or billed.
const queue = [];
let failed = 0, skipped = 0;
const refuse = (message) => { console.error(message); failed++; };
{
  const { done } = extractedRecords(opts.library);
  const queued = new Set();
  const consider = (pdf, named) => {
    const name = basename(pdf);
    const key = nameKey(name);
    const target = join(opts.library, `${name.replace(/\.pdf$/i, "")}.json`);
    const redo = named && opts.force;
    if (queued.has(key)) return refuse(`${pdf}: another PDF in this run has the same file name; a record is found by file name, so rename one of them`);
    if (done.has(key) && !redo) {
      skipped++;
      return console.error(`skipped: ${name} already has a record${named ? " (use --force to redo it)" : ""}`);
    }
    if (existsSync(target) && !done.has(key) && !redo) {
      return refuse(`${target} exists but is not a valid record for ${name}. Check it with validate.mjs, then delete it, or pass --force with this file to replace it.`);
    }
    if (existsSync(`${target}.rejected`) && !redo && !opts.retry) {
      return refuse(`${name}: the last extraction was rejected (see ${target}.rejected). Pass --retry to spend on it again.`);
    }
    let copy;
    try {
      copy = findCopy(opts.text, pdf);
    } catch (err) {
      return refuse(err.message);
    }
    if (!copy.copy && !opts["no-text"]) {
      const why = copy.noCopy?.replace(/\.$/, "");
      return refuse(!why
        ? `${name}: no text copy in ${opts.text}/. Run build_text.py on the folder first. Pass --no-text only for a scan without a text layer.`
        : why.startsWith("no text layer")
          ? `${name}: ${why}. Pass --no-text to have the agent read the page images; its quotes then cannot be checked against the text.`
          : `${name}: build_text.py could not read it (${why}), so the file is probably damaged. --no-text sends it to the agent all the same.`);
    }
    queued.add(key);
    queue.push({ pdf, name, target, ...copy });
  };
  for (const input of inputs) {
    if (!statSync(input).isDirectory()) {
      if (!/\.pdf$/i.test(input)) refuse(`${input}: not a PDF`);
      else consider(input, true);
      continue;
    }
    const found = plan(input, opts.library);
    skipped += found.skipped.length;
    console.error(`${input}: ${found.todo.length} to extract, ${found.skipped.length} already extracted`);
    for (const pdf of found.duplicates) refuse(`${pdf}: shares its file name with another PDF in ${input}; rename it to extract it`);
    for (const pdf of found.todo) consider(pdf, false);
  }
}
if (queue.length > 1 && totalCents === null) {
  console.error(`${queue.length} PDFs at up to ${dollars(budgetCents)} each could cost ${dollars(queue.length * budgetCents)}. Pass --total <dollars> to set the cap for the whole run.`);
  process.exit(2);
}
if (queue.length === 0) process.exit(failed ? 1 : 0);

const { ROOT, connect, resource, upload, removeUploads, runSession, output, download, deleteSession, report } = await import("./lib.mjs");
const SKILL = join(ROOT, "skills", "pdf-to-json");
const scratch = mkdtempSync(join(tmpdir(), "pdf-agents-"));
let client, agent, environmentId;
try {
  agent = resource("./managed-agents/pdf-extractor/agent.md");
  environmentId = resource("./managed-agents/pdf-extractor/environment.yaml").id;
  client = await connect();
} catch (err) {
  console.error(err.message);
  process.exit(1);
}

// Returns "saved", "refusals" (saved, but tool calls were refused) or "failed".
async function extract({ pdf, name, target, copy, older, noCopy }) {
  console.error(`\n== ${name}`);
  if (copy) console.error(`text copy: ${copy}`);
  else console.error(`no text copy${noCopy ? ` (${noCopy.replace(/\.$/, "")})` : ""}: the agent reads the page images, and no quote can be checked against the text`);
  if (older) console.error(`WARNING: ${pdf} was changed after its text copy was built. If the file was replaced, the copy describes the old one: run build_text.py again.`);

  const nameFile = join(scratch, "source-name.txt");
  writeFileSync(nameFile, name);
  const uploaded = [];
  let result, raw = null;
  try {
    const resources = [
      await upload(client, uploaded, join(SKILL, "extractor.md"), "/extractor.md"),
      await upload(client, uploaded, join(SKILL, "schema.json"), "/schema.json"),
      await upload(client, uploaded, join(SKILL, "validate.mjs"), "/validate.mjs"),
      await upload(client, uploaded, nameFile, "/source-name.txt"),
      await upload(client, uploaded, resolve(pdf), "/source.pdf"),
    ];
    if (copy) resources.push(await upload(client, uploaded, copy, copy.endsWith(".ocr.md") ? "/source.ocr.md" : "/source.md"));
    result = await runSession({
      client, agent, environmentId, resources, budgetCents, idleMs,
      title: `Extract ${name}`.slice(0, 200),
      // The message is the same for every PDF. The file name travels as a mounted file, so
      // that nothing taken from a document is ever sent as the operator's own words.
      text: "Extract the PDF.",
    });
    report(result);
    const file = await output(client, result.sessionId, "record.json", { tries: result.stop === "end_turn" ? 8 : 2 });
    if (file) raw = await download(client, file.id);
    if (opts["delete-session"]) await deleteSession(client, result.sessionId);
  } catch (err) {
    console.error(`FAILED: ${err.message}`);
  } finally {
    await removeUploads(client, uploaded);
  }
  // When the cost is unknown, the worst case counts against --total. No session, no cost.
  if (result) spent += result.spentCents ?? budgetCents;
  const rejected = `${target}.rejected`;
  if (!raw) {
    if (!result) return "failed"; // no session ran: nothing was spent, nothing to remember
    // Leave a mark, so that a second run does not spend on this PDF again without being told to.
    mkdirSync(opts.library, { recursive: true });
    writeFileSync(rejected, `No record: the agent wrote no record.json (session ${result.sessionId} ended with: ${result.stop}).\n`);
    console.error(`FAILED: the agent wrote no record.json. Noted in ${rejected}; pass --retry to try this PDF again.`);
    return "failed";
  }
  const reject = (why) => {
    mkdirSync(opts.library, { recursive: true });
    writeFileSync(rejected, raw);
    console.error(`REJECTED: ${why}\n  What the agent wrote is in ${rejected}. It is not a record: do not cite from it.${existsSync(target) ? `\n  ${target} is unchanged.` : ""}`);
    return "failed";
  };
  let record;
  try {
    record = JSON.parse(raw.toString("utf8"));
  } catch (err) {
    return reject(`record.json is not readable as JSON (${err.message})`);
  }
  if (record === null || typeof record !== "object" || Array.isArray(record)) return reject("record.json is not a JSON object");
  // The file name is known here for certain; what the agent wrote is not trusted for it.
  if (record.source_file !== name) {
    console.error(`source_file was ${JSON.stringify(record.source_file)}; set to ${JSON.stringify(name)}`);
    record.source_file = name;
  }
  const refusedCalls = [...result.denied, ...result.blocked];
  if (refusedCalls.length && Array.isArray(record.extraction_notes)) {
    record.extraction_notes.push(`Added by extract.mjs: ${refusedCalls.length} tool call(s) of the extracting agent were refused (${[...new Set(refusedCalls)].join(", ")}), so a step it wanted to take was not taken.`);
  }
  if (!copy && Array.isArray(record.extraction_notes)) {
    record.extraction_notes.push("Added by extract.mjs: this PDF had no text copy, so no quote in this record was checked against the document's text.");
  }
  raw = Buffer.from(JSON.stringify(record, null, 2) + "\n");
  if (result.stop !== "end_turn") return reject(`the agent did not finish (${result.stop}), so the record may be a draft`);

  // The agent's own check is not trusted: validate the downloaded record here.
  const draft = join(scratch, basename(target));
  writeFileSync(draft, raw);
  const args = [join(SKILL, "validate.mjs"), draft];
  if (copy) args.push("--text", copy);
  const check = spawnSync(process.execPath, args, { encoding: "utf8" });
  process.stderr.write((check.stdout ?? "").replaceAll(draft, target) + (check.stderr ?? ""));
  rmSync(draft, { force: true });
  if (check.status !== 0) return reject("the record does not pass validate.mjs (see above)");

  mkdirSync(opts.library, { recursive: true });
  writeFileSync(target, raw);
  rmSync(rejected, { force: true });
  console.error(`saved ${target}`);
  return refusedCalls.length ? "refusals" : "saved";
}

let spent = 0, saved = 0, refusals = 0, notStarted = 0;
for (const [i, item] of queue.entries()) {
  if (totalCents !== null && spent + budgetCents > totalCents) {
    notStarted = queue.length - i;
    console.error(`\nstopped: ${dollars(spent)} of --total ${dollars(totalCents)} is spent or reserved, which leaves less than one --budget (${dollars(budgetCents)}). ${notStarted} PDF(s) not started.`);
    break;
  }
  const outcome = await extract(item);
  if (outcome === "failed") failed++;
  else saved++;
  if (outcome === "refusals") refusals++;
}
rmSync(scratch, { recursive: true, force: true });
if (queue.length > 1 || failed || notStarted) {
  console.error(`\n${saved} saved, ${skipped} skipped, ${failed} failed or rejected, ${notStarted} not started; about ${dollars(spent)} spent`);
}
process.exit(failed || notStarted ? 1 : refusals ? 3 : 0);
