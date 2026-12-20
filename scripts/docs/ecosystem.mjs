// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
// Generates and verifies docs/assets/ecosystem.svg and the ecosystem alt text in README.md
// from the live CLI registries (flisk resource, flisk project --list --json, MCP TOOL_TABLE) (#268).
// Usage:
//   node scripts/docs/ecosystem.mjs          # regenerate docs/assets/ecosystem.svg and README.md alt text
//   node scripts/docs/ecosystem.mjs --check  # fail if SVG or README alt text differs from CLI registries
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SVG_PATH = path.join(ROOT, "docs", "assets", "ecosystem.svg");
const README_PATH = path.join(ROOT, "README.md");

const LANGUAGE_LABELS = {
  bun: "Bun",
  node: "Node.js",
  python: "Python",
  go: "Go",
  rust: "Rust",
  rattle: "Rattle",
};
const LANGUAGE_ORDER = ["bun", "node", "python", "go", "rust", "rattle"];

const FRONTEND_LABELS = {
  react: "React",
  vue: "Vue",
  svelte: "Svelte",
  solid: "Solid",
  preact: "Preact",
  qwik: "Qwik",
  lit: "Lit",
  next: "Next.js",
  "tanstack-router": "TanStack Router",
  vanilla: "vanilla TS",
};
const FRONTEND_ORDER = [
  "react",
  "vue",
  "svelte",
  "solid",
  "preact",
  "qwik",
  "lit",
  "next",
  "tanstack-router",
  "vanilla",
];

const BACKEND_LABELS = {
  hono: "Hono",
  express: "Express",
  elysia: "Elysia",
  fastify: "Fastify",
  nestjs: "NestJS",
  koa: "Koa",
  h3: "h3",
};
const BACKEND_ORDER = ["hono", "express", "elysia", "fastify", "nestjs", "koa", "h3"];
const NON_JS_LANGUAGE_FRAMEWORKS = {
  python: "FastAPI",
  rust: "axum",
  go: "Go net/http",
  rattle: "Rattle std::net",
};
const NON_JS_LANGUAGE_ORDER = ["python", "rust", "go", "rattle"];
/**
 * Framework ids that are an alias for a language backend (`--framework fastapi` is `--language python`, #548).
 * `flisk resource --frameworks` lists them but the language row already counts that framework, so counting
 * the alias too would make the CLI mode (92) disagree with the source mode (91) used in CI Quick checks.
 */
const LANGUAGE_ALIAS_FRAMEWORKS = new Set(["fastapi"]);

const RESOURCE_TYPE_ORDER = [
  "backend",
  "frontend",
  "worker",
  "agent",
  "mcp",
  "inference",
  "database",
  "queue",
  "storage",
  "mail",
  "payment",
  "sdk",
  "bring-your-own",
];

const DATA_SERVICE_LABELS = {
  postgres: "Postgres",
  redis: "Redis",
  qdrant: "Qdrant",
  minio: "MinIO",
  mlflow: "MLflow",
  nats: "NATS",
  rabbitmq: "RabbitMQ",
  ollama: "Ollama",
  mysql: "MySQL",
  mongodb: "MongoDB",
  clickhouse: "ClickHouse",
};
const DATA_SERVICE_ORDER = [
  "postgres",
  "redis",
  "qdrant",
  "minio",
  "mlflow",
  "nats",
  "rabbitmq",
  "ollama",
  "mysql",
  "mongodb",
  "clickhouse",
];

const MCP_TOOL_ORDER = [
  "up",
  "down",
  "status",
  "wait",
  "logs",
  "doctor",
  "resource_create",
  "resource_list",
  "resource_restart",
  "resource_run",
  "tool_add",
  "project_init",
  "project_import",
  "project_info",
  "project_eject",
  "project_templates",
  "stack_list",
  "stack_assign",
  "agent_list",
  "agent_sessions",
  "config_verify",
  "config_explain",
  "config_regenerate",
  "network_list",
  "runtime_check",
];

const STARTER_ORDER = [
  "demo",
  "fullstack",
  "saas",
  "ecommerce",
  "agent-stack",
  "restaurant",
  "erp",
  "portal",
  "user-management",
  "launch",
  "example",
  "swarm",
  "security",
  "super-agent",
  "langgraph",
  "tool-loop",
  "next-postgres",
];

