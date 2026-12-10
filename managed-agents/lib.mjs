// Shared by extract.mjs and ask.mjs: run one Managed Agents session to the end and fetch what it wrote.
import Anthropic from "@anthropic-ai/sdk";
import { createReadStream, readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

// Credentials come from the environment or from `ant auth login`; none are stored in this project.
export const client = new Anthropic();

// IDs written by `ant apply`. Re-run `ant apply` after editing an agent.md or environment.yaml.
export function resource(path) {
  const lock = join(ROOT, "claude-lock.json");
  if (!existsSync(lock)) throw new Error("claude-lock.json not found: run `ant apply` on the files in managed-agents/ first");
  const entry = JSON.parse(readFileSync(lock, "utf8")).resources?.[path];
  if (!entry?.id) throw new Error(`${path} is not in claude-lock.json: run \`ant apply ${path}\``);
  return entry;
}

export async function upload(path, mountPath) {
  const file = await client.beta.files.upload({ file: createReadStream(path) });
  return { type: "file", file_id: file.id, mount_path: mountPath };
}

const cents = (dollars) => String(Math.round(Number(dollars) * 100));

// Creates the session, sends the events, prints progress, and returns when the agent stops.
export async function runSession({ agentPath, environmentPath, title, resources, events, budgetDollars }) {
  const agent = resource(agentPath);
  const session = await client.beta.sessions.create({
    agent: { type: "agent", id: agent.id, version: agent.version },
    environment_id: resource(environmentPath).id,
    title,
    resources,
    budget: { type: "limit", max_list_cost: { amount: cents(budgetDollars), currency: "USD" } },
  });
  console.error(`session ${session.id} (cap $${Number(budgetDollars).toFixed(2)})`);
  console.error(`watch: https://platform.claude.com/workspaces/default/agents/sessions/${session.id}`);

  // Open the stream before sending, or the first events are missed.
  const stream = await client.beta.sessions.events.stream(session.id);
  await client.beta.sessions.events.send(session.id, { events });

  let stop = "unknown";
  const denied = [];
  loop: for await (const event of stream) {
    switch (event.type) {
      case "agent.message":
        for (const block of event.content) if (block.type === "text") process.stderr.write(block.text + "\n");
        break;
      case "agent.tool_use":
      case "agent.mcp_tool_use":
        if (event.evaluated_permission === "ask") {
          // Nobody is watching this run, so a call that needs approval is refused.
          denied.push(event.name);
          await client.beta.sessions.events.send(session.id, {
            events: [{ type: "user.tool_confirmation", tool_use_id: event.id, result: "deny" }],
          });
        } else {
          process.stderr.write(`  · ${event.name}\n`);
        }
        break;
      case "session.status_idle":
        if (event.stop_reason.type === "requires_action") break; // waiting on the confirmation just sent
        stop = event.stop_reason.type;
        break loop;
      case "session.status_terminated":
        stop = "terminated";
        break loop;
    }
  }
  const final = await client.beta.sessions.retrieve(session.id);
  return { sessionId: session.id, stop, denied, usage: final.usage };
}

// Files the agent wrote to /mnt/session/outputs/. They take a moment to appear after the session goes idle.
export async function outputs(sessionId) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const found = [];
    for await (const f of client.beta.files.list({ scope_id: sessionId, betas: ["managed-agents-2026-04-01"] })) found.push(f);
    if (found.length > 0) return found;
    await new Promise((r) => setTimeout(r, 1500));
  }
  return [];
}

export async function download(fileId) {
  const resp = await client.beta.files.download(fileId);
  return Buffer.from(await resp.arrayBuffer());
}

export function report({ stop, denied, usage }) {
  if (denied.length) console.error(`refused ${denied.length} tool call(s) that asked for approval: ${[...new Set(denied)].join(", ")}`);
  if (stop === "budget_reached") console.error("stopped at the spending cap before finishing");
  else if (stop !== "end_turn") console.error(`session ended with: ${stop}`);
  console.error(`usage: ${JSON.stringify(usage)}`);
}
