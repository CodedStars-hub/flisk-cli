// The Build Me an App MCP: an MCP server for the Claude directory: say what app you want, get a plain-words plan and
// the exact commands to build and run it on your own computer. Read-only, no key, no storage, no model: the plan
// comes from the same planner as the demos (plan.js), so nothing is invented. MCP over HTTP, JSON-RPC 2.0, one POST per
// message, no sessions. Source of truth: the flisk repo (workers/app-builder-mcp).
import { buildPlan } from "./plan.js";
import { STARTERS } from "./starters.js";

const PROTOCOL = "2025-03-26";
// The stateless revision: no initialize handshake, and lists say how long they may be cached. A client that finds it in
// server/discover skips initialize and notifications/initialized, which saves Worker requests on every session.
const MODERN = "2026-07-28";
const VERSIONS = [MODERN, PROTOCOL];
const META_VERSION = "io.modelcontextprotocol/protocolVersion";
const META_SERVER = "io.modelcontextprotocol/serverInfo";
const CACHE_HINT = { ttlMs: 3600 * 1000, cacheScope: "public" }; // the lists change only with a deploy
const CAPABILITIES = { tools: {}, prompts: {} };
const SERVER_INFO = { name: "flisk-app-builder", title: "Build Me an App MCP", version: "1.0.0", icons: [{ src: "https://build.flisk.si/icon-512.png", mimeType: "image/png", sizes: ["512x512"] }] };
const INSTRUCTIONS =
  "plan_app turns a plain description of an app into the parts it needs and the commands to run it on the user's own computer. list_app_starters shows ready-made apps. Prompts build_my_app and pick_a_starter start those two flows.";
const CLI = "npx @flisk-sh/flisk";

const KINDS = {
  restaurant: "Restaurant booking and kitchen",
  saas: "Dashboard with billing",
  store: "Online shop",
  crud: "People list (create, edit, delete)",
  auth: "Login and reports",
};

const PART_WORDS = {
  frontend: "the website people see",
  backend: "the server behind it",
  worker: "does background jobs",
  migrator: "sets up the database",
  agent: "an AI helper",
  mcp: "tools for an AI helper",
  "bring-your-own": "a ready-made service such as a database",
};

export const TOOLS = [
  {
    name: "plan_app",
    description:
      "Plan an app from a plain description (an online shop, a website with login, a booking app, an AI helper). Returns what the app is made of in everyday words and the exact commands to build and run it on the user's own computer. Needs Docker Desktop. Nothing is created or sent anywhere.",
    inputSchema: {
      type: "object",
      properties: {
        what: { type: "string", minLength: 3, maxLength: 600, description: "What the app should do, in plain words, for example: an online shop with login and a worker" },
      },
      required: ["what"],
    },
    annotations: { title: "Plan my app", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "list_app_starters",
    description: "List the ready-made starter apps (online shop, restaurant booking, dashboard with billing, people list, login and reports) and the words that pick each one.",
    inputSchema: { type: "object", properties: {} },
    annotations: { title: "List starter apps", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
];

export const PROMPTS = [
  {
    name: "build_my_app",
    title: "Build my app",
    description: "Plan an app from what the user wants, then give the commands to run it on their own computer.",
    arguments: [{ name: "what", description: "What the app should do, in plain words", required: true }],
  },
  {
    name: "pick_a_starter",
    title: "Pick a ready-made starter",
    description: "Show the ready-made starter apps and help the user choose one.",
    arguments: [],
  },
];

const promptMessage = (text) => ({ role: "user", content: { type: "text", text } });

function getPrompt(name, args) {
  if (name === "build_my_app") {
    const what = typeof args?.what === "string" ? args.what.trim() : "";
    if (what.length < 3 || what.length > 600) return null;
    return {
      description: "Plan an app and run it on your own computer.",
      messages: [promptMessage(`Plan this app with the plan_app tool, using this description: "${what}". Show what it is made of, then the commands to run it on my computer. Nothing is created or sent.`)],
    };
  }
  if (name === "pick_a_starter") {
    return {
      description: "Choose a ready-made starter app.",
      messages: [promptMessage("Call list_app_starters, show the ready-made apps, and help me choose the one closest to what I want to build.")],
    };
  }
  return null;
}

const rpc = (id, result) => ({ jsonrpc: "2.0", id, result });
const fail = (id, code, message, data) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message, ...(data && { data }) } });
const reply = (value, isError = false) => ({ isError, content: [{ type: "text", text: JSON.stringify(value) }] });
const npx = (cmd) => cmd.replace(/^flisk /, `${CLI} `);

