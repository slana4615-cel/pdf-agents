// The parts of managed-agents/ that can run without the network: argument and budget parsing,
// finding a PDF's text copy, and the session loop against a scripted stand-in for the API.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { UsageError, findCopy, parseArgs, parseDollars, pickOutput, slugOf } from "../managed-agents/util.mjs";
import { runSession } from "../managed-agents/lib.mjs";
import { copy, tmp } from "./helpers.mjs";

// ---- util ----

test("a budget is a plain dollar amount, and nothing else reaches the API", () => {
  assert.equal(parseDollars("3"), 300);
  assert.equal(parseDollars("2.5"), 250);
  assert.equal(parseDollars("0.01"), 1);
  for (const bad of ["0", "0.004", "0.00", "-1", "1e3", "1e21", "0x10", "Infinity", "NaN", "", " 3", "3 ", "$3", "3,5", ".5", "100000", undefined]) {
    assert.throws(() => parseDollars(bad), UsageError, String(bad));
  }
});

test("options are parsed strictly", () => {
  const spec = { flags: ["--force"], values: ["--budget"] };
  assert.deepEqual(parseArgs(["a.pdf", "--budget", "2", "--force"], spec), { opts: { budget: "2", force: true }, rest: ["a.pdf"] });
  assert.throws(() => parseArgs(["a.pdf", "--budget"], spec), /--budget needs a value/);
  assert.throws(() => parseArgs(["a.pdf", "--budget", "--force"], spec), /--budget needs a value/);
  assert.throws(() => parseArgs(["a.pdf", "--buget", "2"], spec), /unknown option --buget/);
});

test("only the file with the exact name is the agent's output, the newest if there are two", () => {
  const files = [
    { id: "1", filename: "draft-record.json", created_at: "2026-01-01T00:00:09Z" },
    { id: "2", filename: "record.json", created_at: "2026-01-01T00:00:01Z" },
    { id: "3", filename: "/mnt/session/outputs/record.json", created_at: "2026-01-01T00:00:05Z" },
    { id: "4", filename: "record.json.bak", created_at: "2026-01-01T00:00:08Z" },
  ];
  assert.equal(pickOutput(files, "record.json").id, "3");
  assert.equal(pickOutput(files.slice(0, 1), "record.json"), null);
});

test("a report's file name is made from its topic", () => {
  assert.equal(slugOf("Is there a duty to rescue?"), "is-there-a-duty-to-rescue");
  assert.equal(slugOf("???"), "report");
});

function textFolder({ marker = true } = {}) {
  const root = tmp();
  const pdfs = join(root, "pdfs"), text = join(root, "text");
  for (const f of ["x/same.pdf", "y/same.pdf", "scan.pdf", "a.pdf"]) {
    mkdirSync(join(pdfs, f, ".."), { recursive: true });
    writeFileSync(join(pdfs, f), "x");
  }
  mkdirSync(join(text, "x"), { recursive: true });
  writeFileSync(join(text, "x", "same.md"), copy(["text of x"], "x/same.pdf"));
  writeFileSync(join(text, "a.ocr.md"), copy([["text of a", " · OCR"]], "a.pdf"));
  writeFileSync(join(text, "INDEX.md"), "# Search copies: index\n\n## Files without a copy\n\n- `scan.pdf`: no text layer (2 scanned pages).\n\n## By folder\n\n- `y/same.pdf`: not in the list above\n");
  if (marker) writeFileSync(join(text, ".source"), pdfs + "\n");
  return { root, pdfs, text };
}

test("a PDF gets its own text copy, never that of a namesake in another folder", () => {
  for (const marker of [true, false]) {
    const { pdfs, text } = textFolder({ marker });
    assert.equal(findCopy(text, join(pdfs, "x", "same.pdf")).copy, join(text, "x", "same.md"));
    assert.equal(findCopy(text, join(pdfs, "y", "same.pdf")).copy, null, "y/same.pdf has no copy; x/same.md is not it");
    assert.equal(findCopy(text, join(pdfs, "a.pdf")).copy, join(text, "a.ocr.md"));
  }
  const { root, pdfs, text } = textFolder();
  mkdirSync(join(root, "elsewhere", "x"), { recursive: true });
  writeFileSync(join(root, "elsewhere", "x", "same.pdf"), "x");
  assert.equal(findCopy(text, join(root, "elsewhere", "x", "same.pdf")).copy, null, "same tail of the path, other source folder");
  assert.deepEqual(findCopy(join(root, "no-text-folder"), join(pdfs, "a.pdf")), { copy: null, older: false, noCopy: null });
});

