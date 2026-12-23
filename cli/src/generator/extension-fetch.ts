// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
// Fetches the paid-tier "premium" resource bundle (playwright, c4-diagram,
// logging, agents-md, sablier, verdaccio, and a few other extras - see
// flisk-cli-extensions/premium/) from the gated distribution worker, when a
// license key is configured. The free engine never needs this for its own
// resources - docker-compose, npm, bun, etc. are already public in this
// repo, no key required.
//
// DDD (domain-driven-design scaffolding) is the one paid feature that is
// NOT a file overlay: it's gated separately by hasDddLicense() below, via
// the shared hasLiveResourceLicense() helper, since its code stays in this
// public repo and is turned on/off by a runtime check rather than swapped
// in - see that helper's own comment for why it can't just be added to
// KNOWN_RESOURCES. hasVerdaccioLicense()/hasSablierLicense() also use that
// same helper, but only to print a "this needs a license" warning in
// template-engine.ts - Verdaccio and Sablier's real gate is the file
// overlay above (their public files are disabled stubs, not gated code).
//
// The worker (flisk-extension-dist) is the real access-control boundary: it
// checks the key against BUNDLES_REPO/keys/*.json - existence, activation/
// expiry dates, granted resources, and a per-key project limit - before
// serving anything. This client just asks and, if granted, unpacks the
// result over the vendored stub files so the generator pipeline picks up
// the real implementations transparently. See
// flisk-extension-dist/src/index.ts for the server-side enforcement and
// flisk-extension-dist/src/project-limit.ts for the project-limit logic.

import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { CHECKOUT_ID_RELATIVE_PATH, getCheckoutId } from "../utils/checkout-id.js";
import { FliskError } from "../utils/errors.js";
import { extractTarball } from "../utils/tar.js";

// The worker keeps its pre-rename name (tdk-extension-dist, see wrangler.toml
// in flisk-extension-dist); the worker name sets the hostname, so the live
// host is still tdk-*. Switch back once the worker itself is renamed.
const DEFAULT_ENDPOINT =
  "https://tdk-extension-dist.oranguman.workers.dev/v1/premium/bundle.tar.gz";

// Tried in order until one is granted - the worker unlocks the whole
// bundle on the first resource name a key is found to grant, since
// premium.tar.gz ships all paid resources together. Keep in sync with
// what issue-key.yml/update-key.yml accept as `resources` entries.
const KNOWN_RESOURCES = [
  "playwright",
  "c4-diagram",
  "logging",
  "agents-md",
  "sablier",
  "verdaccio",
];

// Re-check the license periodically rather than trusting a local cache
// forever - an expired or revoked key shouldn't keep unlocking premium
// content indefinitely just because it worked once.
const CACHE_TTL_MS = 12 * 60 * 60 * 1000;

// A denial is remembered much shorter than a grant: long enough that a run
// of commands (or a script creating many projects) asks once, short enough
// that a renewed key works soon after.
const DENIAL_TTL_MS = 10 * 60 * 1000;

// Only the most recent projects refused at the limit are kept on file.
const MAX_DENIED_PROJECTS = 200;

// Maps each file's path inside premium.tar.gz to where it belongs in the
// vendored engine output, so the generator pipeline finds it in the same
// place the free stub (or, for the never-wired items, nothing at all)
// used to be.
const PREMIUM_PATH_MAP: Record<string, string> = {
  "typescript/playwright_config.star":
    "engine/topologies/tilt/generators/typescript/playwright_config.star",
  "generators/agents_md.star": "engine/topologies/tilt/generators/agents_md.star",
  "c4_diagram.star": "engine/topologies/tilt/generators/c4_diagram.star",
  "observability/logging.star": "engine/topologies/platform/observability/logging.star",
  "generators/database_provisioner.star":
    "engine/topologies/tilt/generators/database_provisioner.star",
  "generators/dependency_manifest.star":
    "engine/topologies/tilt/generators/dependency_manifest.star",
  "generators/fixed_frontend_tsconfig.star":
    "engine/topologies/tilt/generators/typescript/fixed_frontend_tsconfig.star",
  "synthetic_monitor.star": "engine/resources/synthetic_monitor.star",
  "synthetic-monitor-topology.star": "engine/topologies/platform/services/synthetic-monitor.star",
  "database-management-service.yaml": "platform/services/platform/database-management/service.yaml",
  "networking/sablier_container_cycle.star":
    "engine/topologies/platform/docker/networking/sablier_container_cycle.star",
  "registries/verdaccio_loader.star": "engine/topologies/platform/registries/verdaccio_loader.star",
};