function planApp(args) {
  const what = typeof args?.what === "string" ? args.what.trim() : "";
  if (what.length < 3 || what.length > 600) return reply({ error: "bad_input", hint: "Say what the app should do, in 3 to 600 characters." }, true);
  const plan = buildPlan({ user: "you", q: what });
  const parts = plan.services.map((s) => ({ name: s.name, is: PART_WORDS[s.appType] ?? s.appType, detail: s.note }));
  const starter = plan.starter;
  const steps = plan.commands.filter((c) => !c.startsWith("npm install")).map(npx);
  return reply({
    you_get: parts.map((p) => `${p.name}: ${p.is}`).join("; "),
    parts,
    start_here: `${CLI} demo`,
    needs: "Docker Desktop, and Node.js for npx",
    steps,
    // flisk resource has no flag for these, so they are edits to each service.json after the commands above.
    then_edit: plan.services
      .filter((s) => (s.params && !s.scaffoldedBy) || (s.dependsOn?.length && !s.scaffoldedBy))
      .map((s) => ({ file: `services/${plan.stack}/${s.name}/service.json`, ...(s.dependsOn?.length && { dependsOn: s.dependsOn }), ...(s.params && { params: s.params }) })),
    ...(plan.integration ? { integration: plan.integration } : {}),
    ...(plan.env?.length ? { env: plan.env } : {}),
    ...(starter ? { or_start_from_a_ready_made_app: { kind: KINDS[starter] ?? starter, repo: `https://github.com/${STARTERS[starter].repo}` } } : {}),
    notes: plan.notes,
    runs_on: "your own computer; nothing is hosted for you",
  });
}

function listStarters() {
  return reply({
    starters: Object.entries(STARTERS).map(([key, s]) => ({
      kind: KINDS[key] ?? key,
      say_something_like: s.words.slice(0, 4),
      repo: `https://github.com/${s.repo}`,
      parts: s.services.map((x) => x.name),
    })),
    start_here: `${CLI} demo`,
  });
}

// Why a request that names its version in _meta cannot be answered (sent with HTTP 400), or null. Requests without one
// are from before 2026-07-28 and are answered as they always were.
function versionError({ id, method }, version, headers) {
  if (version === undefined) return null;
  const sent = headers.get("mcp-protocol-version");
  if (sent !== null && sent !== version) return fail(id, -32020, "MCP-Protocol-Version header does not match the request");
  if (!VERSIONS.includes(version)) return fail(id, -32022, "Unsupported protocol version", { supported: VERSIONS, requested: version });
  const named = headers.get("mcp-method");
  if (named !== null && named !== method) return fail(id, -32020, "Mcp-Method header does not match the request");
  return null;
}

export async function appBuilderMcpRoute(request, json) {
  const cors = { "access-control-allow-origin": "*" };
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: { ...cors, "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "content-type, mcp-protocol-version, mcp-method, mcp-name" } });
  }
  if (request.method !== "POST") return json({ error: "method_not_allowed", hint: "POST JSON-RPC 2.0 messages to /mcp" }, 405, { allow: "POST, OPTIONS" });
  let msg;
  try {
    msg = await request.json();
  } catch {
    return json(fail(null, -32700, "Parse error"), 400);
  }
  const scalarId = (v) => v === undefined || v === null || typeof v === "string" || (typeof v === "number" && Number.isFinite(v));
  if (Array.isArray(msg) || !msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string" || !scalarId(msg.id)) return json(fail(scalarId(msg?.id) ? msg?.id : null, -32600, "Invalid Request"), 400);
  const { id, method, params } = msg;
  const named = params?._meta?.[META_VERSION];
  const version = typeof named === "string" ? named : undefined;
  const refused = versionError(msg, version, request.headers);
  if (refused) return json(refused, 400);
  if (id === undefined) return new Response(null, { status: 202, headers: cors });
  const modern = (version ?? request.headers.get("mcp-protocol-version")) === MODERN;
  // 2026-07-28 wants resultType on every result and the server's name beside it; older clients get the plain result.
  const ok = (result) => json(rpc(id, modern ? { resultType: "complete", ...result, _meta: { [META_SERVER]: SERVER_INFO } } : result));
  const cached = (result) => ok(modern ? { ...result, ...CACHE_HINT } : result);
  if (method === "server/discover") {
    return json(rpc(id, { resultType: "complete", supportedVersions: VERSIONS, capabilities: CAPABILITIES, instructions: INSTRUCTIONS, _meta: { [META_SERVER]: SERVER_INFO }, ...CACHE_HINT }));
  }
  if (method === "initialize") return ok({ protocolVersion: PROTOCOL, capabilities: CAPABILITIES, serverInfo: SERVER_INFO, instructions: INSTRUCTIONS });
  if (method === "ping") return ok({});
  if (method === "tools/list") return cached({ tools: TOOLS });
  if (method === "prompts/list") return cached({ prompts: PROMPTS });
  if (method === "prompts/get") {
    const prompt = getPrompt(params?.name, params?.arguments);
    if (!prompt) return json(fail(id, -32602, `Unknown prompt or missing argument: ${params?.name}`));
    return ok(prompt);
  }
  if (method === "tools/call") {
    const name = params?.name;
    if (name === "plan_app") return ok(planApp(params?.arguments));
    if (name === "list_app_starters") return ok(listStarters());
    return json(fail(id, -32602, `Unknown tool: ${name}`));
  }
  return json(fail(id, -32601, `Method not found: ${method}`));
}