test("a PDF the index lists without a copy is told apart from one never looked at", () => {
  const { pdfs, text } = textFolder();
  assert.match(findCopy(text, join(pdfs, "scan.pdf")).noCopy, /^no text layer/);
  assert.equal(findCopy(text, join(pdfs, "y", "same.pdf")).noCopy, null);
});

test("a PDF changed after its copy was built is noticed", () => {
  const { pdfs, text } = textFolder();
  assert.equal(findCopy(text, join(pdfs, "a.pdf")).older, false);
  const later = new Date(Date.now() + 60_000);
  utimesSync(join(pdfs, "a.pdf"), later, later);
  assert.equal(findCopy(text, join(pdfs, "a.pdf")).older, true);
});

// ---- the session loop ----

let n = 0;
const idle = (type, event_ids) => ({ type: "session.status_idle", id: `idle${++n}`, stop_reason: { type, ...(event_ids ? { event_ids } : {}) } });
const message = (text) => ({ type: "agent.message", id: `msg${++n}`, content: [{ type: "text", text }] });
const ask = (id, name = "bash") => ({ type: "agent.tool_use", id, name, evaluated_permission: "ask" });
const HOLD = Symbol("hold"), FAIL = Symbol("fail");

// A stand-in for the SDK client. `streams` is one script per connection: events, then the
// stream ends, unless the script ends with HOLD (stays open, silent) or FAIL (the read throws).
// A function in a script waits until it returns true.
function fakeClient(streams, { create, cost = "41" } = {}) {
  const sent = [], history = [], calls = [];
  let connection = 0;
  const client = {
    sent, calls,
    beta: {
      sessions: {
        create: async (body) => {
          calls.push(["create", body]);
          if (create) throw new Error(create);
          return { id: "sesn_1" };
        },
        retrieve: async () => ({ usage: cost === null ? {} : { list_cost: { amount: cost, currency: "USD" } } }),
        events: {
          send: async (id, { events }) => { sent.push(...events); },
          list: async function* () { yield* history; },
          stream: async () => {
            const script = streams[connection++] ?? [];
            return (async function* () {
              for (const step of script) {
                if (step === HOLD) await new Promise(() => {});
                if (step === FAIL) throw new Error("socket hang up");
                if (typeof step === "function") {
                  while (!step()) await new Promise((r) => setTimeout(r, 5));
                  continue;
                }
                history.push(step);
                if (step.missed) continue; // happened while nobody was connected
                yield step;
              }
            })();
          },
        },
      },
    },
  };
  return client;
}
const missed = (event) => ({ ...event, missed: true });
const run = (client, more = {}) => runSession({
  client, agent: { id: "agent_1", version: 2 }, environmentId: "env_1", title: "t", resources: [], text: "Extract the PDF.",
  budgetCents: 250, retryMs: 1, log: () => {}, ...more,
});
const confirmations = (client) => client.sent.filter((e) => e.type === "user.tool_confirmation");
const interrupts = (client) => client.sent.filter((e) => e.type === "user.interrupt").length;

test("a session is created with the cap in cents and reports what it spent", async () => {
  const client = fakeClient([[message("done"), idle("end_turn")]]);
  const r = await run(client);
  assert.deepEqual(client.calls[0][1].budget, { type: "limit", max_list_cost: { amount: "250", currency: "USD" } });
  assert.deepEqual(client.calls[0][1].agent, { type: "agent", id: "agent_1", version: 2 });
  assert.deepEqual(client.sent[0], { type: "user.message", content: [{ type: "text", text: "Extract the PDF." }] });
  assert.equal(r.stop, "end_turn");
  assert.equal(r.spentCents, 41);
  assert.equal(interrupts(client), 0);
});

