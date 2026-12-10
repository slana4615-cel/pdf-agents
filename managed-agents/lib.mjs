// Shared by extract.mjs and ask.mjs: run one Managed Agents session to the end and fetch what it wrote.
import { createReadStream, existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { dollars, pickOutput } from "./util.mjs";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

// Credentials come from the environment or from `ant auth login`; none are stored in this project.
export async function connect() {
  const { default: Anthropic } = await import("@anthropic-ai/sdk");
  return new Anthropic();
}

// IDs written by `ant apply`. Re-run `ant apply` after editing an agent.md or environment.yaml.
export function resource(path) {
  const lock = join(ROOT, "claude-lock.json");
  if (!existsSync(lock)) throw new Error("claude-lock.json not found: run `ant apply` on the files in managed-agents/ first");
  const entry = JSON.parse(readFileSync(lock, "utf8")).resources?.[path];
  if (!entry?.id) throw new Error(`${path} is not in claude-lock.json: run \`ant apply ${path}\``);
  return entry;
}

// Uploads a file and remembers it in `uploaded`, so that removeUploads can delete it afterwards.
export async function upload(client, uploaded, path, mountPath) {
  const file = await client.beta.files.upload({ file: createReadStream(path) });
  uploaded.push(file.id);
  return { type: "file", file_id: file.id, mount_path: mountPath };
}

// The session keeps its own copy of each mounted file; the uploaded originals would otherwise
// stay in the account's file storage until someone deletes them.
export async function removeUploads(client, uploaded, log = console.error) {
  let left = 0;
  for (const id of uploaded.splice(0)) {
    try {
      await client.beta.files.delete(id);
    } catch {
      left++;
    }
  }
  if (left) log(`${left} uploaded file(s) could not be deleted from the account's file storage; delete them in the Console`);
}

const DENY_MESSAGE =
  "Nobody is watching this run, so a call that needs approval is refused. Carry on without it. " +
  "If the task cannot be finished without it, say so in your final message and stop.";
const NO_EVENT = Symbol("no event");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// How a run can end. Only "end_turn" means the agent finished its work.
export const STOPS = {
  end_turn: "the agent finished",
  budget_reached: "stopped at the spending cap before finishing",
  retries_exhausted: "the service gave up after repeated errors",
  terminated: "the session was terminated",
  no_activity: "interrupted: no activity for the --timeout period",
  needs_input: "interrupted: the session waited for an answer this script cannot give",
  too_many_refusals: "interrupted: the agent kept asking for calls that need approval",
  connection_lost: "the connection to the session was lost and could not be restored; an interrupt was sent, check in the Console that the session has stopped",
};

// The endings this script brings about itself, by interrupting the session.
const OURS = new Set(["no_activity", "needs_input", "too_many_refusals", "connection_lost"]);

// Creates the session, sends the message, prints progress, and returns when the agent stops.
//
// The returned `stop` is one of the keys of STOPS. A caller must treat every value except
// "end_turn" as an unfinished run, whatever files the agent has written by then.
export async function runSession({
  client, agent, environmentId, title, resources, text, budgetCents,
  idleMs = 15 * 60_000, maxRefusals = 5, reconnects = 5, retryMs = 2000, log = console.error,
}) {
  const session = await client.beta.sessions.create({
    agent: { type: "agent", id: agent.id, version: agent.version },
    environment_id: environmentId,
    title,
    resources,
    budget: { type: "limit", max_list_cost: { amount: String(budgetCents), currency: "USD" } },
  });
  log(`session ${session.id} (cap ${dollars(budgetCents)})`);
  log(`watch: https://platform.claude.com/workspaces/default/agents/sessions/${session.id}`);

  const seen = new Set(), answered = new Set();
  const denied = [], blocked = [], errors = [];
  let stop = null;
  const send = (events) => client.beta.sessions.events.send(session.id, { events });
  const interrupt = async (why) => {
    stop = why;
    try {
      await send([{ type: "user.interrupt" }]);
    } catch (err) {
      log(`could not interrupt the session (${err.message}); stop it in the Console`);
    }
  };
  const deny = async (id, name) => {
    answered.add(id);
    denied.push(name);
    if (denied.length > maxRefusals) return interrupt("too_many_refusals");
    log(`  · ${name}: needs approval, refused`);
    await send([{ type: "user.tool_confirmation", tool_use_id: id, result: "deny", deny_message: DENY_MESSAGE }]);
  };

  // Handles one event once. Sets `stop` when the session has come to rest.
  const handle = async (event) => {
    if (event.id) {
      if (seen.has(event.id)) return;
      seen.add(event.id);
    }
    switch (event.type) {
      case "agent.message":
        for (const block of event.content ?? []) if (block.type === "text") log(block.text);
        break;
      case "user.tool_confirmation":
        answered.add(event.tool_use_id);
        break;
      case "agent.tool_use":
      case "agent.mcp_tool_use":
        if (event.evaluated_permission === "ask") {
          if (!answered.has(event.id)) await deny(event.id, event.name);
        } else if (event.evaluated_permission === "deny") {
          blocked.push(event.name);
          log(`  · ${event.name}: blocked by the permission check`);
        } else log(`  · ${event.name}`);
        break;
      case "session.error":
        errors.push(event.error?.message ?? event.error?.type ?? "unknown error");
        log(`  ! session error: ${errors.at(-1)}`);
        break;
      case "session.status_running":
        if (!OURS.has(stop)) stop = null; // seen while replaying history: an earlier rest was not the last
        break;
      case "session.status_idle": {
        const reason = event.stop_reason?.type ?? "unknown";
        if (reason !== "requires_action") {
          stop ??= reason;
          break;
        }
        // Waiting on us. Refuse whatever is still open; anything else cannot be answered here.
        const open = (event.stop_reason.event_ids ?? []).filter((id) => !answered.has(id));
        if (open.length === 0 && answered.size === 0) await interrupt("needs_input");
        for (const id of open) {
          if (stop) break;
          try {
            await deny(id, "a call waiting for approval");
          } catch {
            await interrupt("needs_input");
          }
        }
        break;
      }
      case "session.status_terminated":
        stop = "terminated";
        break;
    }
  };

  // One event from the stream, or NO_EVENT when nothing arrives for idleMs.
  const next = (iterator) => {
    let timer;
    const quiet = new Promise((r) => { timer = setTimeout(() => r(NO_EVENT), idleMs); });
    const step = iterator.next();
    step.catch(() => {});
    return Promise.race([step, quiet]).finally(() => clearTimeout(timer));
  };

  // From here on the session exists and may be spending: nothing below may throw past the
  // usage report, and a session nobody can follow is interrupted.
  let stream = null;
  try {
    // Open the stream before sending, or the first events are missed.
    stream = await client.beta.sessions.events.stream(session.id);
    await send([{ type: "user.message", content: [{ type: "text", text }] }]);
  } catch (err) {
    log(`  ! could not start the run: ${err.message}`);
    await interrupt("connection_lost");
  }

  for (let drops = 0; stop === null; ) {
    try {
      const iterator = stream[Symbol.asyncIterator]();
      while (stop === null) {
        const step = await next(iterator);
        if (step === NO_EVENT) {
          stream.controller?.abort?.();
          await interrupt("no_activity");
          break;
        }
        if (step.done) break;
        drops = 0;
        await handle(step.value);
      }
    } catch (err) {
      log(`  ! stream interrupted: ${err.message}`);
    }
    if (stop !== null) break;

    // The stream ended although the session had not come to rest. A stream has no replay:
    // reopen it, then read the history for whatever was sent in between.
    if (++drops > reconnects) {
      await interrupt("connection_lost");
      break;
    }
    log(`  ! connection to the session dropped; reconnecting (${drops}/${reconnects})`);
    await sleep(retryMs * drops);
    try {
      stream = await client.beta.sessions.events.stream(session.id);
      for await (const event of client.beta.sessions.events.list(session.id)) await handle(event);
    } catch (err) {
      log(`  ! could not reconnect: ${err.message}`);
    }
  }

  let usage = null;
  try {
    usage = (await client.beta.sessions.retrieve(session.id)).usage ?? null;
  } catch (err) {
    log(`could not read the session's usage: ${err.message}`);
  }
  const amount = usage?.list_cost?.amount;
  const spentCents = /^\d+$/.test(String(amount ?? "")) ? Number(amount) : null;
  return { sessionId: session.id, stop, denied, blocked, errors, usage, spentCents, budgetCents };
}

// The file the agent wrote to /mnt/session/outputs/ under exactly this name, or null.
// Output files take a moment to appear after the session goes idle.
export async function output(client, sessionId, wanted, { tries = 8, waitMs = 1500 } = {}) {
  for (let attempt = 0; attempt < tries; attempt++) {
    if (attempt) await sleep(waitMs);
    const found = [];
    for await (const f of client.beta.files.list({ scope_id: sessionId, betas: ["managed-agents-2026-04-01"] })) found.push(f);
    const file = pickOutput(found, wanted);
    if (file) return file;
  }
  return null;
}

export async function download(client, fileId) {
  const resp = await client.beta.files.download(fileId);
  return Buffer.from(await resp.arrayBuffer());
}

// Deletes the session with its event history and its copies of the mounted files.
// The session's status can lag a moment behind the stream, so a refusal is retried.
export async function deleteSession(client, sessionId, log = console.error) {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await client.beta.sessions.delete(sessionId);
      return log(`deleted session ${sessionId}`);
    } catch (err) {
      if (attempt === 4) log(`could not delete session ${sessionId} (${err.message}); delete it in the Console`);
      else await sleep(1500);
    }
  }
}

export function report({ stop, denied, blocked, errors, spentCents, budgetCents }, log = console.error) {
  if (denied.length) log(`refused ${denied.length} tool call(s) that asked for approval: ${[...new Set(denied)].join(", ")}`);
  if (blocked.length) log(`the permission check blocked ${blocked.length} tool call(s): ${[...new Set(blocked)].join(", ")}`);
  if (errors.length) log(`${errors.length} session error(s), the last: ${errors.at(-1)}`);
  if (stop !== "end_turn") log(`NOT FINISHED: ${STOPS[stop] ?? `session ended with: ${stop}`}`);
  log(spentCents === null
    ? `spent: unknown (cap ${dollars(budgetCents)}); see the session in the Console`
    : `spent ${dollars(spentCents)} at list prices (cap ${dollars(budgetCents)})`);
}