function getLicenseKey(): string | null {
  return process.env.FLISK_LICENSE_KEY?.trim() || null;
}

function getEndpoint(): string {
  return process.env.FLISK_PREMIUM_ENDPOINT?.trim() || DEFAULT_ENDPOINT;
}

const PRIVATE_DIR_MODE = 0o700;
const PRIVATE_FILE_MODE = 0o600;

/**
 * Cache directory for a license key: `~/.flisk/cache/premium-<hash>`.
 *
 * Cache is per-key (not shared across different keys on the same machine)
 * so switching license keys doesn't serve a stale bundle fetched under a
 * different plan. The directory name is the first 12 hex characters of the
 * key's SHA-256, never any part of the key itself: the key is a credential,
 * and the old `premium-<key>` name leaked it into `ls`, backups, screen
 * shares and shell history (#979).
 */
export function premiumCacheDir(key: string): string {
  return join(homedir(), ".flisk", "cache", `premium-${keyDigest(key)}`);
}

function keyDigest(key: string): string {
  return createHash("sha256").update(key).digest("hex").slice(0, 12);
}

// The pre-#979 directory name, which embedded the (sanitised) key. Only
// used to find and migrate or remove caches written by older versions.
function legacyPremiumCacheDir(key: string): string {
  const safeName = key.replace(/[^a-zA-Z0-9_-]/g, "_");
  return join(homedir(), ".flisk", "cache", `premium-${safeName}`);
}

function cacheTarballPath(key: string): string {
  return join(premiumCacheDir(key), "premium.tar.gz");
}

// Best-effort chmod: on Windows the POSIX mode bits largely do not apply,
// and a cache that cannot be tightened is still better than no cache.
function tryChmod(path: string, mode: number): void {
  try {
    chmodSync(path, mode);
  } catch {
    // Ignore: see above.
  }
}

// Creates dir (a premium cache dir or a directory inside one) and tightens
// every level from ~/.flisk down to it to 0700, including levels an older
// version created world-readable. mkdir's mode only applies to directories
// it creates, and umask can still strip bits, so chmod each level.
function ensurePrivateCacheDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: PRIVATE_DIR_MODE });
  const home = homedir();
  let current = home;
  for (const part of relative(home, dir).split(sep).filter(Boolean)) {
    current = join(current, part);
    tryChmod(current, PRIVATE_DIR_MODE);
  }
}

// Writes a cache file 0600. writeFileSync's mode only applies when the file
// is created, so chmod afterwards to tighten a pre-existing file too.
function writePrivateCacheFile(path: string, data: Buffer | string): void {
  ensurePrivateCacheDir(dirname(path));
  writeFileSync(path, data, { mode: PRIVATE_FILE_MODE });
  tryChmod(path, PRIVATE_FILE_MODE);
}

// Tightens a whole cache tree (the migrated legacy dir, or the extracted
// bundle, whose files arrive with the tarball's 0644/0755 modes) to 0700
// directories and 0600 files. Symlinks are left alone, never followed.
function tightenPrivateTree(root: string): void {
  let stat: ReturnType<typeof lstatSync>;
  try {
    stat = lstatSync(root);
  } catch {
    return;
  }
  if (stat.isSymbolicLink()) return;
  if (!stat.isDirectory()) {
    tryChmod(root, PRIVATE_FILE_MODE);
    return;
  }
  tryChmod(root, PRIVATE_DIR_MODE);
  let entries: string[];
  try {
    entries = readdirSync(root);
  } catch {
    return;
  }
  for (const entry of entries) tightenPrivateTree(join(root, entry));
}

/**
 * Moves a pre-#979 `premium-<key>` cache to its hashed directory, so a
 * valid key keeps its cached bundle and access checks instead of
 * re-downloading, and the key stops appearing in the path. When both
 * directories exist, entries missing from the hashed one are moved over
 * (the hashed copy wins a clash) and the legacy directory is removed.
 * Best-effort: a failed migration just means the next fetch re-downloads.
 */
