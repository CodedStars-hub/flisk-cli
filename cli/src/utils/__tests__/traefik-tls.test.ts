// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildTraefikTlsYaml, ensureLocalTraefikTls } from "../traefik-tls.js";

describe("ensureLocalTraefikTls (#991)", () => {
  let root: string;
  const onlyOpenssl = (name: string) => (name === "openssl" ? "/usr/bin/openssl" : null);
  const onlyMkcert = (name: string) => (name === "mkcert" ? "/usr/local/bin/mkcert" : null);
  const opensslDeps = { findBinary: onlyOpenssl, exec: execFileSync };
  const stubExec = (certFlag: string, keyFlag: string) =>
    vi.fn((_cmd: string, args: readonly string[]) => {
      writeFileSync(args[args.indexOf(certFlag) + 1] as string, "CERT");
      writeFileSync(args[args.indexOf(keyFlag) + 1] as string, "KEY");
      return Buffer.from("");
    });

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "flisk-tls-test-"));
  });

  afterEach(() => {
    vi.useRealTimers();
    rmSync(root, { recursive: true, force: true });
  });

  it("prefers mkcert when available and writes tls.yml", () => {
    const exec = stubExec("-cert-file", "-key-file");
    const result = ensureLocalTraefikTls(root, "dock3.localhost", {
      findBinary: onlyMkcert,
      exec: exec as unknown as typeof execFileSync,
    });
    expect(result.status).toBe("mkcert");
    expect(existsSync(result.certPath)).toBe(true);
    expect(existsSync(result.keyPath)).toBe(true);
    expect(readFileSync(result.configPath, "utf-8")).toBe(buildTraefikTlsYaml());
    expect(exec.mock.calls[0]?.[1]).toContain("*.dock3.localhost");
    expect(exec.mock.calls[0]?.[1]).toContain("127.0.0.1");
  });

  it("falls back to openssl when mkcert is unavailable", () => {
    const exec = stubExec("-out", "-keyout");
    const result = ensureLocalTraefikTls(root, "shop.localhost", {
      findBinary: onlyOpenssl,
      exec: exec as unknown as typeof execFileSync,
    });
    expect(result.status).toBe("openssl");
    expect(existsSync(result.configPath)).toBe(true);
    expect(exec.mock.calls[0]?.[1]).toContain(
      "subjectAltName=DNS:localhost,DNS:*.localhost,DNS:shop.localhost,DNS:*.shop.localhost,IP:127.0.0.1",
    );
  });

  it("reuses existing valid cert covering the requested domain without calling mkcert or openssl", () => {
    expect(ensureLocalTraefikTls(root, "dock3.localhost", opensslDeps).status).toBe("openssl");
    const exec = vi.fn();
    const result = ensureLocalTraefikTls(root, "dock3.localhost", {
      findBinary: onlyOpenssl,
      exec: exec as unknown as typeof import("node:child_process").execFileSync,
    });
    expect(result.status).toBe("existing");
    expect(exec).not.toHaveBeenCalled();
  });

  it("regenerates when the project domain changes in the same directory", () => {
    expect(ensureLocalTraefikTls(root, "alpha.localhost", opensslDeps).status).toBe("openssl");
    const second = ensureLocalTraefikTls(root, "beta.localhost", opensslDeps);
    expect(second.status).toBe("openssl");
    const cert = new X509Certificate(readFileSync(second.certPath, "utf-8"));
    expect(cert.checkHost("api.beta.localhost")).toBe("*.beta.localhost");
  });

  it("regenerates when the cached certificate is expired", () => {
    expect(ensureLocalTraefikTls(root, "dock3.localhost", opensslDeps).status).toBe("openssl");
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 400 * 24 * 60 * 60 * 1000);
    const exec = vi.fn((_cmd: string, args: readonly string[]) => {
      writeFileSync(args[args.indexOf("-out") + 1] as string, "RENEWED_CERT");
      writeFileSync(args[args.indexOf("-keyout") + 1] as string, "RENEWED_KEY");
      return Buffer.from("");
    });
    const second = ensureLocalTraefikTls(root, "dock3.localhost", {
      findBinary: onlyOpenssl,
      exec: exec as unknown as typeof import("node:child_process").execFileSync,
    });
    expect(second.status).toBe("openssl");
    expect(exec).toHaveBeenCalledTimes(1);
  });

  it("returns skipped when neither mkcert nor openssl is on PATH", () => {
    const result = ensureLocalTraefikTls(root, "dock3.localhost", {
      findBinary: () => null,
    });

    expect(result.status).toBe("skipped");
    expect(existsSync(result.configPath)).toBe(false);
  });
});
