// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { runCommandInProcess } from "../../test-support/run-in-process.js";
import { createTempProject, type TempProjectSpec } from "../../test-support/temp-project.js";

const promptMocks = vi.hoisted(() => ({
  promptSelect: vi.fn(),
  promptText: vi.fn(),
  promptConfirm: vi.fn(),
  promptMultiSelect: vi.fn(),
}));
vi.mock("../../utils/prompt.js", () => promptMocks);

const PROJECT_JSON = {
  version: "1.0.0",
  project: { name: "shop", version: "1.0.0" },
  discovery: { paths: ["services/**"] },
};

const NATIVE_WEB = { appType: "frontend", command: "npm run dev", port: 3000 };
const NATIVE_API = { appType: "backend", command: "node server.js", port: 4000 };

function nativeProjectSpec(extra?: TempProjectSpec): TempProjectSpec {
  return {
    projectJson: PROJECT_JSON,
    stacks: { app: { web: NATIVE_WEB, api: NATIVE_API } },
    ...extra,
  };
}

// Commander keeps option values between parses of one command instance, so each run imports the command again.
async function runResource(root: string, args: string[]) {
  vi.resetModules();
  const { resourceCommand } = await import("../resource.js");
  const { clearDiscoveryCache } = await import("../../utils/discovery-context.js");
  clearDiscoveryCache();
  const result = await runCommandInProcess(resourceCommand, args, root);
  clearDiscoveryCache();
  return result;
}

function createdManifest(root: string, name: string) {
  return JSON.parse(
    readFileSync(join(root, "services", "app", name, "service.json"), "utf8"),
  ) as Record<string, unknown>;
}

