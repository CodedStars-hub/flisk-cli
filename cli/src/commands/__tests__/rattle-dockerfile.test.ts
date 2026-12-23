// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { evaluateStarlark, tiltAvailable } from "../../test-support/index.js";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const dockerfileDir = join(repoRoot, "runtime/engine/topologies/platform/docker/dockerfile");
const languageDockerfile = join(dockerfileDir, "language_dockerfile.star");

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

// Text exactly as the engine generates it, written out with local() because tilt's result JSON does not carry print output.
function generated(expression: string): string {
  const dir = mkdtempSync(join(tmpdir(), "flisk-rattle-dockerfile-"));
  dirs.push(dir);
  const out = join(dir, "out");
  const result = evaluateStarlark(languageDockerfile, {
    args: `load(${JSON.stringify(languageDockerfile)}, 'generate_language_dockerfile', 'rattle_fetch_step')
local('cat > "' + ${JSON.stringify(out)} + '"', quiet = True, stdin = ${expression})
`,
  });
  expect(result.status, result.stderr).toBe(0);
  return readFileSync(out, "utf-8");
}

describe.skipIf(!tiltAvailable())("Rattle backend Dockerfile", { timeout: 30_000 }, () => {
  it("builds with rattle-build on linux/amd64, smoke-tests /health and ships curl for the health check", () => {
    const dockerfile = generated(
      "generate_language_dockerfile('services/shop/orders', 'rattle', 4100)",
    );
    expect(dockerfile).toContain("FROM --platform=linux/amd64 debian:bookworm-slim@sha256:");
    expect(dockerfile).toContain("AS toolchain");
    expect(dockerfile).toContain("RUN mkdir -p /out && rattle-build src/main.rt /out/app");
    expect(dockerfile).toContain("FROM build AS test");
    expect(dockerfile).toContain("curl -fsS http://127.0.0.1:4999/health");
    expect(dockerfile).toContain('[ "${ok:-}" = 1 ]');
    expect(dockerfile).toContain("AS production");
    expect(dockerfile).toContain("apt-get install -y --no-install-recommends curl");
    expect(dockerfile).toContain("COPY --from=build /out/app /usr/local/bin/app");
    expect(dockerfile).toContain("curl -f http://localhost:${PORT:-4100}/health");
    expect(dockerfile).toContain("EXPOSE 4100");
    expect(dockerfile).toContain('CMD ["app"]');
  });

  it("installs the CA bundle in the toolchain stage, which downloads the archive over HTTPS", () => {
    const dockerfile = generated(
      "generate_language_dockerfile('services/shop/orders', 'rattle', 4100)",
    );
    const toolchain = dockerfile.slice(
      dockerfile.indexOf("AS toolchain"),
      dockerfile.indexOf("AS build"),
    );
    // --no-install-recommends leaves ca-certificates out, and curl then fails with "(77) error setting certificate file".
    expect(toolchain).toContain("apt-get install -y --no-install-recommends curl ca-certificates");
    expect(toolchain.indexOf("ca-certificates")).toBeLessThan(toolchain.indexOf("curl -fsSL"));
  });

  it("matches what rattle_toolchain.star pins: a clear failure while nothing is pinned, else a checked download", () => {
    const pin = readFileSync(join(dockerfileDir, "rattle_toolchain.star"), "utf-8");
    const dockerfile = generated(
      "generate_language_dockerfile('services/shop/orders', 'rattle', 4100)",
    );
    if (/"url": ""/.test(pin)) {
      expect(dockerfile).toContain("The Rattle toolchain is not published yet.");
    } else {
      const url = pin.match(/"url": "([^"]+)"/)?.[1] ?? "";
      const sha = pin.match(/"sha256": "([0-9a-f]{64})"/)?.[1] ?? "";
      expect(url).toMatch(/^https:\/\/github\.com\/flisk-sh\/flisk-cli\/releases\/download\//);
      expect(dockerfile).toContain(`curl -fsSL ${url} -o /tmp/rattle.tar.gz`);
      expect(dockerfile).toContain(`echo "${sha}  /tmp/rattle.tar.gz" | sha256sum -c -`);
    }
  });

  it("downloads a pinned archive and checks its sha256 before unpacking it", () => {
    const step = generated(
      `rattle_fetch_step({'url': 'https://github.com/flisk-sh/flisk-cli/releases/download/t/r.tar.gz', 'sha256': '${"ab".repeat(32)}'})`,
    );
    const download = step.indexOf(
      "curl -fsSL https://github.com/flisk-sh/flisk-cli/releases/download/t/r.tar.gz",
    );
    const check = step.indexOf(`echo "${"ab".repeat(32)}  /tmp/rattle.tar.gz" | sha256sum -c -`);
    const unpack = step.indexOf("tar -xzf /tmp/rattle.tar.gz -C /opt/rattle --strip-components=1");
    expect(download).toBeGreaterThan(-1);
    expect(check).toBeGreaterThan(download);
    expect(unpack).toBeGreaterThan(check);
  });

  it("fails the image build, not flisk up, when the pin is empty", () => {
    const step = generated("rattle_fetch_step({'url': '', 'sha256': ''})");
    expect(step).toContain("The Rattle toolchain is not published yet.");
    expect(step).toContain("exit 1");
  });
});
