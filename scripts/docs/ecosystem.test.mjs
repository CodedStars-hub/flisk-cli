// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  buildReadmeAlt,
  buildSvgDesc,
  collectEcosystemData,
  extractReadmeAlt,
  parseFrameworkIds,
  parseResourceHelpList,
  parseSummaryCounts,
  renderEcosystemSvg,
  runEcosystemSync,
} from "./ecosystem.mjs";

test("parseResourceHelpList and parseFrameworkIds parse CLI output cleanly", () => {
  const help = [
    "  -t, --type <type>       Resource type: backend, frontend, worker,",
    '                          storage, mail, payment, sdk (default: "backend")',
    "  --language <id>         Backend language: bun (default), python, go, rust,",
    "                          node",
    "  -s, --stack <stack>     Stack name",
  ].join("\n");

  assert.deepEqual(
    parseResourceHelpList(help, /-t, --type <type>\s+Resource type:\s*([\s\S]*?)(?:\(default:|\n\s+--)/),
    ["backend", "frontend", "worker", "storage", "mail", "payment", "sdk"],
  );
  assert.deepEqual(
    parseResourceHelpList(help, /--language <id>\s+Backend language:\s*([\s\S]*?)(?:\n\s+-|\n\n)/),
    ["bun", "python", "go", "rust", "node"],
  );
  assert.deepEqual(
    parseFrameworkIds("Listing frameworks.\nhono\tBun + Hono\nexpress\tBun + Express\n"),
    ["hono", "express"],
  );
});

test("parseSummaryCounts catches arithmetic mismatches like 79 != 77 (#268)", () => {
  const broken =
    "flisk up runs 77 building blocks: 5 languages, 10 web frameworks, 10 API frameworks, 10 resource types, 8 data and AI services, 25 MCP tools and 11 starter projects";
  const parsed = parseSummaryCounts(broken);
  assert.equal(parsed.total, 77);
  assert.equal(parsed.sum, 79);
  assert.notEqual(parsed.total, parsed.sum);
});

test("ecosystem.svg and README.md alt text agree with each other, live CLI, and source registries (#268)", async () => {
  const cliResult = await runEcosystemSync({ check: true, mode: "cli" });
  assert.equal(cliResult.ok, true, cliResult.problems.join("\n"));
  const sourceResult = await runEcosystemSync({ check: true, mode: "source" });
  assert.equal(sourceResult.ok, true, sourceResult.problems.join("\n"));
  assert.deepEqual(sourceResult.data, cliResult.data);

  assert.equal(cliResult.data.counts.resourceTypes, 13);
  assert.equal(cliResult.data.counts.mcpTools, 25);
  assert.equal(cliResult.data.counts.starterProjects, 17);
  assert.equal(cliResult.data.counts.dataAndAiServices, 11);
  assert.equal(cliResult.data.total, 93);

  const readme = readFileSync(new URL("../../README.md", import.meta.url), "utf8");
  const svg = readFileSync(new URL("../../docs/assets/ecosystem.svg", import.meta.url), "utf8");
  const altCounts = parseSummaryCounts(extractReadmeAlt(readme));
  const descMatch = /<desc id="d">([\s\S]*?)<\/desc>/.exec(svg);
  assert.ok(descMatch, "ecosystem.svg must have a <desc id=\"d\">");
  const svgCounts = parseSummaryCounts(descMatch[1]);

  assert.equal(altCounts.total, altCounts.sum);
  assert.deepEqual(altCounts, svgCounts);
  assert.match(svg, />storage<\/text>/);
  assert.match(svg, />mail<\/text>/);
  assert.match(svg, />payment<\/text>/);
  assert.match(svg, />MySQL<\/text>/);
  assert.match(svg, />MongoDB<\/text>/);
  assert.match(svg, />ClickHouse<\/text>/);
  assert.match(svg, />wait<\/text>/);
  assert.match(svg, />tool_add<\/text>/);
  assert.match(svg, />swarm<\/text>/);
  assert.match(svg, />next-postgres<\/text>/);
});

test("renderEcosystemSvg and buildReadmeAlt recompute totals when CLI data changes", async () => {
  const svg = readFileSync(new URL("../../docs/assets/ecosystem.svg", import.meta.url), "utf8");
  const data = await collectEcosystemData({
    runCli: (args) => {
      if (args[0] === "resource" && args[1] === "--help") {
        return [
          "  -t, --type <type>       Resource type: backend, frontend (default: \"backend\")",
          "  --language <id>         Backend language: bun (default), python",
          "  --image <name>          inference defaults to ollama/ollama",
          "  -s, --stack <stack>     Stack",
        ].join("\n");
      }
      if (args[0] === "resource" && args[2] === "frontend") return "react\tReact\n";
      if (args[0] === "resource" && args[2] === "backend") return "hono\tHono\n";
      if (args[0] === "resource" && args[2] === "database") return "postgres\tPostgres\n";
      if (args[0] === "resource" && args[2] === "queue") return "nats\tNATS\n";
      if (args[0] === "resource" && args[2] === "storage") return "minio\tMinIO\n";
      if (args[0] === "project") return JSON.stringify({ data: { templates: [{ key: "demo" }] } });
      throw new Error(`unexpected args: ${args.join(" ")}`);
    },
    loadMcpToolNames: async () => ["up", "down"],
  });

  // 2 languages + 1 web + 2 API (hono + FastAPI) + 2 types + 4 data (postgres, nats, minio, ollama) + 2 mcp + 1 starter = 14
  assert.equal(data.total, 14);
  const alt = buildReadmeAlt(data);
  const desc = buildSvgDesc(data);
  assert.deepEqual(parseSummaryCounts(alt), parseSummaryCounts(desc));
  assert.equal(parseSummaryCounts(alt).total, 14);
  const rendered = renderEcosystemSvg(data, svg);
  assert.match(rendered, /· 14 building blocks, one command/);
});
