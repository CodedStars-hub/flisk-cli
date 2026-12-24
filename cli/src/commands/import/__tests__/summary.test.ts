// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  spawn: vi.fn(),
}));

vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  spawn: mocks.spawn,
}));

import {
  BUILD_CONTEXT_COMPOSE,
  buildContextPlan,
  createTempDir,
  fakeSpawn,
  RANGED_COMPOSE,
  RANGED_SERVICE_MANIFESTS,
  rangedPlan,
  writeRangedServiceManifests,
} from "../../../test-support/index.js";
import { executeImport, qualifyImportLine, runImport } from "../run.js";
import {
  customNetworkNames,
  envInterpolationFindings,
  formatCoverageBlock,
  importCoverageSummary,
  missingComposeIncludeTargets,
  networkModeFindings,
} from "../summary.js";

const COVERAGE_LINK =
  "https://github.com/flisk-sh/flisk-cli/blob/main/docs/project/ADOPTER-COVERAGE.md";

// The plan flisk-import prints for the Lychee docker-compose.yaml (trimmed to the services
// whose notes and skips the summary must pick up).
const LYCHEE_PLAN = [
  "Found 3 service(s) and 0 job(s) in /tmp/lychee",
  "Read only: docker-compose.yaml. Lines below name what was not translated.",
  "",
  "  .flisk/project.json  [create Flisk project]",
  "",
  "  lychee-api  (service)",
  "    from:      docker-compose.yaml [compose]",
  "    image:     ghcr.io/lycheeorg/lychee:latest",
  "    port:      80 (from Compose)",
  "    proxy:     routed through Traefik",
  "    write:     services/lychee/lychee-api/service.json  [create]",
  '    note:      renamed from "lychee_api" (Compose names must be lowercase kebab-case)',
  '    note:      network alias "lychee_api" keeps the Compose name, so other services that call it by that name still reach it',
  "",
  "  phpmyadmin  (service)",
  "    from:      docker-compose.yaml [compose]",
  "    image:     phpmyadmin",
  "    port:      80 (from Compose)",
  "    proxy:     routed through Traefik",
  "    health:    / (assumed)",
  "    write:     services/lychee/phpmyadmin/service.json  [create]",
  "    note:      health path / is assumed: no HTTP health path could be read from Compose. Traefik routes only while it answers 2xx or 3xx",
  "    note:      published as Compose's bare mapping, on every interface (IPv4 and IPv6): 8080->80/tcp (flisk doctor lists these)",
  "",
  "  lychee-worker  (service)",
  "    from:      docker-compose.yaml [compose]",
  "    image:     ghcr.io/lycheeorg/lychee:latest",
  "    port:      4000 (assigned)",
  "    proxy:     none, private (no single published port)",
  "    write:     services/lychee/lychee-worker/service.json  [create]",
  '    note:      renamed from "lychee_worker" (Compose names must be lowercase kebab-case)',
  "",
  "Skipped / not fully imported:",
  "  docker-compose.yaml [compose]: uses YAML anchors/aliases; values were read after resolution",
  '  docker-compose.yaml [compose]: service "lychee_api" container_name "lychee-api" is dropped: Flisk names containers itself; other services reach it by its service name',
  '  docker-compose.yaml [compose]: service "lychee_api" deploy.resources.reservations is not carried over; not used',
  '  docker-compose.yaml [compose]: service "lychee_worker" container_name "lychee-worker" is dropped: Flisk names containers itself; other services reach it by its service name',
  "  docker-compose.yaml [compose]: restart not set for phpmyadmin: Flisk restarts them (unless-stopped), where Compose would not restart them after a crash or a reboot",
  "",
  "Wrote 3 service.json file(s).",
  "",
].join("\n");

const LYCHEE_COMPOSE = `services:
  lychee_api:
    image: ghcr.io/lycheeorg/lychee:latest
    container_name: lychee-api
    networks:
      - lychee
    deploy:
      resources:
        reservations:
          cpus: "0.5"
  lychee_worker:
    image: ghcr.io/lycheeorg/lychee:latest
    container_name: lychee-worker
    networks:
      - lychee
  phpmyadmin:
    image: phpmyadmin
networks:
  lychee:
`;

// What the pinned importer prints for RANGED_COMPOSE (trimmed): the range services get the
// "published on 127.0.0.1 only" note and no skip line for the range.
const RANGED_PLAN = rangedPlan("full");