// #995: `flisk resource <name> --yes` in a local-processes project scaffolded a Dockerfile service, and
// `flisk up` then refused the mixed runtimes for the whole project. The scaffold now follows the project
// runtime: local by default in a local project, Docker by default elsewhere, and an explicit --docker in
// a local project is refused before anything is written.
describe("resource in a local-processes project (#995)", () => {
  it("scaffolds a local backend by default and says so", async () => {
    const root = createTempProject(nativeProjectSpec());
    const result = await runResource(root, ["probe-api", "--yes"]);

    expect(result.status ?? 0).toBe(0);
    expect(result.stdout).toContain("runs as local processes");
    expect(result.stdout).toContain("scaffolding probe-api as a local process");
    expect(result.stdout).not.toContain("Delete it and run again");
    expect(result.stdout).toContain("flisk up app");
    expect(existsSync(join(root, "services", "app", "probe-api", "Dockerfile"))).toBe(false);
    expect(createdManifest(root, "probe-api").command).toBeTypeOf("string");
  });

  it("scaffolds a local frontend by default", async () => {
    const root = createTempProject(nativeProjectSpec());
    const result = await runResource(root, ["probe-web", "--type", "frontend", "--yes"]);

    expect(result.status ?? 0).toBe(0);
    expect(result.stdout).toContain("scaffolding probe-web as a local process");
    expect(result.stdout).toContain("flisk up app");
    expect(existsSync(join(root, "services", "app", "probe-web", "Dockerfile"))).toBe(false);
    expect(createdManifest(root, "probe-web").command).toBeTypeOf("string");
  });

  it("scaffolds a local agent by default", async () => {
    const root = createTempProject(nativeProjectSpec());
    const result = await runResource(root, ["probe-bot", "--type", "agent", "--yes"]);

    expect(result.status ?? 0).toBe(0);
    expect(result.stdout).toContain("scaffolding probe-bot as a local process");
    expect(result.stdout).toContain("flisk up app");
    expect(existsSync(join(root, "services", "app", "probe-bot", "Dockerfile"))).toBe(false);
    expect(createdManifest(root, "probe-bot").command).toBeTypeOf("string");
  });

  it("refuses an explicit --docker in a local project without writing files", async () => {
    const root = createTempProject(nativeProjectSpec());
    const result = await runResource(root, ["probe-api", "--docker", "--yes"]);

    expect(result.status ?? 0).not.toBe(0);
    expect(result.stdout + result.stderr).toContain("--docker");
    expect(result.stdout + result.stderr).toContain("Nothing was written");
    expect(existsSync(join(root, "services", "app", "probe-api"))).toBe(false);
  });

  it("refuses --feature prisma in a local project without writing files", async () => {
    const root = createTempProject(nativeProjectSpec());
    const result = await runResource(root, ["probe-api", "--feature", "prisma", "--yes"]);

    expect(result.status ?? 0).not.toBe(0);
    expect(result.stdout + result.stderr).toContain("prisma");
    expect(existsSync(join(root, "services", "app", "probe-api"))).toBe(false);
    expect(existsSync(join(root, "services", "app", "probe-api-migrator"))).toBe(false);
  });

  it("keeps the Docker default in a Docker project, with and without --docker", async () => {
    for (const extra of [[], ["--docker"]]) {
      const root = createTempProject({
        projectJson: PROJECT_JSON,
        stacks: {
          app: {
            web: { appType: "frontend", port: 3000 },
            api: { appType: "backend", port: 4000 },
          },
        },
      });
      const result = await runResource(root, ["probe-api", ...extra, "--yes"]);

      expect(result.status ?? 0).toBe(0);
      expect(result.stdout).not.toContain("scaffolding probe-api as a local process");
      expect(result.stdout).toContain("flisk up app");
      expect(createdManifest(root, "probe-api").command).toBeUndefined();
    }
  });

  it("scaffolds a local-process agent with --local: a command, no Dockerfile, a localhost bind", async () => {
    const root = createTempProject(nativeProjectSpec());
    const result = await runResource(root, ["probe-bot", "--type", "agent", "--local", "--yes"]);

    expect(result.status ?? 0).toBe(0);
    expect(result.stdout).not.toContain("runs as local processes");
    expect(result.stdout).toContain("flisk up app");
    const manifest = createdManifest(root, "probe-bot");
    expect(manifest.command).toBe("bun run dev");
    expect(manifest.agent).toEqual({ runtime: "custom", durability: "files" });
    expect(manifest.build).toBeUndefined();
    expect(manifest.dev).toBeUndefined();
    expect(existsSync(join(root, "services", "app", "probe-bot", "Dockerfile"))).toBe(false);
    const index = readFileSync(
      join(root, "services", "app", "probe-bot", "src", "index.ts"),
      "utf8",
    );
    expect(index).toContain("server.listen(PORT, 'localhost'");
    expect(index).not.toContain("0.0.0.0");
    // The same runtime as the container scaffold: the contract routes survive the localhost rewrite.
    expect(index).toContain("url.pathname === '/health'");
    expect(index).toContain("url.pathname === '/ready'");
    expect(index).toContain("url.pathname === '/turn'");
    expect(index).toContain("url.pathname === '/sessions'");
  });

  it("keeps --durability postgres with --local, checkpointing to DATABASE_URL", async () => {
    const root = createTempProject(nativeProjectSpec());
    const result = await runResource(root, [
      "probe-pg",
      "--type",
      "agent",
      "--local",
      "--durability",
      "postgres",
      "--yes",
    ]);

    expect(result.status ?? 0).toBe(0);
    const manifest = createdManifest(root, "probe-pg");
    expect(manifest.command).toBeTypeOf("string");
    expect(manifest.agent).toEqual({ runtime: "custom", durability: "postgres" });
    expect(existsSync(join(root, "services", "app", "probe-pg", "Dockerfile"))).toBe(false);
  });

  it("still defaults to local when the project also runs an image-based container", async () => {
    const root = createTempProject(
      nativeProjectSpec({
        stacks: {
          app: {
            web: NATIVE_WEB,
            api: NATIVE_API,
            db: { appType: "database", image: "postgres:16", port: 5432 },
          },
        },
      }),
    );
    const result = await runResource(root, ["probe-api", "--yes"]);

    expect(result.status ?? 0).toBe(0);
    expect(result.stdout).toContain("scaffolding probe-api as a local process");
    expect(result.stdout).toContain("flisk up app");
    expect(createdManifest(root, "probe-api").command).toBeTypeOf("string");
  });

  it("prints no warning for a --local backend, and keeps `flisk up` in the next steps", async () => {
    const root = createTempProject(nativeProjectSpec());
    const result = await runResource(root, ["probe-api", "--yes", "--local"]);

    expect(result.status ?? 0).toBe(0);
    expect(result.stdout).not.toContain("runs as local processes");
    expect(result.stdout).toContain("flisk up app");
    expect(createdManifest(root, "probe-api").command).toBeTypeOf("string");
  });

  it("prints no warning in a Docker project", async () => {
    const root = createTempProject({
      projectJson: PROJECT_JSON,
      stacks: {
        app: {
          web: { appType: "frontend", port: 3000 },
          api: { appType: "backend", port: 4000 },
        },
      },
    });
    const result = await runResource(root, ["probe-api", "--yes"]);

    expect(result.status ?? 0).toBe(0);
    expect(result.stdout).not.toContain("runs as local processes");
    expect(result.stdout).toContain("flisk up app");
  });

  it("prints no warning in an empty project, where `flisk up` runs Docker", async () => {
    const root = createTempProject({ projectJson: PROJECT_JSON });
    const result = await runResource(root, ["probe-api", "--yes"]);

    expect(result.status ?? 0).toBe(0);
    expect(result.stdout).not.toContain("runs as local processes");
    expect(result.stdout).toContain("flisk up main");
  });

  it.each([
    { language: "python", expectedCommand: 'pip install -e ".[dev]"' },
    { language: "go", expectedCommand: "go mod tidy" },
    { language: "rust", expectedCommand: "cargo build" },
  ])(
    "omits the Docker-only note from Next steps for --language $language --local (#109)",
    async ({ language, expectedCommand }) => {
      const root = createTempProject(nativeProjectSpec());
      const result = await runResource(root, [
        `probe-${language}`,
        "--type",
        "backend",
        "--language",
        language,
        "--local",
        "--yes",
      ]);

      expect(result.status ?? 0).toBe(0);
      expect(result.stdout).toContain(expectedCommand);
      expect(result.stdout).not.toContain("Docker builds the image");
    },
  );

  it("keeps the Docker note in Next steps for a Docker python backend (#109)", async () => {
    const root = createTempProject({
      projectJson: PROJECT_JSON,
      stacks: {
        app: {
          web: { appType: "frontend", port: 3000 },
          api: { appType: "backend", port: 4000 },
        },
      },
    });
    const result = await runResource(root, [
      "probe-python-docker",
      "--type",
      "backend",
      "--language",
      "python",
      "--yes",
    ]);

    expect(result.status ?? 0).toBe(0);
    expect(result.stdout).toContain(
      'pip install -e ".[dev]"   # optional: Docker builds the image for you',
    );
  });

  // #114: `flisk up` starts a --local resource outside discovery.paths, so the warning must not say it will not.
  it("does not warn that a --local resource outside discovery.paths will not start (#114)", async () => {
    const root = createTempProject(nativeProjectSpec());
    const result = await runResource(root, [
      "storefront",
      "--type",
      "frontend",
      "--framework",
      "react",
      "--path",
      "web",
      "--local",
      "--stack",
      "app",
      "--yes",
    ]);

    expect(result.status ?? 0).toBe(0);
    expect(existsSync(join(root, "web", "service.json"))).toBe(true);
    expect(result.stdout).not.toContain("will not start this resource");
  });

  // #114: `flisk up` skips `vendor/` unless discovery.paths names it, so a --local resource there must still warn.
  it("still warns that a --local resource `flisk up` skips will not start (#114)", async () => {
    const root = createTempProject(nativeProjectSpec());
    const result = await runResource(root, [
      "vendored",
      "--type",
      "frontend",
      "--framework",
      "react",
      "--path",
      "vendor/web",
      "--local",
      "--stack",
      "app",
      "--yes",
    ]);

    expect(result.status ?? 0).toBe(0);
    expect(existsSync(join(root, "vendor", "web", "service.json"))).toBe(true);
    expect(result.stdout).toContain("will not start this resource");
  });
});