function migrateLegacyPremiumCache(key: string): void {
  const legacyDir = legacyPremiumCacheDir(key);
  const cacheDir = premiumCacheDir(key);
  if (legacyDir === cacheDir || !existsSync(legacyDir)) return;
  try {
    if (!existsSync(cacheDir)) {
      ensurePrivateCacheDir(dirname(cacheDir));
      renameSync(legacyDir, cacheDir);
    } else {
      ensurePrivateCacheDir(cacheDir);
      for (const entry of readdirSync(legacyDir)) {
        const from = join(legacyDir, entry);
        const to = join(cacheDir, entry);
        if (!existsSync(to)) renameSync(from, to);
      }
      rmSync(legacyDir, { recursive: true, force: true });
    }
    ensurePrivateCacheDir(cacheDir);
    tightenPrivateTree(cacheDir);
  } catch {
    // Best-effort: see above. The legacy directory may remain; the release
    // note tells users old premium-* cache folders can be deleted.
  }
}

// Only a fresh grant is worth retaining: the live reader already treats a
// grant older than CACHE_TTL_MS as expired, so keeping one here would pin
// its cache directory in place indefinitely after a denial.
function isGrantedAccessFile(path: string): boolean {
  if (!isCacheFresh(path)) return false;
  try {
    const cached = JSON.parse(readFileSync(path, "utf-8")) as { granted?: unknown };
    return cached.granted === true;
  } catch {
    return false;
  }
}

/**
 * Removes what a denied key must not leave behind (#979): denied or
 * unreadable `*-access.json` entries, and, when the bundle itself was
 * denied, the stale tarball and its extraction. Fresh granted access
 * entries for other resources (for example a ddd-only key) are kept, while
 * expired grants are pruned like denials. The cache
 * directory itself is removed once nothing is left in it; unknown files
 * are never deleted, so a directory holding some stays, hashed and 0700.
 */
function pruneDeniedPremiumCache(
  key: string,
  options: { bundleDenied?: boolean; deniedResource?: string } = {},
): void {
  const cacheDir = premiumCacheDir(key);
  try {
    if (!existsSync(cacheDir)) return;
    if (options.bundleDenied) {
      rmSync(join(cacheDir, "premium.tar.gz"), { force: true });
      rmSync(join(cacheDir, "extracted"), { recursive: true, force: true });
    }
    for (const entry of readdirSync(cacheDir)) {
      // The just-denied resource goes even if an older grant is on file;
      // other resources go only when their entry is not a grant.
      const isDeniedResource = entry === `${options.deniedResource}-access.json`;
      if (
        entry.endsWith("-access.json") &&
        (isDeniedResource || !isGrantedAccessFile(join(cacheDir, entry)))
      ) {
        rmSync(join(cacheDir, entry), { force: true });
      }
    }
    if (readdirSync(cacheDir).length === 0) rmSync(cacheDir, { recursive: true, force: true });
  } catch {
    // Best-effort cleanup; the denial itself is already decided.
  }
}

/**
 * How far a denial reaches, read from the worker's response body (see
 * checkPremiumAccess() in flisk-extension-dist/src/index.ts):
 * - `key`: the key itself is refused, for every resource and project.
 * - `limit`: the key is full. Every resource gets the same answer, but
 *   projects registered before it filled up are still served.
 * - `bundle`: every bundle resource was refused one by one. Says nothing
 *   about other resources such as ddd.
 */
type DenialScope = "key" | "limit" | "bundle";

interface RememberedDenial {
  scope: DenialScope;
  reason: string;
  checkedAt: number;
  endpoint: string;
  /** Projects the worker refused at the limit; only set for that scope. */
  projectIds: string[];
}

function denialScope(reason: string): "key" | "limit" | null {
  if (/^project limit reached\b/.test(reason)) return "limit";
  if (/^key (deleted|not found|expired|not yet active)\b/.test(reason)) return "key";
  return null;
}

// A file of its own beside the premium-<hash> directories, so a denied key
// still leaves no such directory behind (#979).
function denialPath(key: string): string {
  return join(homedir(), ".flisk", "cache", `denied-${keyDigest(key)}.json`);
}

function readDenial(key: string): RememberedDenial | null {
  try {
    const denial = JSON.parse(readFileSync(denialPath(key), "utf-8")) as RememberedDenial;
    const age = Date.now() - denial.checkedAt;
    const isUsable =
      age >= 0 &&
      age < DENIAL_TTL_MS &&
      denial.endpoint === getEndpoint() &&
      Array.isArray(denial.projectIds);
    return isUsable ? denial : null;
  } catch {
    return null;
  }
}