/** Runs `run` with `file` (the importer's "Read only" name) written into a fresh temp dir. */
async function withComposeDir<T>(
  file: string,
  contents: string,
  run: (dir: string) => T | Promise<T>,
): Promise<T> {
  const dir = createTempDir();
  fs.writeFileSync(path.join(dir, file), contents);
  try {
    return await run(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe("import coverage summary (#3108)", () => {
  it("groups the Lychee import into dropped, approximated and by design, each with its coverage anchor", async () => {
    await withComposeDir("docker-compose.yaml", LYCHEE_COMPOSE, (dir) => {
      const coverage = importCoverageSummary(LYCHEE_PLAN, { dir });
      expect(coverage.dropped).toEqual([
        {
          label:
            'service "lychee_api" container_name "lychee-api" is dropped: Flisk names containers itself; other services reach it by its service name',
          anchor: "cov-container-name",
        },
        {
          label: 'service "lychee_api" deploy.resources.reservations is not carried over; not used',
          anchor: "cov-deploy-resources-reservations",
        },
        {
          label:
            'service "lychee_worker" container_name "lychee-worker" is dropped: Flisk names containers itself; other services reach it by its service name',
          anchor: "cov-container-name",
        },
      ]);
      expect(coverage.approximated).toEqual([
        {
          label: 'custom networks "lychee" run as the default Flisk network',
          anchor: "cov-networks",
        },
        {
          label:
            'lychee-api: renamed from "lychee_api" (Compose names must be lowercase kebab-case)',
          anchor: "compose-features",
        },
        {
          label:
            'lychee-api: network alias "lychee_api" keeps the Compose name, so other services that call it by that name still reach it',
          anchor: "compose-features",
        },
        {
          label:
            "phpmyadmin: health path / is assumed: no HTTP health path could be read from Compose. Traefik routes only while it answers 2xx or 3xx",
          anchor: "compose-features",
        },
        {
          label:
            'lychee-worker: renamed from "lychee_worker" (Compose names must be lowercase kebab-case)',
          anchor: "compose-features",
        },
      ]);
      expect(coverage.byDesign).toEqual([
        {
          label:
            "restart not set for phpmyadmin: Flisk restarts them (unless-stopped), where Compose would not restart them after a crash or a reboot",
          anchor: "cov-no-restart",
        },
      ]);
      const block = formatCoverageBlock(coverage);
      expect(block).toContain("dropped:");
      expect(block).toContain("approximated:");
      expect(block).toContain("by design:");
      expect(block).toContain(`coverage: ${COVERAGE_LINK}#compose-features`);
      for (const anchor of [
        "cov-container-name",
        "cov-deploy-resources-reservations",
        "cov-networks",
        "cov-no-restart",
      ]) {
        expect(block).toContain(`docs/project/ADOPTER-COVERAGE.md#${anchor}`);
      }
    });
  });

  it("marks an outside-the-project file as by design and a rejected service as dropped", () => {
    const plan = [
      "  api  (service)",
      "    from:      docker-compose.yml [compose]",
      "    write:     services/x/api/service.json  [create]",
      "    note:      volume /srv/data:/data not written: it is outside the project",
      "  not written: worker: no free port in 4000-5999",
      "",
      "Skipped / not fully imported:",
      '  docker-compose.yml [compose]: service "api" keys not translated: scale, tty',
    ].join("\n");
    const coverage = importCoverageSummary(plan, {});
    expect(coverage.byDesign).toEqual([
      {
        label: "api: volume /srv/data:/data not written: it is outside the project",
        anchor: "cov-outside-project",
      },
    ]);
    expect(coverage.dropped).toEqual([
      {
        label: 'service "worker" not written: no free port in 4000-5999',
        anchor: "compose-features",
      },
      {
        label: 'service "api" keys not translated: scale, tty',
        anchor: "compose-features",
      },
    ]);
    expect(coverage.approximated).toEqual([]);
  });

  it("is empty for a clean import where nothing was dropped, ignored or approximated", () => {
    const clean = [
      "Plan for ./legacy (stack legacy):",
      "  api   create  services/legacy/api/service.json",
      "  wrote services/legacy/api/service.json",
      "",
      "Wrote 1 service.json file(s).",
      "",
    ].join("\n");
    const coverage = importCoverageSummary(clean, { dir: "." });
    expect(coverage).toEqual({ dropped: [], approximated: [], byDesign: [] });
    expect(formatCoverageBlock(coverage)).toBe("");
  });

  it("names Compose port ranges as dropped, with the issue's skip text (#156)", async () => {
    await withComposeDir("docker-compose.yml", RANGED_COMPOSE, (dir) => {
      const coverage = importCoverageSummary(RANGED_PLAN, { dir });
      expect(coverage.dropped).toEqual([
        {
          label:
            'ranged: ports "3000-3002:80": host port ranges are not supported; publish one port or edit service.json',
          anchor: "cov-port-ranges",
        },
        {
          label:
            'ranged2: ports "8000-8002:8000-8002": host port ranges are not supported; publish one port or edit service.json',
          anchor: "cov-port-ranges",
        },
        {
          label:
            'ranged3: ports "127.0.0.1:3000-3002:80": host port ranges are not supported; publish one port or edit service.json',
          anchor: "cov-port-ranges",
        },
      ]);
      expect(coverage.byDesign).toEqual([
        {
          label:
            "restart not set for ranged, ranged2, ranged3, good1, good2: Flisk restarts them (unless-stopped), where Compose would not restart them after a crash or a reboot",
          anchor: "cov-no-restart",
        },
      ]);
      expect(coverage.approximated).toHaveLength(5);
      const block = formatCoverageBlock(coverage);
      expect(block).toContain(
        'ports "3000-3002:80": host port ranges are not supported; publish one port or edit service.json',
      );
      expect(block).toContain("docs/project/ADOPTER-COVERAGE.md#cov-port-ranges");
    });
  });

  it("names a missing env_file as dropped, and leaves present or optional ones alone (#593)", async () => {
    const compose = [
      "services:",
      "  api:",
      "    image: nginx",
      "    env_file:",
      "      - .env",
      "      - missing.env",
      "      - path: optional.env",
      "        required: false",
      "  web:",
      "    image: nginx",
      "    env_file: absent.env",
      "",
    ].join("\n");
    await withComposeDir("docker-compose.yml", compose, (dir) => {
      fs.writeFileSync(path.join(dir, ".env"), "FOO=bar\n");
      const plan = [
        "Found 2 service(s) and 0 job(s) in /tmp/envfiles",
        "Read only: docker-compose.yml. Lines below name what was not translated.",
        "",
      ].join("\n");
      const coverage = importCoverageSummary(plan, { dir });
      expect(coverage.dropped).toEqual([
        {
          label:
            'api: env_file "missing.env" does not exist in the Compose project; the imported envFile reference points at a missing file (Compose would reject it)',
          anchor: "compose-features",
        },
        {
          label:
            'web: env_file "absent.env" does not exist in the Compose project; the imported envFile reference points at a missing file (Compose would reject it)',
          anchor: "compose-features",
        },
      ]);
      expect(formatCoverageBlock(coverage)).toContain('env_file "missing.env"');
    });
  });

  it("names missing build contexts as dropped, with the missing path (#184)", async () => {
    await withComposeDir("docker-compose.yml", BUILD_CONTEXT_COMPOSE, (dir) => {
      // `api/` is there but holds no Dockerfile; `sub/` holds one; `nodir/` is absent.
      fs.mkdirSync(path.join(dir, "api"));
      fs.mkdirSync(path.join(dir, "sub"));
      fs.writeFileSync(path.join(dir, "sub", "Dockerfile"), "FROM nginx\n");
      const coverage = importCoverageSummary(buildContextPlan(), { dir });
      expect(coverage.dropped).toEqual([
        {
          label: 'web: build context "nodir" does not exist; build is not imported',
          anchor: "cov-build-context",
        },
        {
          label:
            'api: Dockerfile "Dockerfile" not found in build context "api"; Dockerfile is not imported',
          anchor: "cov-build-context",
        },
      ]);
      const block = formatCoverageBlock(coverage);
      expect(block).toContain('build context "nodir" does not exist');
      expect(block).toContain("docs/project/ADOPTER-COVERAGE.md#cov-build-context");
    });
  });

  it("leaves informational lines out of the summary", () => {
    const plan = [
      "  api  (service)",
      "    note:      env reads DB_PASSWORD from the project .env; add them there",
      "    note:      healthCheck: false: Compose turns the healthcheck off",
      "    note:      published on 127.0.0.1 only: 127.0.0.1:8080->80/tcp",
      "",
      "Skipped / not fully imported:",
      "  docker-compose.yml [compose]: uses YAML anchors/aliases; values were read after resolution",
    ].join("\n");
    const coverage = importCoverageSummary(plan, {});
    expect(coverage).toEqual({ dropped: [], approximated: [], byDesign: [] });
  });

  it("reads the skip and scan-note headers with trailing whitespace or CRLF line ends", () => {
    const plan = [
      "Scan notes:  ",
      '  docker-compose.yml [compose]: service "a" container_name "a" is dropped: scan note',
      "Skipped / not fully imported: \t",
      '  docker-compose.yml [compose]: service "b" container_name "b" is dropped: skip line',
      "Scan notes:",
      '  docker-compose.yml [compose]: service "c" container_name "c" is dropped: scan note',
    ].join("\r\n");
    const labels = importCoverageSummary(plan, {}).dropped.map((finding) => finding.label);
    expect(labels).toEqual(['service "b" container_name "b" is dropped: skip line']);
  });

  it("reads custom networks from list and map forms, ignoring the default network", () => {
    const compose = [
      "services:",
      "  web:",
      "    networks:",
      "      frontend:",
      "        aliases: [site]",
      "      backend:",
      "  db:",
      "    networks: [data, private]",
      "networks:",
      "  frontend:",
      "  backend:",
      "  default:",
      "    driver: bridge",
    ].join("\n");
    expect(customNetworkNames(compose)).toEqual(["backend", "data", "frontend", "private"]);
    expect(customNetworkNames("services:\n  web:\n    image: nginx\n")).toEqual([]);
    expect(customNetworkNames("networks:\n  default:\n    driver: bridge\n")).toEqual([]);
  });
});

describe("runImport prints the summary", () => {
  const runThroughImport = async (
    dir: string,
    stdout: string,
  ): Promise<{ code: number; teed: string; logged: string }> => {
    const { spawnFn } = fakeSpawn({ code: 0, stdout });
    const write = vi.spyOn(process.stdout, "write").mockImplementation((() => true) as never);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const code = await runImport([dir, "--yes"], spawnFn, () => "1.4.11");
      const teed = write.mock.calls.map((call) => String(call[0])).join("");
      const logged = log.mock.calls.map((call) => String(call[0])).join("\n");
      return { code, teed, logged };
    } finally {
      write.mockRestore();
      log.mockRestore();
    }
  };

  const qualifiedOutput = (output: string, dir: string) =>
    output
      .split("\n")
      .map((line) => qualifyImportLine(line, path.resolve(dir)))
      .join("\n");

  it("passes the importer's output through and appends the summary block", async () => {
    await withComposeDir("docker-compose.yaml", LYCHEE_COMPOSE, async (dir) => {
      const { code, teed, logged } = await runThroughImport(dir, LYCHEE_PLAN);
      expect(code).toBe(0);
      // The importer prints paths relative to the folder it wrote into; they come out qualified with it (#538).
      expect(teed).toBe(qualifiedOutput(LYCHEE_PLAN, dir));
      expect(logged).toContain("Some Compose features did not translate exactly:");
      expect(logged).toContain("docs/project/ADOPTER-COVERAGE.md#cov-container-name");
      expect(logged).toContain("docs/project/ADOPTER-COVERAGE.md#cov-networks");
      expect(logged).toContain("docs/project/ADOPTER-COVERAGE.md#cov-no-restart");
    });
  });

  it("prints nothing extra when nothing was dropped, ignored or approximated", async () => {
    await withComposeDir("docker-compose.yml", "services:\n  api:\n    build: .\n", async (dir) => {
      const clean = "Plan\n  wrote services/x/api/service.json\nWrote 1 service.json file(s).\n";
      const { code, teed, logged } = await runThroughImport(dir, clean);
      expect(code).toBe(0);
      expect(teed).toBe(qualifiedOutput(clean, dir));
      expect(logged).toBe("");
    });
  });

  it("repairs the ranged service.json on the terminal path too (#156)", async () => {
    const dir = createTempDir();
    fs.writeFileSync(path.join(dir, "docker-compose.yml"), RANGED_COMPOSE);
    writeRangedServiceManifests(dir);
    const cwd = process.cwd();
    process.chdir(dir);
    try {
      const { code, logged } = await runThroughImport(".", RANGED_PLAN);
      expect(code).toBe(0);
      expect(logged).toContain(
        'ports "3000-3002:80": host port ranges are not supported; publish one port or edit service.json',
      );
      expect(logged).toContain("docs/project/ADOPTER-COVERAGE.md#cov-port-ranges");
      for (const service of ["ranged", "ranged2", "ranged3"]) {
        const manifest = JSON.parse(
          fs.readFileSync(path.join(dir, "services", "probe", service, "service.json"), "utf-8"),
        ) as Record<string, unknown>;
        expect(manifest).not.toHaveProperty("extraPorts");
      }
      for (const service of ["good1", "good2"]) {
        const manifest = JSON.parse(
          fs.readFileSync(path.join(dir, "services", "probe", service, "service.json"), "utf-8"),
        ) as Record<string, unknown>;
        expect(manifest.extraPorts).toEqual(RANGED_SERVICE_MANIFESTS[service]?.extraPorts);
      }
    } finally {
      process.chdir(cwd);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not repair files on a terminal --dry-run (#156)", async () => {
    const dir = createTempDir();
    fs.writeFileSync(path.join(dir, "docker-compose.yml"), RANGED_COMPOSE);
    writeRangedServiceManifests(dir);
    const cwd = process.cwd();
    process.chdir(dir);
    try {
      const { spawnFn } = fakeSpawn({ code: 0, stdout: RANGED_PLAN });
      const write = vi.spyOn(process.stdout, "write").mockImplementation((() => true) as never);
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      try {
        const code = await runImport([dir, "--dry-run"], spawnFn, () => "1.4.11");
        expect(code).toBe(0);
      } finally {
        write.mockRestore();
        log.mockRestore();
      }
      for (const [service, manifest] of Object.entries(RANGED_SERVICE_MANIFESTS)) {
        const after = JSON.parse(
          fs.readFileSync(path.join(dir, "services", "probe", service, "service.json"), "utf-8"),
        ) as Record<string, unknown>;
        expect(after).toEqual(manifest);
      }
    } finally {
      process.chdir(cwd);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("flisk import --json reports the summary", () => {
  it("adds the coverage summary to the envelope data", async () => {
    await withComposeDir("docker-compose.yaml", LYCHEE_COMPOSE, async (dir) => {
      const { spawnFn } = fakeSpawn({ code: 0, stdout: LYCHEE_PLAN });
      mocks.spawn.mockImplementation(spawnFn);
      const write = vi.spyOn(process.stdout, "write").mockImplementation((() => true) as never);
      const err = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        await executeImport([dir], { json: true });
        const envelope = JSON.parse(write.mock.calls.map((call) => String(call[0])).join("")) as {
          data: {
            dir: string;
            coverage?: {
              dropped: { label: string; anchor: string }[];
              approximated: { label: string; anchor: string }[];
              byDesign: { label: string; anchor: string }[];
            };
          };
        };
        expect(envelope.data.dir).toBe(dir);
        expect(envelope.data.coverage?.dropped.map((f) => f.anchor)).toEqual([
          "cov-container-name",
          "cov-deploy-resources-reservations",
          "cov-container-name",
        ]);
        expect(envelope.data.coverage?.approximated[0]).toEqual({
          label: 'custom networks "lychee" run as the default Flisk network',
          anchor: "cov-networks",
        });
        expect(envelope.data.coverage?.byDesign.map((f) => f.anchor)).toEqual(["cov-no-restart"]);
      } finally {
        write.mockRestore();
        err.mockRestore();
        mocks.spawn.mockReset();
      }
    });
  });
});

describe("import coverage summary matches preserved restart policies (#613)", () => {
  it.each(["no", "always", "unless-stopped", "on-failure", "on-failure:3"])(
    "does not report a preserved %s policy as dropped, while keeping missing-policy diagnostics",
    (policy) => {
      const compose = `services:
  api:
    image: nginx
    restart: ${JSON.stringify(policy)}
  defaulted:
    image: nginx
`;
      const missingPolicy =
        "restart not set for defaulted: Flisk restarts it (unless-stopped), where Compose would not restart it after a crash or a reboot";
      const plan = [
        "Read only: docker-compose.yml. Lines below are the plan.",
        "Skipped / not fully imported:",
        `  docker-compose.yml [compose]: ${missingPolicy}`,
        "",
      ].join("\n");
      const coverage = importCoverageSummary(plan, { dir: ".", readFile: () => compose });
      expect(coverage.byDesign).toEqual([{ label: missingPolicy, anchor: "cov-no-restart" }]);
      expect(coverage.dropped).toEqual([]);
      expect(formatCoverageBlock(coverage)).not.toContain("api");
    },
  );

  it("keeps a real unsupported-policy note reported by the importer", () => {
    const plan = [
      "Read only: docker-compose.yml. Lines below are the plan.",
      "  api  (service)",
      '    note: restart "no" is not carried over',
      "",
    ].join("\n");
    const coverage = importCoverageSummary(plan, {
      dir: ".",
      readFile: () => 'services:\n  api:\n    image: nginx\n    restart: "no"\n',
    });
    expect(coverage.dropped).toEqual([
      { label: 'api: restart "no" is not carried over', anchor: "compose-features" },
    ]);
    expect(coverage.byDesign).toEqual([]);
  });
});

describe("import coverage summary reports name, profiles, and include (#641)", () => {
  it("reports dropped top-level name, service profiles, and include", () => {
    const compose = [
      "name: custom-name",
      "include:",
      "  - extra.yml",
      "services:",
      "  api:",
      "    image: nginx",
      "  debug:",
      "    image: busybox",
      "    profiles: [dev]",
    ].join("\n");
    const plan = [
      "Read only: docker-compose.yml. Lines below are what flisk-import would write:",
      "  api  (service)",
      "  debug  (service)",
      "",
    ].join("\n");
    const coverage = importCoverageSummary(plan, {
      dir: ".",
      readFile: () => compose,
    });
    expect(coverage.dropped).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label:
            'top-level name "custom-name" is not carried over; Flisk names the project from its directory',
          anchor: "cov-top-level-name",
        }),
        expect.objectContaining({
          label:
            "profiles for debug is not carried over; every imported service starts on flisk up",
          anchor: "cov-profiles",
        }),
        expect.objectContaining({
          label: "include is not supported by flisk import (extra.yml)",
          anchor: "cov-include",
        }),
      ]),
    );
  });
});

describe("import coverage summary reports depends_on conditions (#606)", () => {
  it("reports service_completed_successfully and restart: no together", () => {
    const compose = [
      "services:",
      "  db:",
      "    image: postgres:16",
      "  migrate:",
      "    image: postgres:16",
      '    command: ["sh", "-c", "echo migrate"]',
      "    depends_on:",
      "      db:",
      "        condition: service_healthy",
      '    restart: "no"',
      "  api:",
      "    image: nginx",
      "    depends_on:",
      "      migrate:",
      "        condition: service_completed_successfully",
    ].join("\n");
    const plan = [
      "Read only: docker-compose.yml. Lines below are what flisk-import would write:",
      "  db  (service)",
      "  migrate  (service)",
      "    depends:   db",
      "  api  (service)",
      "    depends:   migrate",
      "",
    ].join("\n");
    const coverage = importCoverageSummary(plan, {
      dir: ".",
      readFile: () => compose,
    });
    expect(coverage.approximated).toContainEqual({
      label:
        'depends_on condition "service_completed_successfully" on migrate for api is not carried over; api waits only for migrate to start',
      anchor: "cov-depends-on-condition",
    });
    expect(coverage.byDesign).toEqual([]);
  });
});

describe("import coverage summary reports untranslated runtime keys (#629)", () => {
  it("reports shm_size, read_only, tmpfs, and security_opt when omitted by importer output", () => {
    const compose = [
      "services:",
      "  api:",
      "    image: nginx",
      "    mem_limit: 256m",
      "    cpus: 0.5",
      "    pids_limit: 100",
      "    shm_size: 64m",
      "    read_only: true",
      "    tmpfs: /tmp",
      '    security_opt: ["no-new-privileges:true"]',
    ].join("\n");
    const plan = [
      "Read only: docker-compose.yml. Lines below are what flisk-import would write:",
      "  api  (service)",
      "Skipped / not fully imported:",
      '  docker-compose.yml [compose]: service "api" keys not translated: cpus, mem_limit, pids_limit',
      "",
    ].join("\n");
    const coverage = importCoverageSummary(plan, {
      dir: ".",
      readFile: () => compose,
    });
    expect(coverage.dropped).toContainEqual({
      label: 'service "api" keys not translated: read_only, security_opt, shm_size, tmpfs',
      anchor: "compose-features",
    });
  });
});

describe("import coverage summary reports build.target and build.args (#612)", () => {
  it("reports dropped build.target and records build.args", () => {
    const compose = [
      "services:",
      "  api:",
      "    build:",
      "      context: .",
      "      dockerfile: Dockerfile",
      "      target: runner",
      "      args:",
      "        NODE_ENV: production",
    ].join("\n");
    const plan = [
      "Read only: docker-compose.yml. Lines below are what flisk-import would write:",
      "  api  (service)",
      "    build:     ./ with Dockerfile",
      "",
    ].join("\n");
    const coverage = importCoverageSummary(plan, {
      dir: ".",
      readFile: () => compose,
    });
    expect(coverage.dropped).toContainEqual({
      label:
        'build.target "runner" for api is not carried over; Flisk builds the default Dockerfile stage',
      anchor: "cov-build-target",
    });
    expect(coverage.byDesign).toContainEqual({
      label: "build.args for api (NODE_ENV) are written to service.json buildArgs",
      anchor: "cov-build-args",
    });
  });
});

describe("import coverage summary reports dropped build.cache_from (#638)", () => {
  it("names services whose build.cache_from is dropped", () => {
    const compose = [
      "services:",
      "  api:",
      "    build:",
      "      context: .",
      '      cache_from: ["nginx:alpine"]',
    ].join("\n");
    const plan = [
      "Read only: docker-compose.yml. Lines below are what flisk-import would write:",
      "  api  (service)",
      "    build:     ./ with Dockerfile",
      "",
    ].join("\n");
    const coverage = importCoverageSummary(plan, {
      dir: ".",
      readFile: () => compose,
    });
    expect(coverage.dropped).toContainEqual({
      label:
        "build.cache_from for api is not carried over; the imported build will not use those cache sources",
      anchor: "cov-build-cache-from",
    });
    expect(formatCoverageBlock(coverage)).toContain("build.cache_from for api");
  });
});

describe("import coverage summary reports env interpolation defaults and bare $VAR (#640)", () => {
  it("reports dropped ${VAR:-default} fallbacks and bare $VAR reads from .env", () => {
    const compose = [
      "services:",
      "  api:",
      "    image: nginx",
      "    environment:",
      "      A: ${MISSING_A}",
      "      B: ${MISSING_B:-fallback}",
      "      C: $MISSING_C",
    ].join("\n");
    const plan = [
      "Read only: docker-compose.yml. Lines below are what flisk-import would write:",
      "  api  (service)",
      "    env:       A, B, C (names only)",
      "    note:      env reads MISSING_A from the project .env; add them there",
      "",
    ].join("\n");
    const coverage = importCoverageSummary(plan, {
      dir: ".",
      readFile: () => compose,
    });
    expect(coverage.dropped).toContainEqual({
      label:
        "env interpolation default for MISSING_B in api is not carried over; MISSING_B reads from .env without a fallback (optional/with-default)",
      anchor: "cov-env-interpolation",
    });
    expect(coverage.approximated).toContainEqual({
      label: "env in api reads bare $MISSING_C from the project .env; add MISSING_C there",
      anchor: "cov-env-interpolation",
    });
  });
});

describe("import coverage summary reports unresolved placeholders outside environment (#589)", () => {
  it("reports ${VAR}, ${VAR:-default} and bare $VAR in image and other fields, not preserved fields", () => {
    const compose = [
      "services:",
      "  api:",
      "    image: nginx:${TAG:-latest}",
      "    hostname: ${HOSTNAME_VALUE}",
      '    command: ["sh", "-c", "echo $GREETING"]',
      "    environment:",
      "      DB: ${DB_HOST}",
      "      MODE: ${MODE:-prod}",
      "    ports:",
      '      - "${API_PORT:-8080}:80"',
      "    volumes:",
      '      - "${DATA_DIR:-./data}:/data"',
      "    build:",
      "      context: ${BUILD_CONTEXT:-.}",
      "      args:",
      "        NODE_VERSION: ${NODE_VERSION:-22}",
      "  worker:",
      "    image: nginx:1.27",
      '    command: ["sh", "-c", "echo $$HOME and $${NOT_A_PLACEHOLDER}"]',
      "    extra_hosts:",
      '      - "host.docker.internal:${HOST_IP:-host-gateway}"',
    ].join("\n");
    const plan = [
      "Read only: docker-compose.yml. Lines below are what flisk-import would write:",
      "  api  (service)",
      "    image:     nginx:${TAG:-latest}",
      "",
    ].join("\n");
    const coverage = importCoverageSummary(plan, {
      dir: ".",
      readFile: () => compose,
    });
    const labels = coverage.dropped
      .filter((finding) => finding.anchor === "cov-env-interpolation")
      .map((finding) => finding.label);
    expect(labels).toContain(
      "image in api uses ${TAG:-latest}, which flisk import does not resolve from .env; check service.json and replace the placeholder with a literal value",
    );
    expect(labels).toContain(
      "hostname in api uses ${HOSTNAME_VALUE}, which flisk import does not resolve from .env; check service.json and replace the placeholder with a literal value",
    );
    expect(labels).toContain(
      "command in api uses $GREETING, which flisk import does not resolve from .env; check service.json and replace the placeholder with a literal value",
    );
    expect(labels).toContain(
      "build.context in api uses ${BUILD_CONTEXT:-.}, which flisk import does not resolve from .env; check service.json and replace the placeholder with a literal value",
    );
    expect(labels).toContain(
      "env interpolation default for MODE in api is not carried over; MODE reads from .env without a fallback (optional/with-default)",
    );
    // Placeholders Flisk preserves for runtime resolution, plain environment
    // references and $$ escapes are not unresolved placeholders.
    for (const preserved of [
      "DB_HOST",
      "API_PORT",
      "DATA_DIR",
      "NODE_VERSION",
      "HOST_IP",
      "NOT_A_PLACEHOLDER",
      "$HOME",
      "worker",
    ]) {
      expect(labels.join("\n")).not.toContain(preserved);
    }
    expect(formatCoverageBlock(coverage)).toContain("image in api uses ${TAG:-latest}");
    expect(formatCoverageBlock(coverage)).toContain("#cov-env-interpolation");
  });

  it("reports the same unresolved image warning for inline and block service layouts", () => {
    const findings = (compose: string) =>
      envInterpolationFindings(".", ["docker-compose.yml"], () => compose);
    const inline = ["services:", "  web: {image: nginx:$TAG}"].join("\n");
    const block = ["services:", "  web:", "    image: nginx:$TAG"].join("\n");
    expect(findings(inline)).toEqual(findings(block));
    expect(findings(inline)).toEqual({
      dropped: [
        {
          label:
            "image in web uses $TAG, which flisk import does not resolve from .env; check service.json and replace the placeholder with a literal value",
          anchor: "cov-env-interpolation",
        },
      ],
      approximated: [],
    });
  });

  it("reads an explicit `? key` in an inline mapping as the key itself", () => {
    const labels = (compose: string) =>
      envInterpolationFindings(".", ["docker-compose.yml"], () => compose).dropped.map(
        (finding) => finding.label,
      );
    const plain = labels("services:\n  web: {image: nginx:$TAG}");
    expect(plain).toHaveLength(1);
    expect(labels("services:\n  web: {? image: nginx:$TAG}")).toEqual(plain);
    expect(labels("services:\n  web: {?   image: nginx:$TAG}")).toEqual(plain);
  });

  it("scans inline service mappings like block form, keeping the same exclusions", () => {
    const compose = [
      "services:",
      '  api: {image: "nginx:${TAG:-latest}", hostname: "${HOSTNAME_VALUE}", command: ["sh", "-c", "echo $GREETING and $$HOME"], environment: {DB: "${DB_HOST}", MODE: "${MODE:-prod}", PLAIN: "$PLAIN_ENV"}, ports: ["${API_PORT:-8080}:80"], volumes: ["${DATA_DIR:-./data}:/data"], extra_hosts: ["host.docker.internal:${HOST_IP:-host-gateway}"], build: {context: "${BUILD_CONTEXT:-.}", args: {NODE_VERSION: "${NODE_VERSION:-22}"}}}',
      '  worker: {image: "nginx:1.27", command: "echo $$HOME and $${NOT_A_PLACEHOLDER}", ports: ["${WORKER_PORT:-8081}:80"]}',
    ].join("\n");
    const findings = envInterpolationFindings(".", ["docker-compose.yml"], () => compose);
    const labels = findings.dropped.map((finding) => finding.label);
    expect(labels).toContain(
      "image in api uses ${TAG:-latest}, which flisk import does not resolve from .env; check service.json and replace the placeholder with a literal value",
    );
    expect(labels).toContain(
      "hostname in api uses ${HOSTNAME_VALUE}, which flisk import does not resolve from .env; check service.json and replace the placeholder with a literal value",
    );
    expect(labels).toContain(
      "command in api uses $GREETING, which flisk import does not resolve from .env; check service.json and replace the placeholder with a literal value",
    );
    expect(labels).toContain(
      "build.context in api uses ${BUILD_CONTEXT:-.}, which flisk import does not resolve from .env; check service.json and replace the placeholder with a literal value",
    );
    expect(labels).toContain(
      "env interpolation default for MODE in api is not carried over; MODE reads from .env without a fallback (optional/with-default)",
    );
    expect(findings.approximated.map((finding) => finding.label)).toContain(
      "env in api reads bare $PLAIN_ENV from the project .env; add PLAIN_ENV there",
    );
    // Preserved fields, plain environment references, $$ escapes and the
    // placeholder-free inline worker report nothing.
    for (const preserved of [
      "DB_HOST",
      "API_PORT",
      "DATA_DIR",
      "HOST_IP",
      "NODE_VERSION",
      "NOT_A_PLACEHOLDER",
      "$HOME",
      "WORKER_PORT",
      "worker",
    ]) {
      expect(labels.join("\n")).not.toContain(preserved);
    }
  });

  it("scans inline build maps, a flow services map and a wrapped inline service", () => {
    const findings = (compose: string) =>
      envInterpolationFindings(".", ["docker-compose.yml"], () => compose);
    const labels = (compose: string) => findings(compose).dropped.map((finding) => finding.label);
    const inlineBuild = [
      "services:",
      "  api:",
      '    build: {context: "${BUILD_CONTEXT:-.}", args: {NODE_VERSION: "${NODE_VERSION:-22}"}}',
    ].join("\n");
    expect(labels(inlineBuild)).toEqual([
      "build.context in api uses ${BUILD_CONTEXT:-.}, which flisk import does not resolve from .env; check service.json and replace the placeholder with a literal value",
    ]);
    expect(labels("services: {web: {image: nginx:$TAG}}")).toEqual([
      "image in web uses $TAG, which flisk import does not resolve from .env; check service.json and replace the placeholder with a literal value",
    ]);
    const wrapped = [
      "services:",
      "  web: {image: nginx:$TAG,",
      '    hostname: "${HOSTNAME_VALUE}"}',
    ].join("\n");
    expect(labels(wrapped)).toEqual([
      "image in web uses $TAG, which flisk import does not resolve from .env; check service.json and replace the placeholder with a literal value",
      "hostname in web uses ${HOSTNAME_VALUE}, which flisk import does not resolve from .env; check service.json and replace the placeholder with a literal value",
    ]);
  });

  it("leaves an import without placeholders unchanged", () => {
    const compose = [
      "services:",
      "  api:",
      "    image: nginx:1.27",
      "    environment:",
      "      DB: db",
      "    ports:",
      '      - "8080:80"',
    ].join("\n");
    const plan = [
      "Read only: docker-compose.yml. Lines below are what flisk-import would write:",
      "  api  (service)",
      "    image:     nginx:1.27",
      "",
    ].join("\n");
    const coverage = importCoverageSummary(plan, {
      dir: ".",
      readFile: () => compose,
    });
    expect(coverage).toEqual({ dropped: [], approximated: [], byDesign: [] });
  });
});

describe("import coverage summary reports service secrets and configs (#590)", () => {
  it("names each secret and config a service references as dropped, with the replacement", () => {
    const compose = [
      "services:",
      "  api:",
      "    image: nginx:alpine",
      "    secrets: [token]",
      "    configs:",
      "      - cfg",
      "      - source: cfg2",
      "        target: /etc/cfg2",
      "  web:",
      "    image: nginx:alpine",
      "secrets:",
      "  token: { file: ./token.txt }",
      "configs:",
      "  cfg: { file: ./cfg.txt }",
      "",
    ].join("\n");
    const plan = [
      "Read only: docker-compose.yml. Lines below are the plan.",
      "Plan for . (stack app):",
      "  api   compose   services/app/api/service.json",
      "  web   compose   services/app/web/service.json",
      "",
    ].join("\n");
    const coverage = importCoverageSummary(plan, {
      dir: ".",
      readFile: () => compose,
    });
    expect(coverage.dropped.map((finding) => finding.label)).toEqual([
      'api: secret "token" is not translated; use secrets.required in service.json and the project .env instead',
      'api: configs "cfg", "cfg2" are not translated; Flisk does not mount Compose configs, so pass their values as env in service.json',
    ]);
    expect(
      coverage.dropped.every((finding) => finding.anchor === "cov-service-secrets-configs"),
    ).toBe(true);
    expect(formatCoverageBlock(coverage)).toContain("cov-service-secrets-configs");
  });

  it("prefers compose.yaml over docker-compose.yml when checking include targets (#599)", () => {
    const files: Record<string, string> = {
      [path.join("/proj", "compose.yaml")]: "include:\n  - from-compose.yaml\n",
      [path.join("/proj", "docker-compose.yml")]: "include:\n  - from-docker-compose.yml\n",
    };
    const missing = missingComposeIncludeTargets(
      "/proj",
      (p) => p in files,
      (p) => files[p] ?? null,
    );
    expect(missing).toEqual(["from-compose.yaml"]);
  });

  it("reports dropped extra_hosts, init, and stop_grace_period keys (#637)", () => {
    const compose = [
      "services:",
      "  api:",
      "    image: nginx",
      '    extra_hosts: ["host.docker.internal:host-gateway"]',
      "    init: true",
      "    stop_grace_period: 30s",
      "",
    ].join("\n");
    const plan = [
      "Read only: docker-compose.yml. Lines below are the plan.",
      "Plan for . (stack app):",
      "  api   compose   services/app/api/service.json",
      "",
    ].join("\n");
    const coverage = importCoverageSummary(plan, {
      dir: ".",
      readFile: () => compose,
    });
    expect(coverage.dropped.map((finding) => finding.label)).toContain(
      'service "api" keys not translated: extra_hosts, init, stop_grace_period',
    );
  });

  it("reports network_mode service, host, and none values with what to change (#595)", () => {
    const compose = [
      "services:",
      "  api:",
      "    image: nginx:alpine",
      "  worker:",
      "    image: busybox",
      '    network_mode: "service:api"',
      '    command: "echo hi"',
      "  hostsvc:",
      "    image: busybox",
      "    network_mode: host",
      "  isolated:",
      "    image: busybox",
      "    network_mode: none",
      "",
    ].join("\n");
    const plan = [
      "Read only: docker-compose.yml. Lines below are the plan.",
      "Plan for . (stack app):",
      "  api   compose   services/app/api/service.json",
      "  worker   compose   services/app/worker/service.json",
      "",
    ].join("\n");
    const coverage = importCoverageSummary(plan, {
      dir: ".",
      readFile: () => compose,
    });
    const labels = coverage.dropped.map((finding) => finding.label);
    expect(labels).toContain(
      'worker: network_mode "service:api" is not translated; worker gets its own network namespace, so call api by its service name instead of localhost',
    );
    expect(labels).toContain(
      'hostsvc: network_mode "host" is not translated; hostsvc runs on the default Flisk network instead of the host network, so publish the ports it needs and call other services by name',
    );
    expect(labels).toContain(
      'isolated: network_mode "none" is not translated; isolated runs on the default Flisk network instead of having no network, so remove network_mode or keep it out of the imported stack if it must stay isolated',
    );
  });

  it("still reports the other services when the plan names the network_mode of one (#595)", () => {
    const compose = [
      "services:",
      "  api:",
      "    network_mode: host",
      "  worker:",
      "    network_mode: none",
      "",
    ].join("\n");
    const reported = (plan: string) =>
      networkModeFindings(".", ["docker-compose.yml"], plan, () => compose).map(
        (finding) => finding.label.split(":")[0],
      );
    expect(reported("")).toEqual(["api", "worker"]);
    expect(reported("api: network_mode: host")).toEqual(["worker"]);
    expect(reported("  api  (service)\n    note: network_mode host is kept\n")).toEqual(["worker"]);
    // The target of a sidecar is named on the line, but it is not the service the line is about.
    expect(reported("worker: sidecarOf api")).toEqual(["api"]);
  });
});