function orderIds(ids, preferredOrder) {
  const unique = [...new Set(ids)];
  const rank = new Map(preferredOrder.map((id, i) => [id, i]));
  return unique.sort((a, b) => {
    const ra = rank.has(a) ? rank.get(a) : Number.MAX_SAFE_INTEGER;
    const rb = rank.has(b) ? rank.get(b) : Number.MAX_SAFE_INTEGER;
    return ra !== rb ? ra - rb : a.localeCompare(b);
  });
}

function defaultRunCli(args, root = ROOT) {
  return execFileSync(process.execPath, [path.join(root, "cli", "bin", "flisk.js"), ...args], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/** Parses comma-separated option values from `flisk resource --help` (handles line wrapping). */
export function parseResourceHelpList(helpText, pattern) {
  const match = pattern.exec(helpText);
  if (!match) throw new Error(`Could not parse list matching ${pattern} from flisk resource --help`);
  return match[1]
    .replace(/\([^)]*\)/g, "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

/** Parses the first tab-separated column from `flisk resource --type <t> --frameworks`. */
export function parseFrameworkIds(output) {
  return output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && line.includes("\t"))
    .map((line) => line.split("\t")[0].trim())
    .filter(Boolean);
}

async function defaultLoadMcpToolNames(root = ROOT) {
  const toolsUrl = pathToFileURL(path.join(root, "cli", "dist", "mcp", "tools.js")).href;
  const mod = await import(toolsUrl);
  return mod.TOOL_TABLE.map((entry) => entry.name);
}

export function hasCliDependencies(root = ROOT) {
  return (
    existsSync(path.join(root, "cli", "node_modules", "commander", "package.json")) ||
    existsSync(path.join(root, "node_modules", "commander", "package.json"))
  );
}

function sliceBetween(text, start, end, label) {
  const from = text.indexOf(start);
  if (from < 0) throw new Error(`Could not find "${start}" in ${label}`);
  const after = from + start.length;
  const to = end ? text.indexOf(end, after) : -1;
  return to < 0 ? text.slice(after) : text.slice(after, to);
}

function extractTsStringArray(text, exportName, label) {
  const body = sliceBetween(text, `export const ${exportName}`, "] as const", label);
  return [...body.matchAll(/"([a-z0-9-]+)"/g)].map((m) => m[1]);
}

function extractTsObjectKeys(text, exportName, label) {
  const body = sliceBetween(text, `export const ${exportName}`, "\n};", label);
  return [...body.matchAll(/(?:^|\n)  "?([a-z0-9-]+)"?\s*:/g)].map((m) => m[1]);
}

function collectRawFromSource(root = ROOT) {
  const read = (rel) => readFileSync(path.join(root, rel), "utf8");

  const langSrc = read("cli/src/backend-languages/registry.ts");
  const frontendSrc = read("cli/src/frontend-frameworks/registry.ts");
  const backendSrc = read("cli/src/backend-frameworks/registry.ts");
  const appTypesSrc = read("cli/src/types/app-types.ts");
  const infraSrc = read("cli/src/types/infra.ts");
  const resourceCmdSrc = read("cli/src/commands/resource.ts");
  const mcpTableSrc = read("cli/src/mcp/tools/table.ts");
  const templatesSrc = read("cli/src/utils/project-templates.ts");

  const stringConstants = new Map(
    [...infraSrc.matchAll(/export const ([A-Z0-9_]+)\s*=\s*"([^"]+)";/g)].map((m) => [m[1], m[2]]),
  );
  const creatableTypes = extractTsStringArray(appTypesSrc, "CREATABLE_RESOURCE_TYPES", "app-types.ts");
  const createTypeBody = sliceBetween(infraSrc, "export const RESOURCE_CREATE_TYPE_VALUES", "] as const", "infra.ts");
  const createTypeRefs = [...createTypeBody.matchAll(/\b([A-Z][A-Z0-9_]+)\b/g)]
    .map((m) => m[1])
    .filter((name) => name !== "CREATABLE_RESOURCE_TYPES")
    .map((name) => {
      const value = stringConstants.get(name);
      if (!value) throw new Error(`Unknown constant ${name} in RESOURCE_CREATE_TYPE_VALUES`);
      return value;
    });

  const databaseFramework = stringConstants.get("DATABASE_FRAMEWORK");
  if (!databaseFramework) throw new Error("Missing DATABASE_FRAMEWORK in cli/src/types/infra.ts");

  const mcpBody = sliceBetween(mcpTableSrc, "export const TOOL_TABLE", null, "mcp/tools/table.ts");
  const mcpToolNames = [...mcpBody.matchAll(/(?:^|\n)    name:\s*"([a-z0-9_]+)"/g)].map((m) => m[1]);

  return {
    languageIds: extractTsObjectKeys(langSrc, "BACKEND_LANGUAGES", "backend-languages/registry.ts"),
    frontendIds: extractTsObjectKeys(frontendSrc, "FRONTEND_FRAMEWORKS", "frontend-frameworks/registry.ts"),
    backendIds: extractTsObjectKeys(backendSrc, "BACKEND_FRAMEWORKS", "backend-frameworks/registry.ts"),
    resourceTypeIds: [...creatableTypes, ...createTypeRefs, "sdk"],
    databaseIds: [databaseFramework, ...extractTsStringArray(infraSrc, "DATABASE_INFRA_FRAMEWORKS", "infra.ts")],
    queueIds: extractTsStringArray(infraSrc, "QUEUE_FRAMEWORKS", "infra.ts"),
    storageIds: extractTsStringArray(infraSrc, "STORAGE_FRAMEWORKS", "infra.ts"),
    inferenceServices: /ollama\/ollama/i.test(resourceCmdSrc) ? ["ollama"] : [],
    mcpToolNames,
    starterIds: extractTsObjectKeys(templatesSrc, "PROJECT_TEMPLATES", "project-templates.ts"),
  };
}

async function collectRawFromCli({ root, runCli, loadMcpToolNames }) {
  const resourceHelp = runCli(["resource", "--help"]);
  const projectList = JSON.parse(runCli(["project", "--list", "--json"]));
  return {
    languageIds: parseResourceHelpList(
      resourceHelp,
      /--language <id>\s+Backend language:\s*([\s\S]*?)(?:\n\s+-|\n\n)/,
    ),
    resourceTypeIds: parseResourceHelpList(
      resourceHelp,
      /-t, --type <type>\s+Resource type:\s*([\s\S]*?)(?:\(default:|\n\s+--)/,
    ),
    frontendIds: parseFrameworkIds(runCli(["resource", "--type", "frontend", "--frameworks"])),
    backendIds: parseFrameworkIds(runCli(["resource", "--type", "backend", "--frameworks"])),
    databaseIds: parseFrameworkIds(runCli(["resource", "--type", "database", "--frameworks"])),
    queueIds: parseFrameworkIds(runCli(["resource", "--type", "queue", "--frameworks"])),
    storageIds: parseFrameworkIds(runCli(["resource", "--type", "storage", "--frameworks"])),
    inferenceServices: /ollama\/ollama/i.test(resourceHelp) ? ["ollama"] : [],
    mcpToolNames: await loadMcpToolNames(),
    starterIds: (projectList?.data?.templates ?? []).map((tpl) => tpl.key),
  };
}

/**
 * Reads every ecosystem category from the built CLI and MCP tool registry (when node_modules are installed),
 * or directly from the TypeScript registry sources on a zero-dependency checkout (e.g. CI Quick checks).
 */
export async function collectEcosystemData({
  root = ROOT,
  mode = "auto",
  runCli,
  loadMcpToolNames,
} = {}) {
  const useCli =
    mode === "cli" ||
    (mode !== "source" && (Boolean(runCli) || Boolean(loadMcpToolNames) || hasCliDependencies(root)));

  const raw = useCli
    ? await collectRawFromCli({
        root,
        runCli: runCli ?? ((args) => defaultRunCli(args, root)),
        loadMcpToolNames: loadMcpToolNames ?? (() => defaultLoadMcpToolNames(root)),
      })
    : collectRawFromSource(root);

  const languageIds = orderIds(raw.languageIds, LANGUAGE_ORDER);
  const resourceTypeIds = orderIds(raw.resourceTypeIds, RESOURCE_TYPE_ORDER);
  const frontendIds = orderIds(raw.frontendIds, FRONTEND_ORDER);
  const backendIds = orderIds(
    raw.backendIds.filter((id) => !LANGUAGE_ALIAS_FRAMEWORKS.has(id)),
    BACKEND_ORDER,
  );
  const nonJsLangIds = orderIds(
    languageIds.filter((lang) => lang !== "bun" && lang !== "node"),
    NON_JS_LANGUAGE_ORDER,
  );
  const dataServiceIds = orderIds(
    [...raw.databaseIds, ...raw.queueIds, ...raw.storageIds, ...raw.inferenceServices],
    DATA_SERVICE_ORDER,
  );
  const mcpToolNames = orderIds(raw.mcpToolNames, MCP_TOOL_ORDER);
  const starterIds = orderIds(raw.starterIds, STARTER_ORDER);

  const rows = [
    {
      id: "lang",
      y: 110,
      label: "languages",
      altLabel: "languages",
      items: languageIds.map((id) => LANGUAGE_LABELS[id] ?? id),
    },
    {
      id: "web",
      y: 145,
      label: "web frameworks",
      altLabel: "web frameworks",
      items: frontendIds.map((id) => FRONTEND_LABELS[id] ?? id),
    },
    {
      id: "api",
      y: 180,
      label: "API frameworks",
      altLabel: "API frameworks",
      items: [
        ...backendIds.map((id) => BACKEND_LABELS[id] ?? id),
        ...nonJsLangIds.map((id) => NON_JS_LANGUAGE_FRAMEWORKS[id] ?? id),
      ],
    },
    {
      id: "type",
      y: 215,
      label: "resource types",
      altLabel: "resource types",
      items: resourceTypeIds,
    },
    {
      id: "data",
      y: 250,
      label: "data &amp; AI services",
      altLabel: "data and AI services",
      items: dataServiceIds.map((id) => DATA_SERVICE_LABELS[id] ?? id),
    },
    {
      id: "mcp",
      y: 285,
      label: "MCP tools",
      altLabel: "MCP tools",
      items: mcpToolNames,
    },
    {
      id: "tpl",
      y: 320,
      label: "starter projects",
      altLabel: "starter projects",
      items: starterIds,
    },
  ];

  const counts = {
    languages: rows[0].items.length,
    webFrameworks: rows[1].items.length,
    apiFrameworks: rows[2].items.length,
    resourceTypes: rows[3].items.length,
    dataAndAiServices: rows[4].items.length,
    mcpTools: rows[5].items.length,
    starterProjects: rows[6].items.length,
  };
  const total = Object.values(counts).reduce((sum, value) => sum + value, 0);

  return { rows, counts, total };
}

function escapeXml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function chipWidth(text) {
  return 16 + text.length * 7.225;
}

function renderRowStyles(rows) {
  const gap = 7;
  return rows
    .map((row, index) => {
      const cycleW = row.items.reduce((sum, item) => sum + chipWidth(item) + gap, 0);
      const duration = Math.max(6.0, cycleW / 46).toFixed(1);
      const reverse = index % 2 === 1;
      const fromX = reverse ? `-${cycleW.toFixed(1)}px` : "0.0px";
      const toX = reverse ? "0.0px" : `-${cycleW.toFixed(1)}px`;
      const odoY = row.items.length * 22;
      const delay = (index * 0.12).toFixed(2);
      return [
        `    .m-${row.id} { animation: m-${row.id} ${duration}s linear infinite; }`,
        `    @keyframes m-${row.id} { from { transform: translateX(${fromX}); } to { transform: translateX(${toX}); } }`,
        `    .o-${row.id} { animation: o-${row.id} 12.0s cubic-bezier(.2,.7,.2,1) infinite; animation-delay: ${delay}s; }`,
        `    @keyframes o-${row.id} { 0% { transform: translateY(${odoY}px); } 14%, 100% { transform: translateY(0); } }`,
      ].join("\n");
    })
    .join("\n");
}

function renderRowsMarkup(rows) {
  const startX = 406.0;
  const gap = 7;
  return rows
    .map((row) => {
      const count = row.items.length;
      const odoTexts = Array.from({ length: count + 1 }, (_, i) => {
        const y = 16 - i * 22;
        return `<text class="count" x="270" y="${y}" text-anchor="end">${count - i}</text>`;
      }).join("");
      const cycleW = row.items.reduce((sum, item) => sum + chipWidth(item) + gap, 0);
      const copies = Math.max(3, Math.ceil(1100 / cycleW) + 1);
      const chips = [];
      let x = startX;
      for (let copy = 0; copy < copies; copy += 1) {
        for (const item of row.items) {
          const w = chipWidth(item);
          chips.push(
            `    <g class="chip"><rect x="${x.toFixed(1)}" y="${row.y}" width="${w.toFixed(1)}" height="22" rx="11"/><text x="${(x + 8).toFixed(1)}" y="${row.y + 15}">${escapeXml(item)}</text></g>`,
          );
          x += w + gap;
        }
      }
      return [
        `  <g clip-path="url(#odo)" transform="translate(0 ${row.y})"><g class="o-${row.id}">${odoTexts}</g></g>`,
        `  <text class="what" x="276" y="${row.y + 15}">${row.label}</text>`,
        `  <g mask="url(#fade)"><g class="m-${row.id}">`,
        ...chips,
        "  </g></g>",
      ].join("\n");
    })
    .join("\n");
}

/** Builds the canonical summary clause shared by the SVG <desc> and README alt text. */
export function buildSummaryClause({ counts, total }) {
  return (
    `${total} building blocks: ${counts.languages} languages, ${counts.webFrameworks} web frameworks, ` +
    `${counts.apiFrameworks} API frameworks, ${counts.resourceTypes} resource types, ` +
    `${counts.dataAndAiServices} data and AI services, ${counts.mcpTools} MCP tools and ` +
    `${counts.starterProjects} starter projects`
  );
}

export function buildSvgDesc(data) {
  return (
    "Bring an app written in Rust, Go, Python, TypeScript, JavaScript, JVM, Ruby or PHP, " +
    `from a Compose file, a Tiltfile, a Dockerfile or any image. Flisk runs ${buildSummaryClause(data)}. ` +
    "Export writes render.yaml and wrangler.toml and never deploys. A radar finds and checks every running part."
  );
}

export function buildReadmeAlt(data) {
  return (
    "The Flisk ecosystem: bring an app (Rust, Go, Python, TypeScript, JVM, Ruby, PHP) " +
    `from a Compose file, a Tiltfile, a Dockerfile or any image; flisk up runs ${buildSummaryClause(data)}; ` +
    "export writes render.yaml or wrangler.toml; a radar watches every running part"
  );
}

/** Updates an existing ecosystem.svg document with fresh CLI counts, odometers, and chips. */
export function renderEcosystemSvg(data, existingSvg) {
  let out = existingSvg;
  const descRe = /<desc id="d">[\s\S]*?<\/desc>/;
  if (!descRe.test(out)) throw new Error("ecosystem.svg is missing <desc id=\"d\">");
  out = out.replace(descRe, `<desc id="d">${escapeXml(buildSvgDesc(data))}</desc>`);

  const styleRe = /    \.m-lang \{[\s\S]*?(?=\n    @media \(prefers-color-scheme: dark\))/;
  if (!styleRe.test(out)) throw new Error("ecosystem.svg is missing marquee/odometer CSS block");
  out = out.replace(styleRe, renderRowStyles(data.rows));

  out = out.replace(
    /<!-- 2\. Flisk: \d+ building blocks, each row counted from the CLI source -->/,
    `<!-- 2. Flisk: ${data.total} building blocks, each row counted from the CLI source -->`,
  );
  out = out.replace(
    /· \d+ building blocks, one command/,
    `· ${data.total} building blocks, one command`,
  );

  const rowsRe =
    /  <g clip-path="url\(#odo\)" transform="translate\(0 110\)">[\s\S]*?(?=\n  <text class="cmd" x="242" y="376">)/;
  if (!rowsRe.test(out)) throw new Error("ecosystem.svg is missing rows markup block");
  out = out.replace(rowsRe, renderRowsMarkup(data.rows));

  return out;
}

const README_IMG_RE = /(<img src="docs\/assets\/ecosystem\.svg" alt=")([^"]*)(")/;

export function extractReadmeAlt(readmeText) {
  const match = README_IMG_RE.exec(readmeText);
  if (!match) throw new Error("README.md is missing <img src=\"docs/assets/ecosystem.svg\" alt=\"...\">");
  return match[2];
}

export function updateReadmeAlt(readmeText, altText) {
  if (!README_IMG_RE.test(readmeText)) {
    throw new Error("README.md is missing <img src=\"docs/assets/ecosystem.svg\" alt=\"...\">");
  }
  return readmeText.replace(README_IMG_RE, `$1${altText}$3`);
}

const COUNTS_CLAUSE_RE =
  /(\d+) building blocks: (\d+) languages, (\d+) web frameworks, (\d+) API frameworks, (\d+) resource types, (\d+) data and AI services, (\d+) MCP tools and (\d+) starter projects/;

/** Parses counts from an SVG <desc> or README alt text string and validates internal arithmetic. */
export function parseSummaryCounts(text) {
  const match = COUNTS_CLAUSE_RE.exec(text);
  if (!match) return null;
  const [
    ,
    total,
    languages,
    webFrameworks,
    apiFrameworks,
    resourceTypes,
    dataAndAiServices,
    mcpTools,
    starterProjects,
  ] = match.map(Number);
  const sum =
    languages +
    webFrameworks +
    apiFrameworks +
    resourceTypes +
    dataAndAiServices +
    mcpTools +
    starterProjects;
  return {
    total,
    sum,
    counts: {
      languages,
      webFrameworks,
      apiFrameworks,
      resourceTypes,
      dataAndAiServices,
      mcpTools,
      starterProjects,
    },
  };
}

export async function runEcosystemSync({ check = false, root = ROOT, ...deps } = {}) {
  const svgPath = path.join(root, "docs", "assets", "ecosystem.svg");
  const readmePath = path.join(root, "README.md");
  const currentSvg = readFileSync(svgPath, "utf8");
  const currentReadme = readFileSync(readmePath, "utf8");

  const data = await collectEcosystemData({ root, ...deps });
  const expectedSvg = renderEcosystemSvg(data, currentSvg);
  const expectedAlt = buildReadmeAlt(data);
  const expectedReadme = updateReadmeAlt(currentReadme, expectedAlt);

  if (check) {
    const problems = [];
    const currentAlt = extractReadmeAlt(currentReadme);
    const altParsed = parseSummaryCounts(currentAlt);
    if (!altParsed) {
      problems.push("README.md ecosystem alt text does not match the expected count format");
    } else if (altParsed.total !== altParsed.sum) {
      problems.push(
        `README.md ecosystem alt text total (${altParsed.total}) does not equal sum of parts (${altParsed.sum})`,
      );
    }
    if (currentAlt !== expectedAlt) {
      problems.push(`README.md ecosystem alt text is out of date:\n  have: ${currentAlt}\n  want: ${expectedAlt}`);
    }
    if (currentSvg !== expectedSvg) {
      problems.push(
        `docs/assets/ecosystem.svg is out of date (expected ${buildSummaryClause(data)}); run: node scripts/docs/ecosystem.mjs`,
      );
    }
    return { ok: problems.length === 0, problems, data };
  }

  writeFileSync(svgPath, expectedSvg);
  writeFileSync(readmePath, expectedReadme);
  return { ok: true, problems: [], data };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes("--check");
  runEcosystemSync({ check })
    .then(({ ok, problems, data }) => {
      if (!ok) {
        for (const problem of problems) console.error(`ecosystem: ${problem}`);
        process.exitCode = 1;
        return;
      }
      const verb = check ? "Ecosystem SVG and README alt text match CLI" : "Updated ecosystem SVG and README alt text";
      console.log(`${verb}: ${buildSummaryClause(data)}.`);
    })
    .catch((err) => {
      const safeMessage = String(err?.message ?? err).replace(/[\r\n]+/g, " ");
      console.error(`ecosystem: ${safeMessage}`);
      process.exitCode = 1;
    });
}