function rememberDenial(key: string, scope: DenialScope, reason: string, projectId: string): void {
  const previous = readDenial(key);
  const earlier = previous?.scope === "limit" ? previous.projectIds : [];
  const denial: RememberedDenial = {
    scope,
    reason,
    checkedAt: Date.now(),
    endpoint: getEndpoint(),
    projectIds:
      scope === "limit" ? [...new Set([...earlier, projectId])].slice(-MAX_DENIED_PROJECTS) : [],
  };
  try {
    writePrivateCacheFile(denialPath(key), JSON.stringify(denial));
  } catch {
    // Best-effort: a write failure just means we ask again next time.
  }
}

function forgetDenial(key: string): void {
  try {
    rmSync(denialPath(key), { force: true });
  } catch {
    // Best-effort: it expires on its own.
  }
}

// True when the project's id was created after `time`. The birth time is
// used because `flisk up` can rewrite the file; where the file system has
// none it reads as 0, which counts as older, so the worker is asked.
function isProjectCreatedAfter(projectRoot: string, time: number): boolean {
  try {
    return statSync(join(projectRoot, CHECKOUT_ID_RELATIVE_PATH)).birthtimeMs > time;
  } catch {
    return false;
  }
}

/**
 * Returns the remembered denial that already answers this check, or null
 * when the worker must be asked. At the project limit only a project the
 * worker refused, or one created since, is known to be denied: an older one
 * may be registered, and must not lose premium because another was refused.
 */
function findRememberedDenial(
  key: string,
  projectRoot: string,
  projectId: string,
  check: "bundle" | "live",
): RememberedDenial | null {
  const denial = readDenial(key);
  if (!denial) return null;
  if (denial.scope === "key") return denial;
  if (denial.scope === "bundle") return check === "bundle" ? denial : null;
  const isDenied =
    denial.projectIds.includes(projectId) || isProjectCreatedAfter(projectRoot, denial.checkedAt);
  return isDenied ? denial : null;
}

function describeRememberedDenial(denial: RememberedDenial): string {
  const minutes = Math.max(1, Math.ceil((denial.checkedAt + DENIAL_TTL_MS - Date.now()) / 60_000));
  return `${denial.reason}; checking again in ${minutes} min`;
}

function isCacheFresh(path: string): boolean {
  if (!existsSync(path)) return false;
  return Date.now() - statSync(path).mtimeMs < CACHE_TTL_MS;
}