test("every ending except the agent's own is reported as such", async () => {
  for (const reason of ["budget_reached", "retries_exhausted"]) {
    assert.equal((await run(fakeClient([[message("draft written"), idle(reason)]]))).stop, reason);
  }
  assert.equal((await run(fakeClient([[{ type: "session.status_terminated", id: "t1" }]]))).stop, "terminated");
  const failed = await run(fakeClient([[{ type: "session.error", id: "e1", error: { message: "overloaded" } }, idle("retries_exhausted")]]));
  assert.deepEqual(failed.errors, ["overloaded"]);
});

test("a call that needs approval is refused with a reason, and the run goes on", async () => {
  const client = fakeClient([[
    ask("sevt_1"), idle("requires_action", ["sevt_1"]),
    () => confirmations(client).length === 1,
    { type: "session.status_running", id: "run1" }, idle("end_turn"),
  ]]);
  const r = await run(client);
  assert.equal(r.stop, "end_turn");
  assert.deepEqual(r.denied, ["bash"]);
  const [sent] = confirmations(client);
  assert.equal(sent.tool_use_id, "sevt_1");
  assert.equal(sent.result, "deny");
  assert.match(sent.deny_message, /needs approval is refused/);
});

test("a call the service itself blocked is recorded, not answered", async () => {
  const client = fakeClient([[{ type: "agent.tool_use", id: "sevt_1", name: "bash", evaluated_permission: "deny" }, idle("end_turn")]]);
  const r = await run(client);
  assert.deepEqual(r.blocked, ["bash"]);
  assert.equal(confirmations(client).length, 0);
});

test("an agent that keeps asking is interrupted", async () => {
  const client = fakeClient([[...[1, 2, 3, 4].flatMap((i) => [ask(`sevt_${i}`), () => confirmations(client).length >= Math.min(i, 3)]), HOLD]]);
  const r = await run(client, { maxRefusals: 3 });
  assert.equal(r.stop, "too_many_refusals");
  assert.equal(confirmations(client).length, 3);
  assert.equal(interrupts(client), 1);
});

test("a session waiting for something this script cannot give is interrupted, not waited on", async () => {
  const client = fakeClient([[idle("requires_action"), HOLD]]);
  const r = await run(client);
  assert.equal(r.stop, "needs_input");
  assert.equal(interrupts(client), 1);
});

test("a session that goes silent is interrupted after the timeout", async () => {
  const client = fakeClient([[message("thinking"), HOLD]]);
  const r = await run(client, { idleMs: 30 });
  assert.equal(r.stop, "no_activity");
  assert.equal(interrupts(client), 1);
});

test("after a dropped connection, what happened meanwhile is read from the history", async () => {
  const shown = [];
  const client = fakeClient([
    [message("draft written"), missed(message("finished")), missed(idle("end_turn"))],
    [HOLD],
  ]);
  const r = await run(client, { log: (line) => shown.push(line) });
  assert.equal(r.stop, "end_turn");
  assert.equal(shown.filter((l) => l === "draft written").length, 1, "an event seen before the drop is not handled twice");
  assert.ok(shown.includes("finished"));
});

test("a draft written before the connection dropped is not taken for a finished run", async () => {
  const client = fakeClient([[message("draft written")], [FAIL], [], []]);
  const r = await run(client, { reconnects: 3 });
  assert.equal(r.stop, "connection_lost");
  assert.equal(interrupts(client), 1, "a session nobody can follow is told to stop");
});

test("an approval asked for during a dropped connection is still answered", async () => {
  const client = fakeClient([
    [message("working"), missed(ask("sevt_9")), missed(idle("requires_action", ["sevt_9"]))],
    [() => confirmations(client).length === 1, idle("end_turn")],
  ]);
  const r = await run(client);
  assert.equal(r.stop, "end_turn");
  assert.equal(confirmations(client).length, 1);
});

test("a session that cannot be created costs nothing and says why", async () => {
  await assert.rejects(run(fakeClient([], { create: "400 budget.max_list_cost.amount must be > 0" })), /must be > 0/);
});

test("when the service does not report a cost, it is unknown, not zero", async () => {
  assert.equal((await run(fakeClient([[idle("end_turn")]], { cost: null }))).spentCents, null);
});
