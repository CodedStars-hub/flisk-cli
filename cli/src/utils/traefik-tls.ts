// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { logVerbose } from "./errors.js";
import { findOnPath } from "./which.js";

export interface LocalTraefikTlsResult {
  status: "existing" | "mkcert" | "openssl" | "skipped";
  certPath: string;
  keyPath: string;
  configPath: string;
}

export interface LocalTraefikTlsDeps {
  findBinary?: (name: string) => string | null;
  exec?: typeof execFileSync;
}

const SAFE_DOMAIN_PATTERN = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/;

function nonEmptyFile(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).size > 0;
  } catch {
    return false;
  }
}

function parseSanDnsNames(subjectAltName: string | undefined): Set<string> {
  const names = new Set<string>();
  if (!subjectAltName) return names;
  for (const entry of subjectAltName.split(",")) {
    const trimmed = entry.trim();
    if (trimmed.startsWith("DNS:")) names.add(trimmed.slice(4).trim().toLowerCase());
  }
  return names;
}

function isExistingCertValid(certPath: string, sanHosts: string[]): boolean {
  try {
    const cert = new X509Certificate(readFileSync(certPath, "utf-8"));
    const from = Date.parse(cert.validFrom);
    const to = Date.parse(cert.validTo);
    const now = Date.now();
    if (Number.isNaN(from) || Number.isNaN(to) || now < from || now >= to) return false;
    const sanDns = parseSanDnsNames(cert.subjectAltName);
    return sanHosts.every(
      (host) =>
        sanDns.has(host) ||
        Boolean(cert.checkHost(host.startsWith("*.") ? `probe.${host.slice(2)}` : host)),
    );
  } catch {
    return false;
  }
}

export function buildTraefikTlsYaml(): string {
  return `# SYSTEM-GENERATED - DO NOT EDIT
tls:
  certificates:
    - certFile: /etc/traefik/dynamic/certs/local.crt
      keyFile: /etc/traefik/dynamic/certs/local.key
  stores:
    default:
      defaultCertificate:
        certFile: /etc/traefik/dynamic/certs/local.crt
        keyFile: /etc/traefik/dynamic/certs/local.key
`;
}

function buildSanHosts(projectDomain: string | undefined): string[] {
  const hosts = new Set<string>(["localhost", "*.localhost"]);
  const cleaned = projectDomain?.trim().toLowerCase();
  if (cleaned && SAFE_DOMAIN_PATTERN.test(cleaned)) {
    hosts.add(cleaned);
    hosts.add(`*.${cleaned}`);
  }
  return [...hosts];
}

/**
 * Generates a local TLS certificate and Traefik dynamic `tls.yml` under `.flisk/.flisk-out/traefik-dynamic/`
 * (gitignored, never committed) so `https://*.<project>.localhost` does not fall back to `TRAEFIK DEFAULT CERT`.
 * Uses `mkcert` when available, otherwise falls back to a self-signed `openssl` certificate.
 */
export function ensureLocalTraefikTls(
  projectRoot: string,
  projectDomain?: string,
  deps: LocalTraefikTlsDeps = {},
): LocalTraefikTlsResult {
  const dynamicDir = join(projectRoot, ".flisk", ".flisk-out", "traefik-dynamic");
  const certsDir = join(dynamicDir, "certs");
  const certPath = join(certsDir, "local.crt");
  const keyPath = join(certsDir, "local.key");
  const configPath = join(dynamicDir, "tls.yml");

  const sanHosts = buildSanHosts(projectDomain);

  if (
    nonEmptyFile(certPath) &&
    nonEmptyFile(keyPath) &&
    nonEmptyFile(configPath) &&
    isExistingCertValid(certPath, sanHosts)
  ) {
    return { status: "existing", certPath, keyPath, configPath };
  }

  const findBinary = deps.findBinary ?? findOnPath;
  const exec = deps.exec ?? execFileSync;
  const execOpts = {
    stdio: "pipe" as const,
    timeout: 15_000,
    windowsHide: process.platform === "win32",
  };

  mkdirSync(certsDir, { recursive: true });

  const tryTool = (status: "mkcert" | "openssl", args: string[]): LocalTraefikTlsResult | null => {
    const bin = findBinary(status);
    if (!bin) return null;
    try {
      exec(bin, args, execOpts);
      if (nonEmptyFile(certPath) && nonEmptyFile(keyPath)) {
        writeFileSync(configPath, buildTraefikTlsYaml(), "utf-8");
        return { status, certPath, keyPath, configPath };
      }
    } catch (err) {
      logVerbose(`${status} local TLS generation failed`, err);
    }
    return null;
  };

  const sanEntries = [...sanHosts.map((host) => `DNS:${host}`), "IP:127.0.0.1"].join(",");
  return (
    tryTool("mkcert", ["-cert-file", certPath, "-key-file", keyPath, ...sanHosts, "127.0.0.1"]) ??
    tryTool("openssl", [
      ..."req -x509 -newkey rsa:2048 -nodes -sha256 -days 365 -subj /CN=flisk-local-dev".split(" "),
      "-addext",
      `subjectAltName=${sanEntries}`,
      "-keyout",
      keyPath,
      "-out",
      certPath,
    ]) ?? { status: "skipped", certPath, keyPath, configPath }
  );
}