// Sends the key as `Authorization: Bearer`, never in the URL, where request
// logs and proxies record it. A worker deployed before it read the header
// answers 401 "missing key" (a current one only returns 401 when it gets no
// key at all), so retry that once with the old `?key=` - premium keeps
// working until the worker is updated. Drop the retry once it is.
async function fetchPremium(key: string, resource: string, projectId: string): Promise<Response> {
  const url =
    `${getEndpoint()}?resource=${encodeURIComponent(resource)}` +
    `&projectId=${encodeURIComponent(projectId)}`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${key}` } });
  if (res.status !== 401) return res;
  await res.arrayBuffer().catch(() => undefined);
  return fetch(`${url}&key=${encodeURIComponent(key)}`);
}

async function readDenialReason(res: Response): Promise<string> {
  const body = await res.text().catch(() => "");
  return body.trim().slice(0, 200);
}

function premiumDiagnosticsEnabled(): boolean {
  return process.env.FLISK_PREMIUM_DIAGNOSTICS === "1";
}

export interface OverlayLogOptions {
  /** Suppress informational status lines (for example `--quiet` or `--json` commands). */
  quiet?: boolean;
}

function isJsonCliInvocation(): boolean {
  const args = process.argv.slice(2);
  const end = args.indexOf("--");
  const active = end === -1 ? args : args.slice(0, end);
  return active.includes("--json") || active.includes("--json-legacy");
}

function writeOverlayInfo(message: string, options: OverlayLogOptions = {}): void {
  const json = isJsonCliInvocation();
  if (options.quiet || json) {
    if (premiumDiagnosticsEnabled()) console.error(message);
    return;
  }
  if (!process.stdout.isTTY) {
    console.error(message);
    return;
  }
  console.info(message);
}

function writeOverlaySuccess(message: string, options: OverlayLogOptions = {}): void {
  if (options.quiet || isJsonCliInvocation()) return;
  if (!process.stdout.isTTY) {
    console.error(message);
    return;
  }
  console.log(message);
}

// `denied` is true only when the worker refused the whole key, or every
// resource probe answered 401/403: the key grants no bundle. A network error
// or an unexpected status is not a denial, and must not prune a stale cache
// the next run can still use.
interface PremiumBundleResult {
  bundle: Buffer | null;
  denied: boolean;
}

async function fetchPremiumBundle(
  key: string,
  projectId: string,
  options: OverlayLogOptions = {},
): Promise<PremiumBundleResult> {
  const attempts: string[] = [];
  for (const resource of KNOWN_RESOURCES) {
    let res: Response;
    try {
      res = await fetchPremium(key, resource, projectId);
    } catch (err) {
      console.warn(`⚠️  Premium fetch failed (network error): ${(err as Error).message}`);
      return { bundle: null, denied: false };
    }

    if (res.ok) {
      const bundle = Buffer.from(await res.arrayBuffer());
      if (premiumDiagnosticsEnabled()) {
        writeOverlayInfo(
          `🔎 Premium entitlement probe: granted resource=${resource} (HTTP ${res.status}); prior denials=${attempts.join(", ") || "none"}`,
          options,
        );
        writeOverlayInfo(`🔎 Premium bundle download: ${bundle.byteLength} bytes`, options);
      }
      return { bundle, denied: false };
    }
    if (res.status === 401 || res.status === 403) {
      const reason = await readDenialReason(res);
      const scope = denialScope(reason);
      if (scope) {
        // The other resources would get the same answer: stop here.
        console.warn(`⚠️  Premium entitlement probes denied: ${resource}=${res.status} (${reason})`);
        rememberDenial(key, scope, reason, projectId);
        return { bundle: null, denied: true };
      }
      // Not granted for this specific resource name - try the next one
      // before concluding the key has nothing to offer.
      attempts.push(`${resource}=${res.status}`);
      continue;
    }
    // Anything else (404 missing bundle release, 502 upstream failure,
    // etc.) won't be fixed by trying a different resource name.
    console.warn(
      `⚠️  Premium fetch failed: ${resource} returned HTTP ${res.status}; prior entitlement probes: ${attempts.join(", ") || "none"}`,
    );
    return { bundle: null, denied: false };
  }
  console.warn(`⚠️  Premium entitlement probes denied: ${attempts.join(", ")}`);
  rememberDenial(key, "bundle", "key grants no premium bundle resource", projectId);
  return { bundle: null, denied: true };
}

/**
 * Fetches (with a local, time-limited cache) the premium bundle for the
 * configured license key and overlays its files onto the already-vendored
 * free engine at destDir. Best-effort: returns false (never throws) if
 * there's no key configured, the key doesn't grant anything, or the fetch
 * fails - the caller should keep going with the free engine either way.
 *
 * Returns true only when the overlay actually changes at least one file. A
 * file whose premium content is identical to what is already staged is
 * left alone, and a run that changes nothing prints nothing about
 * unlocking: the overlaid files live in the git-ignored engine output, so
 * a file count here can never match the tracked files the project changed
 * (#148) and is not printed at all.
 */
export async function applyPremiumOverlay(
  projectRoot: string,
  destDir: string,
  options: OverlayLogOptions = {},
): Promise<boolean> {
  const key = getLicenseKey();
  if (!key) return false;

  migrateLegacyPremiumCache(key);
  const tarballPath = cacheTarballPath(key);
  const diagnostics = premiumDiagnosticsEnabled();

  if (!isCacheFresh(tarballPath)) {
    if (diagnostics)
      writeOverlayInfo(
        "🔎 Premium bundle cache: miss; requesting bundle from distribution service",
        options,
      );
    const projectId = getCheckoutId(projectRoot);
    const remembered = findRememberedDenial(key, projectRoot, projectId, "bundle");
    if (remembered) {
      console.warn(
        `⚠️  No premium resources unlocked for this key - using free tier only (${describeRememberedDenial(remembered)}).`,
      );
      return false;
    }
    const { bundle, denied } = await fetchPremiumBundle(key, projectId, options);
    if (!bundle) {
      // A denied key leaves no cache directory behind (#979). Nothing was
      // created for a first-time denied key; this prunes a stale bundle
      // left from when the key still worked.
      if (denied) pruneDeniedPremiumCache(key, { bundleDenied: true });
      console.warn("⚠️  No premium resources unlocked for this key - using free tier only.");
      return false;
    }
    forgetDenial(key);
    writePrivateCacheFile(tarballPath, bundle);
  } else {
    ensurePrivateCacheDir(dirname(tarballPath));
    tryChmod(tarballPath, PRIVATE_FILE_MODE);
    if (diagnostics)
      writeOverlayInfo("🔎 Premium bundle cache: hit (cached bundle reused)", options);
  }

  try {
    const extractDir = join(tarballPath, "..", "extracted");
    ensurePrivateCacheDir(extractDir);
    extractTarball(readFileSync(tarballPath), extractDir);
    // Extracted files carry the tarball's modes; the cache tree is 0700/0600.
    tightenPrivateTree(extractDir);

    let mapped = 0;
    const missing: string[] = [];
    const changed: string[] = [];
    for (const [src, dest] of Object.entries(PREMIUM_PATH_MAP)) {
      const from = join(extractDir, src);
      if (!existsSync(from)) {
        missing.push(src);
        continue;
      }
      mapped++;
      const to = join(destDir, dest);
      const next = readFileSync(from);
      if (existsSync(to) && readFileSync(to).equals(next)) continue;
      mkdirSync(join(to, ".."), { recursive: true });
      writeFileSync(to, next);
      changed.push(dest);
    }

    const sablierPath = join(extractDir, "networking/sablier_container_cycle.star");
    if (diagnostics) {
      writeOverlayInfo(
        `🔎 Premium bundle contents: mapped=${mapped}/${Object.keys(PREMIUM_PATH_MAP).length}; sablier_overlay=${existsSync(sablierPath) ? "present" : "MISSING"}`,
        options,
      );
    }
    if (missing.length > 0) {
      writeOverlayInfo(`🔎 Premium bundle missing mapped files: ${missing.join(", ")}`, options);
    }
    if (!existsSync(sablierPath) && diagnostics) {
      const sablierGranted = await hasSablierLicense(projectRoot, options);
      writeOverlayInfo(
        `🔎 Sablier entitlement check: ${sablierGranted ? "granted" : "not confirmed"}; compare with sablier_overlay above to distinguish license access from bundle contents`,
        options,
      );
    }

    if (diagnostics && changed.length > 0) {
      writeOverlayInfo(`🔎 Premium resources changed: ${changed.join(", ")}`, options);
    }
    if (changed.length > 0) {
      writeOverlaySuccess("✓ Premium resources unlocked", options);
      return true;
    }
    return false;
  } catch (err) {
    console.warn(`⚠️  Failed to apply premium overlay: ${(err as Error).message}`);
    return false;
  }
}

function liveResourceAccessCachePath(key: string, resource: string): string {
  return join(premiumCacheDir(key), `${resource}-access.json`);
}

/**
 * Checks whether the configured license key grants a given "live" premium
 * resource. Originally added for resources with nothing to swap on disk
 * (ddd is still exactly that: gated code baked into the free engine, no
 * file overlay). verdaccio and sablier also use this - not because they
 * lack a PREMIUM_PATH_MAP entry (they have one now), but because their
 * public files are already disabled stubs regardless of license, so this
 * check only ever drives a "you need a license for this" warning in
 * template-engine.ts, never an actual enable/disable decision. Can't reuse
 * KNOWN_RESOURCES/fetchPremiumBundle for that warning either: that loop
 * stops at the FIRST resource the key grants and would report false for a
 * key that grants this resource but not, say, playwright (or vice versa).
 *
 * Best-effort: returns false if there's no key, the fetch
 * fails, or the worker denies the resource - the caller decides what "not
 * licensed" means. Caches a grant (not the bundle itself, which we never
 * need here) for CACHE_TTL_MS so repeated checks don't re-download the
 * full premium.tar.gz just to read a status code. A denial of this one
 * resource is not cached, so it probes again next time; a denial of the
 * whole key is remembered for DENIAL_TTL_MS (see findRememberedDenial).
 * Neither leaves a premium cache directory behind (#979). With cachedOnly,
 * an unavailable fresh result throws instead of contacting the server or
 * writing state.
 */
async function hasLiveResourceLicense(
  projectRoot: string,
  resource: string,
  options: { cachedOnly?: boolean; quiet?: boolean } = {},
): Promise<boolean> {
  const key = getLicenseKey();
  if (!key) return false;

  // A preview writes nothing, so it reads a legacy cache where it lies and
  // leaves migration to the next normal run.
  if (!options.cachedOnly) migrateLegacyPremiumCache(key);
  let cachePath = liveResourceAccessCachePath(key, resource);
  if (options.cachedOnly && !existsSync(cachePath)) {
    const legacyPath = join(legacyPremiumCacheDir(key), `${resource}-access.json`);
    if (existsSync(legacyPath)) cachePath = legacyPath;
  }
  if (isCacheFresh(cachePath)) {
    try {
      const cached = JSON.parse(readFileSync(cachePath, "utf-8")) as { granted: boolean };
      writeOverlayInfo(
        `🔎 ${resource} entitlement probe: cache=${cached.granted === true ? "granted" : "denied"}`,
        options,
      );
      if (cached.granted === true) {
        if (!options.cachedOnly) {
          ensurePrivateCacheDir(dirname(cachePath));
          tryChmod(cachePath, PRIVATE_FILE_MODE);
        }
        return true;
      }
      // A cached denial can only come from an older version. Answer from
      // it once, then prune it so no directory is left behind (#979).
      if (!options.cachedOnly) pruneDeniedPremiumCache(key, { deniedResource: resource });
      return false;
    } catch {
      // Corrupt/unreadable cache - fall through and re-check live.
    }
  }

  // A preview must not create a project ID, write a cache, or register a new project with the license server.
  if (options.cachedOnly) {
    throw new FliskError(`Cannot verify the ${resource} license from a fresh local cache.`, [
      "Preview without --ddd, or first verify the license with a normal licensed command.",
    ]);
  }
  const projectId = getCheckoutId(projectRoot);
  const remembered = findRememberedDenial(key, projectRoot, projectId, "live");
  if (remembered) {
    writeOverlayInfo(
      `🔎 ${resource} entitlement probe: denied (${describeRememberedDenial(remembered)})`,
      options,
    );
    return false;
  }

  let granted = false;
  let denied = false;
  try {
    const res = await fetchPremium(key, resource, projectId);
    granted = res.ok;
    denied = res.status === 401 || res.status === 403;
    writeOverlayInfo(
      `🔎 ${resource} entitlement probe: HTTP ${res.status} (${granted ? "granted" : "denied"})`,
      options,
    );
    if (denied) {
      const reason = await readDenialReason(res);
      const scope = denialScope(reason);
      if (scope) rememberDenial(key, scope, reason, projectId);
    } else if (res.body) {
      // Drain the body (a full premium.tar.gz on success) so we don't leave
      // it dangling - we only need the status, not the content.
      await res.arrayBuffer().catch(() => undefined);
    }
  } catch (err) {
    console.warn(`⚠️  ${resource} license check failed (network error): ${(err as Error).message}`);
    return false;
  }

  if (granted) {
    forgetDenial(key);
    try {
      writePrivateCacheFile(
        liveResourceAccessCachePath(key, resource),
        JSON.stringify({ granted, checked: new Date().toISOString() }),
      );
    } catch {
      // Best-effort cache; a write failure just means we re-check next time.
    }
  } else if (denied) {
    // Not cached, and no directory left behind for a wholly denied key.
    // An unexpected status is not a denial and prunes nothing.
    pruneDeniedPremiumCache(key, { deniedResource: resource });
  }

  return granted;
}

/** Checks whether the configured license key grants the "verdaccio" resource. */
export async function hasVerdaccioLicense(
  projectRoot: string,
  options: OverlayLogOptions = {},
): Promise<boolean> {
  return hasLiveResourceLicense(projectRoot, "verdaccio", options);
}

/**
 * Checks whether the configured license key grants the "ddd" resource
 * (domain-driven-design folder structure + path aliases for backend
 * resources - see generate_backend_path_aliases() in
 * engine/topologies/tilt/generators/vite/helpers.star).
 */
export async function hasDddLicense(
  projectRoot: string,
  options: { cachedOnly?: boolean; quiet?: boolean } = {},
): Promise<boolean> {
  return hasLiveResourceLicense(projectRoot, "ddd", options);
}

/**
 * Checks whether the configured license key grants the "sablier" resource
 * (on-demand start/stop for idle resources via a `sablier: {enable: true}`
 * manifest block - see sablier_container_cycle.star in
 * engine/topologies/platform/docker/networking/).
 */
export async function hasSablierLicense(
  projectRoot: string,
  options: OverlayLogOptions = {},
): Promise<boolean> {
  return hasLiveResourceLicense(projectRoot, "sablier", options);
}
