// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { execFileSync, execSync, } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, chmodSync, closeSync, constants, createWriteStream, existsSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, renameSync, rmSync, } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, win32 } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import chalk from "chalk";
import { Command } from "commander";
import { LEGACY_PACKAGE } from "../utils/cli-command.js";
import { addYesOption, handleDryRun } from "../utils/command-helpers.js";
import { PACKAGE_JSON } from "../utils/constants.js";
import { FliskError, getErrorMessage, logVerbose, showErrorAndExit } from "../utils/errors.js";
import { showCancelled } from "../utils/formatting.js";
import { fliskInstallCommand } from "../utils/install-commands.js";
import { fetchRegistryVersion, isOlderVersion } from "../utils/latest-version.js";
import { createMachineEnvelope, writeMachineError } from "../utils/machine-output.js";
import { getPackageVersion } from "../utils/paths.js";
import { binaryAssetName, executableName, isWindows } from "../utils/platform.js";
import { promptConfirm } from "../utils/prompt.js";
import { startSpinner } from "../utils/spinner.js";
import { extractTarballFile } from "../utils/tar.js";
import { cleanupStaleUpgradeArtifacts, isWindowsBusyError, staleBackupPathFor, } from "../utils/upgrade-cleanup.js";
import { findAllOnPath, findOnPath } from "../utils/which.js";
/** Homebrew and Scoop own the files they install, so only they may replace them. */
function managedMethodForPath(path) {
    if (path.includes("/Cellar/flisk/"))
        return "homebrew";
    // On PATH a Scoop install is a shim; the binary itself is under apps/flisk.
    if (/[\\/]scoop[\\/](apps[\\/]flisk|shims)[\\/]/i.test(path))
        return "scoop";
    return null;
}
/** @internal Exported for unit tests only; not part of the package API. */
export function managedUpgradeMessage(installInfo) {
    if (installInfo.method === "homebrew") {
        return "Flisk was installed with Homebrew. Upgrade it with: brew upgrade flisk";
    }
    if (installInfo.method === "scoop") {
        return "Flisk was installed with Scoop. Upgrade it with: scoop update flisk";
    }
    if (installInfo.method === "npx") {
        return "Flisk is running from an ephemeral npx cache, not a global installation. Run the latest version with: npx @flisk-sh/flisk@latest (or install globally with: npm install -g @flisk-sh/flisk@latest)";
    }
    return null;
}
/** @internal Exported for unit tests only; not part of the package API. */
export function isStandaloneBinary(fliskPath) {
    if (isWindows() && fliskPath.toLowerCase().endsWith(".exe"))
        return true;
    try {
        // Read the first eight bytes instead of spawning `file`, which is missing on Windows and
        // costs a process per PATH candidate.
        const header = Buffer.alloc(8);
        const fd = openSync(fliskPath, "r");
        let bytesRead;
        try {
            bytesRead = readSync(fd, header, 0, 8, 0);
        }
        finally {
            closeSync(fd);
        }
        if (bytesRead < 4)
            return false;
        const magic = header.subarray(0, 4).toString("hex");
        // ELF, and Mach-O thin in both endiannesses at 32 and 64 bits.
        if (["7f454c46", "feedface", "feedfacf", "cefaedfe", "cffaedfe"].includes(magic))
            return true;
        // PE (Windows executables) start with "MZ".
        if (header.subarray(0, 2).toString("latin1") === "MZ")
            return true;
        // 0xcafebabe is both the Mach-O fat/universal magic and the Java class magic. A fat header
        // stores a small architecture count in the next word; a class file stores its version there,
        // and the major version is at least 45.
        if (magic === "cafebabe")
            return bytesRead === 8 && header.readUInt32BE(4) < 45;
        return false;
    }
    catch (err) {
        logVerbose("Binary detection (magic number read) error", err);
        return false;
    }
}
/** @internal Exported for unit tests only; not part of the package API. */
export function classifyRunningInstall(execPath, scriptPath, platformName = process.platform) {
    const runningName = (platformName === "win32" ? win32.basename(execPath) : basename(execPath)).toLowerCase();
    if (runningName === "flisk" || runningName === "flisk.exe") {
        return { method: managedMethodForPath(execPath) ?? "binary", path: execPath };
    }
    // The process that runs flisk.js is the install to upgrade, not whichever flisk is first on PATH (#275).
    if (["node", "node.exe", "bun", "bun.exe"].includes(runningName)) {
        const checkoutRoot = gitCheckoutRootForPath(scriptPath);
        if (checkoutRoot)
            return { method: "git", path: checkoutRoot };
        const packageManager = packageManagerForPath(scriptPath.toLowerCase());
        if (packageManager)
            return { method: packageManager, path: scriptPath };
    }
    return null;
}
/** @internal Exported for unit tests only; not part of the package API. */
export function windowsNpmUpgradeMessage(platformName, installInfo) {
    if (platformName !== "win32" || installInfo.method !== "npm")
        return null;
    return `use ${formatNpmInstallCommand(npmPrefixForInstallPath(installInfo.path) ?? undefined, true)}`;
}
/**
 * The checkout root when a resolved path is the CLI entry of a source checkout
 * (`<root>/cli/bin/<file>` with `<root>/.git`), or null. The clone folder can have any name,
 * and this is checked before the package-manager paths, so a clone under `.bun` or `node_modules` is still git.
 */
function gitCheckoutRootForPath(realPath) {
    if (!/[\\/]cli[\\/]bin[\\/][^\\/]+$/.test(realPath))
        return null;
    const root = resolve(realPath, "..", "..", "..");
    return existsSync(join(root, ".git")) ? root : null;
}
/** The package manager whose global directory a path lives in, or null. Checks the npx cache and `.bun` before `node_modules`. */
function packageManagerForPath(path) {
    // An npx run lives under ~/.npm/_npx/.../node_modules, but it is ephemeral, not a global npm install (#1115).
    if (/(^|[\\/])_npx[\\/]/i.test(path))
        return "npx";
    if (path.includes(".bun"))
        return "bun";
    if (path.includes("node_modules") || path.includes(".npm"))
        return "npm";
    return null;
}
/**
 * isStandaloneBinary with an optional per-pass cache keyed by real path, so one detectAllInstallations
 * run reads each file's header once even when several lookups reach the same binary.
 */
function isStandaloneBinaryCached(fliskPath, cache) {
    if (!cache)
        return isStandaloneBinary(fliskPath);
    const cached = cache.get(fliskPath);
    if (cached !== undefined)
        return cached;
    const result = isStandaloneBinary(fliskPath);
    cache.set(fliskPath, result);
    return result;
}
/** @internal Exported for unit tests only; not part of the package API. */
export function detectInstallation(standaloneCache) {
    const runningPath = process.execPath;
    // Resolve links so a checkout linked into ~/.bun/bin is not mistaken for a Bun package install.
    let scriptPath = process.argv[1] ?? "";
    try {
        if (scriptPath)
            scriptPath = realpathSync(scriptPath);
    }
    catch (err) {
        logVerbose("Could not resolve the running script path", err);
    }
    const runningInstall = classifyRunningInstall(runningPath, scriptPath);
    if (runningInstall)
        return runningInstall;
    try {
        const fliskPath = findOnPath(executableName());
        if (!fliskPath)
            return { method: "unknown" };
        // `readlink -f` is not available on macOS. Use Node's cross-platform
        // realpath implementation so standalone binaries are detected there too.
        const realPath = realpathSync(fliskPath);
        // A bun-linked checkout is git whatever its folder is named (#1113), so check it before the package-manager paths.
        const checkoutRoot = gitCheckoutRootForPath(realPath);
        if (checkoutRoot)
            return { method: "git", path: checkoutRoot };
        const managedMethod = managedMethodForPath(realPath);
        if (managedMethod)
            return { method: managedMethod, path: realPath };
        // A global install puts a symlink on PATH (/usr/local/bin/flisk, /opt/homebrew/bin/flisk),
        // so the package manager's directory shows up only in the resolved path.
        const packageManager = packageManagerForPath(fliskPath) ?? packageManagerForPath(realPath);
        if (packageManager) {
            return { method: packageManager, path: fliskPath };
        }
        const cliRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
        if (existsSync(join(cliRoot, ".git"))) {
            return { method: "git", path: cliRoot };
        }
        // Standalone prebuilt binary from flisk-sh/releases (installed to e.g. /usr/local/bin),
        // not a node_modules/.bun link and not sitting inside a git checkout.
        if (isStandaloneBinaryCached(realPath, standaloneCache)) {
            return { method: "binary", path: realPath };
        }
        return { method: "unknown", path: fliskPath };
    }
    catch (err) {
        console.warn(chalk.yellow("⚠️ Could not detect installation method"));
        logVerbose("Installation detection error", err);
        return { method: "unknown" };
    }
}
/** @internal Exported for unit tests only; not part of the package API. */
export function detectInstallationForPath(fliskPath, standaloneCache) {
    try {
        const realPath = realpathSync(fliskPath);
        const checkoutRoot = gitCheckoutRootForPath(realPath);
        if (checkoutRoot)
            return { method: "git", path: checkoutRoot };
        const managedMethod = managedMethodForPath(realPath);
        if (managedMethod)
            return { method: managedMethod, path: realPath };
        const packageManager = packageManagerForPath(fliskPath) ?? packageManagerForPath(realPath);
        if (packageManager)
            return { method: packageManager, path: fliskPath };
        if (isStandaloneBinaryCached(realPath, standaloneCache)) {
            return { method: "binary", path: realPath };
        }
    }
    catch (err) {
        logVerbose(`Installation detection failed for ${fliskPath}`, err);
    }
    return { method: "unknown", path: fliskPath };
}
/** @internal Exported for unit tests only; not part of the package API. */
export function detectAllInstallations(sharedCache) {
    // Collapse PATH aliases that resolve to the same file before classifying, so each binary is read once.
    const seenRealPaths = new Set();
    const pathCandidates = findAllOnPath(executableName()).filter((candidate) => {
        let key = candidate;
        try {
            key = realpathSync(candidate);
        }
        catch { }
        if (seenRealPaths.has(key))
            return false;
        seenRealPaths.add(key);
        return true;
    });
    // Share one standalone-binary cache across both lookups so a binary reached by PATH and by the running install is read once.
    const standaloneCache = sharedCache ?? new Map();
    const candidates = pathCandidates.map((candidate) => detectInstallationForPath(candidate, standaloneCache));
    const current = detectInstallation(standaloneCache);
    if (current.method !== "unknown")
        candidates.unshift(current);
    const unique = new Map();
    for (const install of candidates) {
        if (install.method === "unknown" || !install.path)
            continue;
        let key = install.path;
        try {
            // A global npm/bun install is a PATH symlink to the real file, and the
            // running install reports that real file, so resolve links before
            // deduping or one install counts twice (#1107).
            if (install.method === "binary" || install.method === "npm" || install.method === "bun") {
                key = realpathSync(install.path);
            }
        }
        catch { }
        const mapKey = `${install.method}:${key}`;
        if (!unique.has(mapKey))
            unique.set(mapKey, install);
    }
    return [...unique.values()];
}
const BINARY_RELEASE_REPO = "flisk-sh/releases";
function upgradeChannelFor(installInfo) {
    if (installInfo.method === "binary" && installInfo.path)
        return "binary";
    if (installInfo.method === "git" && installInfo.path)
        return "git";
    return "npm";
}
function formatChannelLabel(channel) {
    switch (channel) {
        case "binary":
            return `binary (${BINARY_RELEASE_REPO})`;
        case "git":
            return "git (origin)";
        case "npm":
            return "npm (@flisk-sh/flisk)";
    }
}
function normalizeReleaseVersion(tag) {
    return tag.replace(/^v/, "").split("-")[0] ?? tag;
}
/** Best-effort lookup of the newest published npm version for comparing against the binary channel. */
async function getBestEffortNpmVersion() {
    try {
        const version = (await fetchRegistryVersion(AbortSignal.timeout(5_000))).trim();
        return /^\d+\.\d+\.\d+$/.test(version) ? version : null;
    }
    catch (err) {
        logVerbose("Best-effort npm version lookup failed", err);
        return null;
    }
}
function logBinaryChannelLag(latestBinaryVersion, latestNpmVersion) {
    console.log(chalk.yellow(`   Note: ${latestNpmVersion} is published on npm (@flisk-sh/flisk), but has no binary in ${BINARY_RELEASE_REPO} yet.`));
    console.log(chalk.gray(`   Latest binary (${BINARY_RELEASE_REPO}): ${latestBinaryVersion}; latest npm (@flisk-sh/flisk): ${latestNpmVersion}`));
}
const ENGINE_ASSET_NAME = "flisk-cli-engine.tar.gz";
const CHECKSUMS_ASSET_NAME = "checksums.txt";
const CHECKSUMS_BUNDLE_ASSET_NAME = `${CHECKSUMS_ASSET_NAME}.sigstore.json`;
/** Set to 1 to refuse a release that has no signature bundle for checksums.txt. */
const REQUIRE_SIGNATURE_ENV = "FLISK_UPGRADE_REQUIRE_SIGNATURE";
/**
 * First release whose checksums.txt is signed: every release from v1.3.130 on in
 * flisk-sh/releases carries checksums.txt.sigstore.json. For those, a missing
 * bundle means the asset was removed (a downgrade attack) or the release is
 * broken, so it is an error. Older releases predate signing and only warn.
 */
const FIRST_SIGNED_VERSION = [1, 3, 130];
/** Upper bound for the whole signature check, trust-root download included. */
const SIGNATURE_CHECK_TIMEOUT_MS = 60_000;
/** True when `tag` (e.g. "v1.4.2") is at or after FIRST_SIGNED_VERSION; unparseable tags count as signed. */
function isSignedRelease(tag) {
    const match = tag.match(/^v?(\d+)\.(\d+)\.(\d+)/);
    if (!match)
        return true;
    const parts = [Number(match[1]), Number(match[2]), Number(match[3])];
    for (let i = 0; i < 3; i++) {
        const have = parts[i] ?? 0;
        const want = FIRST_SIGNED_VERSION[i] ?? 0;
        if (have !== want)
            return have > want;
    }
    return true;
}
/** Workflows of this repository that sign checksums.txt (cosign, keyless). */
const SIGNER_IDENTITY = /^https:\/\/github\.com\/flisk-sh\/flisk-cli\/\.github\/workflows\/(release-binaries|sign-release)\.yml@.*$/;
const SIGNER_ISSUER = "https://token.actions.githubusercontent.com";
/** Parses `shasum -a 256` / `sha256sum` output ("<hash>  <name>" or "<hash> *<name>"). */
/** @internal Exported for unit tests only; not part of the package API. */
export function parseChecksums(text) {
    const sums = new Map();
    for (const line of text.split("\n")) {
        const match = line.trim().match(/^([0-9a-f]{64})\s+\*?(.+)$/i);
        if (match) {
            const [, hash, name] = match;
            if (hash && name)
                sums.set(name.trim(), hash.toLowerCase());
        }
    }
    return sums;
}
/**
 * Streams a download response body to `filePath` in one write pass, hashing
 * each chunk as it arrives, and returns the sha256 hex digest. Peak memory
 * is one chunk, not the whole asset, and the file is never read back to
 * hash it (#881).
 */
export async function streamDownloadToFile(response, filePath) {
    if (!response.body)
        throw new FliskError("Download failed (empty response body)", [
            "Check your network connection and run flisk upgrade again",
            "Or install with: npm install -g @flisk-sh/flisk",
        ]);
    const hash = createHash("sha256");
    const hasher = new Transform({
        transform(chunk, _encoding, done) {
            hash.update(chunk);
            done(null, chunk);
        },
    });
    // pipeline carries an error of either end at any time, even while the response is slow, and settles only after the
    // file is closed, so the caller can rename or remove it (also on Windows).
    await pipeline(Readable.fromWeb(response.body), hasher, createWriteStream(filePath));
    return hash.digest("hex");
}
/**
 * Throws unless `actual` (the sha256 computed while the asset streamed to
 * disk, #881) matches the checksum listed for `assetName`.
 * A missing entry is an error when `required`; otherwise it is skipped, so
 * releases published before an asset was added to checksums.txt (older
 * releases list only the binaries, not the engine tarball) still install.
 */
function verifyChecksum(actual, assetName, sums, required) {
    const expected = sums.get(assetName);
    if (!expected) {
        if (required)
            throw new FliskError(`${CHECKSUMS_ASSET_NAME} has no entry for ${assetName}`, [
                "Run flisk upgrade again once the release has finished publishing",
                "Or install with: npm install -g @flisk-sh/flisk",
            ]);
        logVerbose(`${CHECKSUMS_ASSET_NAME} has no entry for ${assetName}; skipping verification`);
        return;
    }
    if (actual !== expected) {
        throw new FliskError(`${isWindows() ? "checksum mismatch" : "Checksum mismatch"} for ${assetName} (expected ${expected}, got ${actual})`, [
            "Run flisk upgrade again; an interrupted download fails this check",
            "Or install with: npm install -g @flisk-sh/flisk",
        ]);
    }
}
/**
 * Verifies checksums.txt against the release's keyless Sigstore bundle, so a
 * release whose assets and checksums were replaced together is still caught:
 * the signing certificate must name one of this repository's release
 * workflows. A bundle that fails verification is an error. A release without a
 * bundle (published before signing) only warns, unless
 * FLISK_UPGRADE_REQUIRE_SIGNATURE=1.
 *
 * @internal Exported for unit tests only; not part of the package API.
 */
export async function verifyChecksumsSignature(checksums, bundleUrl, tag) {
    const mustBeSigned = isSignedRelease(tag);
    const required = mustBeSigned || process.env[REQUIRE_SIGNATURE_ENV] === "1";
    const response = await fetch(bundleUrl, { signal: AbortSignal.timeout(30_000) });
    if (response.status === 404) {
        if (required)
            throw new FliskError(mustBeSigned
                ? `Release ${tag} has no signature (${CHECKSUMS_BUNDLE_ASSET_NAME}), but every release since v1.3.130 is signed`
                : `Release ${tag} has no signature (${CHECKSUMS_BUNDLE_ASSET_NAME}) and ${REQUIRE_SIGNATURE_ENV}=1 is set`, [
                mustBeSigned
                    ? "Do not install this release; report it at https://github.com/flisk-sh/flisk-cli/security"
                    : "Upgrade to a signed release, or unset FLISK_UPGRADE_REQUIRE_SIGNATURE",
                "Or install with: npm install -g @flisk-sh/flisk",
            ]);
        console.warn(chalk.yellow(`Warning: this release has no signature for ${CHECKSUMS_ASSET_NAME}; verifying checksums only. Set ${REQUIRE_SIGNATURE_ENV}=1 to refuse unsigned releases.`));
        return false;
    }
    if (!response.ok)
        throw new FliskError(`Signature download failed (${response.status})`, [
            "Check your network connection and run flisk upgrade again",
            "Or install with: npm install -g @flisk-sh/flisk",
        ]);
    const fail = (reason) => new FliskError(`Signature verification failed for ${CHECKSUMS_ASSET_NAME}: ${reason}`, [
        "Nothing was installed. Do not use this release; report it at https://github.com/flisk-sh/flisk-cli/security",
        "Or install with: npm install -g @flisk-sh/flisk",
    ]);
    let signer;
    let timer;
    try {
        const bundle = JSON.parse(await response.text());
        const { verify } = await import("sigstore");
        const timeout = new Promise((_, reject) => {
            timer = setTimeout(() => reject(Object.assign(new Error("timed out"), { code: "TUF_TIMEOUT" })), SIGNATURE_CHECK_TIMEOUT_MS);
        });
        signer = await Promise.race([
            verify(bundle, checksums, { certificateIssuer: SIGNER_ISSUER, timeout: 30_000 }),
            timeout,
        ]);
    }
    catch (err) {
        // The Sigstore trust root (TUF) comes from the network; if it cannot be
        // fetched we cannot verify, and must not install unverified.
        const code = err?.code;
        if (typeof code === "string" && code.startsWith("TUF_"))
            throw new FliskError(`Could not fetch the Sigstore trust root needed to verify ${CHECKSUMS_ASSET_NAME}: ${getErrorMessage(err)}`, [
                "Nothing was installed. Check your network connection (tuf-repo-cdn.sigstore.dev) and run flisk upgrade again",
                `The signature check is never skipped, and ${REQUIRE_SIGNATURE_ENV} does not bypass it`,
                "Or install with: npm install -g @flisk-sh/flisk",
            ]);
        throw fail(getErrorMessage(err));
    }
    finally {
        clearTimeout(timer);
    }
    const identity = signer.identity?.subjectAlternativeName ?? "";
    if (!SIGNER_IDENTITY.test(identity))
        throw fail(`unexpected signer identity "${identity}"`);
    return true;
}
/** @internal Exported for unit tests only; not part of the package API. */
export async function getLatestBinaryRelease() {
    const assetName = binaryAssetName();
    if (!assetName)
        return null;
    try {
        const response = await fetch(`https://api.github.com/repos/${BINARY_RELEASE_REPO}/releases/latest`, {
            signal: AbortSignal.timeout(10_000),
        });
        if (!response.ok)
            return null;
        const data = (await response.json());
        if (!data.tag_name)
            return null;
        return {
            tag: data.tag_name,
            assetName,
            downloadUrl: `https://github.com/${BINARY_RELEASE_REPO}/releases/download/${data.tag_name}/${assetName}`,
            engineDownloadUrl: `https://github.com/${BINARY_RELEASE_REPO}/releases/download/${data.tag_name}/${ENGINE_ASSET_NAME}`,
            checksumsUrl: `https://github.com/${BINARY_RELEASE_REPO}/releases/download/${data.tag_name}/${CHECKSUMS_ASSET_NAME}`,
            checksumsBundleUrl: `https://github.com/${BINARY_RELEASE_REPO}/releases/download/${data.tag_name}/${CHECKSUMS_BUNDLE_ASSET_NAME}`,
        };
    }
    catch (err) {
        logVerbose("Binary release lookup error", err);
        return null;
    }
}
/** @internal Exported for unit tests only; not part of the package API. */
export function isPermissionError(err) {
    const code = err?.code;
    return code === "EACCES" || code === "EPERM";
}
/** @internal Exported for unit tests only; not part of the package API. */
export function isWritable(path) {
    try {
        accessSync(path, constants.W_OK);
        return true;
    }
    catch {
        return false;
    }
}
/** @internal Exported for unit tests only; not part of the package API. */
export async function upgradeViaBinary(fliskPath, release, deps = {}) {
    const windowsMode = (deps.isWindows ?? isWindows)();
    const remove = deps.rmSync ?? rmSync;
    const rename = deps.renameSync ?? renameSync;
    // Never shells out to sudo - if the install dir isn't user-writable, fail
    // fast with the manual curl command instead of downloading first and
    // elevating automatically. The user runs that curl themselves.
    const installDir = dirname(fliskPath);
    if (!isWritable(installDir)) {
        console.log(chalk.yellow(`\n🔒 ${installDir} isn't writable by your user.`));
        console.log(chalk.yellow("💡 Upgrade manually instead:"));
        if (windowsMode) {
            console.log(chalk.cyan("   Install Flisk in a user-writable directory, then retry the upgrade."));
        }
        else {
            const quotedPath = formatShellArg(fliskPath, windowsMode);
            console.log(chalk.cyan(`   curl -fsSL -o ${quotedPath} ${release.downloadUrl}`));
            console.log(chalk.cyan(`   chmod +x ${quotedPath}`));
        }
        return false;
    }
    // Clean up any leftover .old binaries or stale .flisk-upgrade-* folders from prior runs.
    cleanupStaleUpgradeArtifacts(installDir, {
        binaryName: basename(fliskPath),
        rmSync: remove,
    });
    const spinner = startSpinner(`Downloading ${release.assetName} (${release.tag})...`);
    const tempDir = join(installDir, `.flisk-upgrade-${process.pid}-${Date.now()}`);
    const tmpPath = join(tempDir, release.assetName);
    const engineTmpPath = join(tempDir, "engine.tar.gz");
    const engineDir = join(installDir, "flisk-cli");
    const engineStageDir = join(tempDir, "flisk-cli");
    const preferredWindowsBackup = staleBackupPathFor(fliskPath);
    const binaryBackup = windowsMode && !existsSync(preferredWindowsBackup)
        ? preferredWindowsBackup
        : join(tempDir, `${basename(fliskPath)}.previous`);
    const engineBackup = join(tempDir, "flisk-cli.previous");
    try {
        mkdirSync(tempDir, { recursive: true });
        const binaryResponse = await fetch(release.downloadUrl, {
            signal: AbortSignal.timeout(120_000),
        });
        if (!binaryResponse.ok)
            throw new FliskError(`Download failed (${binaryResponse.status})`, [
                "Check your network connection and run flisk upgrade again",
                "Or install with: npm install -g @flisk-sh/flisk",
            ]);
        const binaryHash = await streamDownloadToFile(binaryResponse, tmpPath);
        // The compiled binary has no source checkout to find engine/ or
        // cli/templates/ in, so it looks for a flisk-cli/ folder next to itself
        // (see template-engine.ts loadTemplate() / vendorFliskExtension()).
        // `flisk upgrade` only used to swap the binary, leaving that folder
        // stale/missing after an upgrade - refresh it here too, every time,
        // the same way install.sh does on a fresh install.
        spinner.text = `Downloading bundled engine (${release.tag})...`;
        const engineResponse = await fetch(release.engineDownloadUrl, {
            signal: AbortSignal.timeout(120_000),
        });
        if (!engineResponse.ok)
            throw new FliskError(`Engine download failed (${engineResponse.status})`, [
                "Check your network connection and run flisk upgrade again",
                "Or install with: npm install -g @flisk-sh/flisk",
            ]);
        const engineHash = await streamDownloadToFile(engineResponse, engineTmpPath);
        // Verify both downloads against the release's checksums.txt before
        // touching the installed binary or engine.
        spinner.text = `Verifying checksums (${release.tag})...`;
        const checksumResponse = await fetch(release.checksumsUrl, {
            signal: AbortSignal.timeout(30_000),
        });
        if (!checksumResponse.ok)
            throw new FliskError(`Checksum download failed (${checksumResponse.status})`, [
                "Check your network connection and run flisk upgrade again",
                "Or install with: npm install -g @flisk-sh/flisk",
            ]);
        const checksumBytes = Buffer.from(await checksumResponse.arrayBuffer());
        // checksums.txt comes from the same release as the binaries, so check its
        // signature before trusting anything it says.
        spinner.text = `Verifying signature (${release.tag})...`;
        await verifyChecksumsSignature(checksumBytes, release.checksumsBundleUrl, release.tag);
        const sums = parseChecksums(checksumBytes.toString("utf8"));
        verifyChecksum(binaryHash, release.assetName, sums, true);
        verifyChecksum(engineHash, ENGINE_ASSET_NAME, sums, false);
        // createWriteStream creates the file 0644; without this the swapped-in binary
        // is not executable and the shell reports "Permission denied".
        if (!windowsMode)
            chmodSync(tmpPath, 0o755);
        mkdirSync(engineStageDir, { recursive: true });
        extractTarballFile(engineTmpPath, engineStageDir);
        if (existsSync(fliskPath))
            rename(fliskPath, binaryBackup);
        try {
            rename(tmpPath, fliskPath);
        }
        catch (err) {
            if (existsSync(binaryBackup))
                rename(binaryBackup, fliskPath);
            throw err;
        }
        try {
            if (existsSync(engineDir))
                rename(engineDir, engineBackup);
            rename(engineStageDir, engineDir);
        }
        catch (err) {
            if (existsSync(engineBackup))
                rename(engineBackup, engineDir);
            if (existsSync(binaryBackup)) {
                remove(fliskPath, { force: true });
                rename(binaryBackup, fliskPath);
            }
            throw err;
        }
        // Windows allows renaming a running executable but refuses to unlink it until the process
        // exits (EPERM/EBUSY). Treat locked backup removal as non-fatal on Windows; the next flisk
        // invocation, upgrade, or doctor run cleans it up.
        try {
            remove(binaryBackup, { force: true });
        }
        catch (err) {
            if (!windowsMode || !isWindowsBusyError(err))
                throw err;
            logVerbose(`Deferred removal of in-use binary backup ${binaryBackup}`, err);
        }
        try {
            remove(engineBackup, { recursive: true, force: true });
        }
        catch (err) {
            if (!windowsMode || !isWindowsBusyError(err))
                throw err;
            logVerbose(`Deferred removal of engine backup ${engineBackup}`, err);
        }
        spinner.succeed(`Upgraded to ${release.tag}`);
        return true;
    }
    catch (err) {
        spinner.fail(`Binary upgrade failed: ${getErrorMessage(err)}`);
        logVerbose("Binary upgrade error", err);
        console.log(chalk.yellow("\n💡 If this failed due to permissions, use the platform installer or install command."));
        return false;
    }
    finally {
        try {
            remove(tempDir, { recursive: true, force: true });
        }
        catch (err) {
            logVerbose(`Deferred removal of upgrade temp directory ${tempDir}`, err);
        }
    }
}
/** @internal Exported for unit tests only; not part of the package API. */
export function getCurrentVersion() {
    try {
        return getPackageVersion();
    }
    catch (err) {
        logVerbose("Version detection error", err);
        return "unknown";
    }
}
/** The settings of one .npmrc file. A later line wins, as in npm. Empty when the file cannot be read. */
function readNpmrc(file) {
    const settings = new Map();
    let text = "";
    try {
        text = readFileSync(file, "utf-8");
    }
    catch {
        return settings;
    }
    for (const rawLine of text.split("\n")) {
        const line = rawLine.trim();
        const equals = line.indexOf("=");
        if (equals <= 0 || line.startsWith("#") || line.startsWith(";"))
            continue;
        const value = line.slice(equals + 1).trim();
        settings.set(line.slice(0, equals).trim(), value.replace(/^(["'])(.*)\1$/, "$2"));
    }
    return settings;
}
/** The prefix the running node belongs to: <prefix>/bin/node on Unix, <prefix>/node.exe on Windows. */
const nodePrefix = () => isWindows() ? dirname(process.execPath) : dirname(dirname(process.execPath));
/** npm's user and global settings; the user's win. A project's .npmrc does not apply to a global install. */
function npmSettings() {
    const user = process.env.npm_config_userconfig?.trim() || join(homedir(), ".npmrc");
    const global = process.env.npm_config_globalconfig?.trim() || join(nodePrefix(), "etc", "npmrc");
    return new Map([...readNpmrc(global), ...readNpmrc(user)]);
}
/**
 * Whether npm would ask another registry than the public one for @flisk-sh/flisk. A private or mirrored registry can serve
 * another latest version, or be the only one in reach, so those users keep the `npm view` lookup that carries their npm
 * configuration. Everyone else asks the public registry directly and no npm process is started (#883). A registry for the
 * @flisk-sh scope wins over the general one, wherever each is written.
 */
function usesCustomNpmRegistry() {
    const settings = npmSettings();
    const registry = settings.get("@flisk-sh:registry") ||
        process.env.npm_config_registry?.trim() ||
        settings.get("registry");
    return Boolean(registry) && !/^https?:\/\/registry\.npmjs\.org\/?$/.test(registry ?? "");
}
function getNpmRegistryVersion() {
    try {
        // The user's own npm, found on PATH, is the point here: it carries their registry configuration.
        // Sonar typescript:S4036 (PATH lookup) is therefore suppressed on the call.
        const options = {
            encoding: "utf-8",
            stdio: ["ignore", "pipe", "pipe"],
            timeout: 10_000,
        };
        return execFileSync("npm", ["view", "@flisk-sh/flisk", "version"], options).trim(); // NOSONAR
    }
    catch (err) {
        if (err instanceof Error && "code" in err && err.code === "ENOENT")
            return null;
        // The subprocess error message can include npm's raw stderr.
        throw new FliskError("npm view failed", [
            "Check your network connection and npm registry access",
            "Run: npm view @flisk-sh/flisk version",
        ]);
    }
}
/** @internal Exported for unit tests only; not part of the package API. */
export async function getLatestVersion(options = {}) {
    const quiet = options.quiet === true;
    const spinner = quiet ? null : startSpinner("Checking for latest version...");
    try {
        const fetchPublic = async () => (await fetchRegistryVersion(AbortSignal.timeout(10_000))).trim();
        // Only a custom registry needs npm itself to answer, and only off Windows, where npm is a plain executable (#883). When
        // the public registry cannot be reached directly, npm may still know a way, for example a proxy in its own settings.
        let result;
        if (isWindows())
            result = await fetchPublic();
        else if (usesCustomNpmRegistry())
            result = getNpmRegistryVersion() ?? (await fetchPublic());
        else {
            result = await fetchPublic().catch((err) => {
                const version = getNpmRegistryVersion();
                if (version)
                    return version;
                throw err;
            });
        }
        spinner?.succeed(`Latest version: ${chalk.green(result)}`);
        return result;
    }
    catch (err) {
        logVerbose("npm registry check failed", err);
        if (!quiet) {
            spinner?.warn("Could not check the npm registry");
            console.log(chalk.yellow("\nInstall the latest published release manually:"));
            console.log(chalk.cyan("   npm install -g @flisk-sh/flisk@latest"));
            console.log(chalk.cyan("   bun install -g @flisk-sh/flisk@latest"));
        }
        return null;
    }
}
/**
 * Whether the legacy package is in a global folder this manager would remove it from, read from disk so that an absent package
 * costs no npm or bun process (#883). With a target that is the one folder the install writes to. Without one: the configured
 * prefix, the one the running node belongs to, and the usual per-user ones. A copy under some other prefix is not seen; the
 * install then fails with EEXIST and prints the command that removes it.
 */
function legacyPackageInstalled(manager, target) {
    let modules;
    if (manager === "bun") {
        const root = target?.bunInstallDir || process.env.BUN_INSTALL?.trim() || join(homedir(), ".bun");
        modules = [join(root, "install", "global", "node_modules")];
    }
    else {
        const configured = process.env.npm_config_prefix?.trim() || npmSettings().get("prefix");
        const prefixes = target?.npmPrefix
            ? [target.npmPrefix]
            : [
                ...(configured ? [configured.replace(/^~(?=$|[\\/])/, homedir())] : []),
                nodePrefix(),
                join(homedir(), ".npm-global"),
                ...(isWindows() && process.env.APPDATA ? [join(process.env.APPDATA, "npm")] : []),
            ];
        modules = prefixes.flatMap((prefix) => [
            join(prefix, "lib", "node_modules"),
            join(prefix, "node_modules"),
        ]);
    }
    return modules.some((dir) => existsSync(join(dir, ...LEGACY_PACKAGE.split("/"))));
}
/**
 * Removes the package the CLI shipped under before the rename. It owns the old `flisk` command,
 * so npm and bun refuse to install @flisk-sh/flisk next to it (EEXIST) and the upgrade dies
 * before it starts. The removal is best effort: the package is often not installed at all.
 */
function removeLegacyInstallation(manager, target) {
    if (!legacyPackageInstalled(manager, target))
        return;
    try {
        if (manager === "npm") {
            runNpmGlobal("uninstall", LEGACY_PACKAGE, target?.npmPrefix, {
                stdio: ["ignore", "ignore", "ignore"],
                timeout: 60000,
            });
            return;
        }
        if (target?.bunInstallDir) {
            execFileSync(findOnPath("bun") ?? "bun", ["remove", "-g", LEGACY_PACKAGE], {
                stdio: ["ignore", "ignore", "ignore"],
                timeout: 60000,
                env: { ...process.env, BUN_INSTALL: target.bunInstallDir },
            });
        }
        else {
            execSync(`bun remove -g ${LEGACY_PACKAGE}`, {
                stdio: ["ignore", "ignore", "ignore"],
                timeout: 60000,
            });
        }
    }
    catch {
        // Not installed under the old name, or the manager is missing. Nothing to remove.
    }
}
/**
 * Runs `npm <action> -g <pkg>`, in the given global prefix when there is one. Windows starts npm through a shell (it is a
 * .cmd file), so there the prefix goes in the environment and no part of the path is read by that shell.
 */
function runNpmGlobal(action, pkg, prefix, options) {
    if (prefix && !isWindows()) {
        execFileSync(findOnPath("npm") ?? "npm", [action, "-g", "--prefix", prefix, pkg], options);
        return;
    }
    execSync(`npm ${action} -g ${pkg}`, {
        ...options,
        ...(prefix ? { env: { ...process.env, npm_config_prefix: prefix } } : {}),
    });
}
/** Quotes a path for a command the user can paste, unless every character is safe as it is. */
function formatShellArg(value, windowsMode = isWindows()) {
    if (windowsMode) {
        // Preserve the native Windows quoting used for npm hints; backslashes are folder separators.
        return value && !/[^\w@%+=:,./\\-]/.test(value) ? value : `"${value}"`;
    }
    if (value && !/[^\w@%+=:,./-]/.test(value))
        return value;
    // A single-quoted POSIX argument prevents whitespace splitting and shell expansion, even for
    // a path containing a backslash, dollar sign, backtick or interactive history expansion (!).
    return `'${value.replaceAll("'", "'\\''")}'`;
}
function formatNpmInstallCommand(prefix, windowsMode = isWindows()) {
    if (!prefix)
        return "npm install -g @flisk-sh/flisk@latest";
    return `npm install -g --prefix ${formatShellArg(prefix, windowsMode)} @flisk-sh/flisk@latest`;
}
/** Resolve the npm prefix for a detected npm installation path, or null if unknown. A project's own node_modules/.bin has none. */
export function npmPrefixForInstallPath(installPath) {
    if (!installPath)
        return null;
    let resolved = installPath;
    try {
        resolved = realpathSync(installPath);
    }
    catch { }
    for (const marker of [
        "/lib/node_modules/",
        "\\lib\\node_modules\\",
        "/node_modules/",
        "\\node_modules\\",
    ]) {
        const idx = resolved.indexOf(marker);
        if (idx > 0 && !resolved.startsWith(".bin", idx + marker.length))
            return resolved.slice(0, idx);
    }
    const parent = dirname(installPath);
    if (parent.endsWith("/bin") || parent.endsWith("\\bin")) {
        return dirname(parent);
    }
    return null;
}
/** Resolve the BUN_INSTALL directory for a detected bun installation path, or null if unknown. */
export function bunInstallDirForPath(installPath) {
    let resolved = installPath;
    try {
        resolved = realpathSync(installPath);
    }
    catch { }
    for (const marker of ["/.bun/", "\\.bun\\"]) {
        const idx = resolved.indexOf(marker);
        if (idx > 0)
            return `${resolved.slice(0, idx)}${marker.slice(0, -1)}`;
    }
    const parent = dirname(installPath);
    if (parent.endsWith("/bin") || parent.endsWith("\\bin")) {
        return dirname(parent);
    }
    return null;
}
/** @internal Exported for unit tests only; not part of the package API. */
export async function upgradeViaNpm(prefix) {
    const spinner = startSpinner(prefix ? `Upgrading via npm (${prefix})...` : "Upgrading via npm...");
    const retryCmd = formatNpmInstallCommand(prefix);
    try {
        removeLegacyInstallation("npm", prefix ? { npmPrefix: prefix } : undefined);
        runNpmGlobal("install", "@flisk-sh/flisk@latest", prefix, {
            stdio: ["inherit", "inherit", "pipe"],
            timeout: 120000,
        });
        spinner.succeed(prefix ? `Upgraded successfully via npm (${prefix})` : "Upgraded successfully via npm");
        return true;
    }
    catch (err) {
        const errorStderr = err && typeof err === "object" && "stderr" in err
            ? String(err.stderr ?? "")
            : "";
        if (errorStderr)
            process.stderr.write(errorStderr);
        logVerbose("npm upgrade error", err);
        spinner.fail(`npm upgrade failed: ${getErrorMessage(err)}`);
        console.log(chalk.yellow("\nTo retry manually, install the latest published npm release:"));
        console.log(chalk.cyan(`   ${retryCmd}`));
        const errorCode = err && typeof err === "object" && "code" in err
            ? String(err.code ?? "")
            : "";
        if (/EACCES|EPERM|permission denied/i.test(`${errorCode} ${getErrorMessage(err)} ${errorStderr}`)) {
            console.log(chalk.gray("\nFor EACCES or EPERM, fix npm's global prefix or use the binary installer:"));
            console.log(chalk.cyan("   https://docs.npmjs.com/resolving-eacces-permissions-errors-when-installing-packages-globally/"));
            console.log(chalk.cyan(isWindows() ? "   irm https://flisk.sh/install.ps1 | iex" : `   ${fliskInstallCommand}`));
        }
        return false;
    }
}
/** @internal Exported for unit tests only; not part of the package API. */
export async function upgradeViaBun(bunInstallDir) {
    const spinner = startSpinner(bunInstallDir ? `Upgrading via bun (${bunInstallDir})...` : "Upgrading via bun...");
    try {
        removeLegacyInstallation("bun", bunInstallDir ? { bunInstallDir } : undefined);
        execFileSync(findOnPath("bun") ?? "bun", ["install", "-g", "@flisk-sh/flisk@latest"], {
            stdio: "inherit",
            timeout: 120000,
            ...(bunInstallDir ? { env: { ...process.env, BUN_INSTALL: bunInstallDir } } : {}),
        });
        spinner.succeed(bunInstallDir
            ? `Upgraded successfully via bun (${bunInstallDir})`
            : "Upgraded successfully via bun");
        return true;
    }
    catch (err) {
        logVerbose("bun upgrade error", err);
        spinner.fail(`Bun upgrade failed: ${getErrorMessage(err)}`);
        console.log(chalk.yellow("\nTo retry manually, install the latest published Bun release:"));
        console.log(chalk.cyan(bunInstallDir
            ? `   BUN_INSTALL=${formatShellArg(bunInstallDir)} bun install -g @flisk-sh/flisk@latest`
            : "   bun install -g @flisk-sh/flisk@latest"));
        return false;
    }
}
/** @internal Exported for unit tests only; not part of the package API. */
export async function upgradeAllInstallations(dryRun, force = false, installations = detectAllInstallations()) {
    if (!installations.length) {
        console.error(chalk.red("Could not find any Flisk installations on PATH."));
        return false;
    }
    console.log(chalk.blue(`Found ${installations.length} Flisk installation${installations.length === 1 ? "" : "s"}:`));
    for (const install of installations) {
        console.log(chalk.gray(`   ${install.method}: ${install.path}`));
    }
    if (dryRun) {
        console.log(chalk.yellow("\nDry run: no installations were changed."));
        return true;
    }
    const binaryInstallations = installations.filter((install) => install.method === "binary" && install.path);
    const release = binaryInstallations.length ? await getLatestBinaryRelease() : null;
    if (binaryInstallations.length && !release) {
        console.error(chalk.red("Could not find a compatible Flisk binary release for this platform."));
        return false;
    }
    let success = true;
    const completed = new Set();
    for (const install of installations) {
        const npmPrefix = install.method === "npm" && install.path ? npmPrefixForInstallPath(install.path) : null;
        const bunDir = install.method === "bun" && install.path ? bunInstallDirForPath(install.path) : null;
        const key = install.method === "npm"
            ? `npm:${npmPrefix ?? "default"}`
            : install.method === "bun"
                ? `bun:${bunDir ?? "default"}`
                : `${install.method}:${install.path}`;
        if (completed.has(key)) {
            if ((install.method === "npm" && !npmPrefix) || (install.method === "bun" && !bunDir)) {
                console.warn(chalk.yellow(`\nCould not determine ${install.method} target directory for ${install.path}; skipping automatic upgrade.`));
                success = false;
            }
            continue;
        }
        completed.add(key);
        if (install.method === "git" && install.path) {
            console.log(chalk.cyan(`\nUpdating git install at ${install.path}`));
            success = (await upgradeViaGit(install.path)) && success;
        }
        else if (install.method === "binary" && install.path && release) {
            const latest = release.tag.replace(/^v/, "").split("-")[0];
            let current = "";
            try {
                current = execFileSync(install.path, ["version"], {
                    encoding: "utf-8",
                    timeout: 10_000,
                }).trim();
            }
            catch { }
            if (current === latest) {
                console.log(chalk.green(`\n${install.path} is already current (${current}).`));
            }
            else if (!force && latest && isChannelBehind(current, latest)) {
                console.log(chalk.green(`\n${install.path} (${current}) is newer than the latest release (${latest}).`));
            }
            else {
                console.log(chalk.cyan(`\nUpdating ${install.path} (${current || "unknown"} → ${latest})`));
                success = (await upgradeViaBinary(install.path, release)) && success;
            }
        }
        else if (install.method === "npm") {
            console.log(chalk.cyan(npmPrefix
                ? `\nUpdating the npm installation at ${npmPrefix}...`
                : "\nUpdating the npm installation..."));
            success = (await upgradeViaNpm(npmPrefix ?? undefined)) && success;
        }
        else if (install.method === "bun") {
            console.log(chalk.cyan(bunDir
                ? `\nUpdating the Bun installation at ${bunDir}...`
                : "\nUpdating the Bun installation..."));
            success = (await upgradeViaBun(bunDir ?? undefined)) && success;
        }
        else if (install.method === "homebrew" ||
            install.method === "scoop" ||
            install.method === "npx") {
            console.log(chalk.yellow(`\n${install.path}: ${managedUpgradeMessage(install)}`));
        }
    }
    if (success)
        console.log(chalk.green.bold("\nAll Flisk installations on PATH are up to date."));
    else
        console.error(chalk.red("\nAt least one Flisk installation could not be updated."));
    return success;
}
/** Resolve origin's default branch ref (origin/HEAD, then origin/main, then origin/master). */
function resolveGitDefaultRef(path) {
    let defaultRef = "";
    try {
        defaultRef = execFileSync("git", ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"], {
            cwd: path,
            encoding: "utf-8",
            stdio: "pipe",
        }).trim();
    }
    catch {
        for (const candidate of ["origin/main", "origin/master"]) {
            try {
                execFileSync("git", ["rev-parse", "--verify", candidate], { cwd: path, stdio: "pipe" });
                defaultRef = candidate;
                break;
            }
            catch { }
        }
    }
    if (!defaultRef?.startsWith("origin/")) {
        throw new FliskError("Could not find the default branch for origin (expected origin/HEAD, origin/main, or origin/master).", ["git remote set-head origin --auto", "flisk upgrade"]);
    }
    return defaultRef;
}
/** @internal Exported for unit tests only; not part of the package API. */
export async function upgradeViaGit(path) {
    const spinner = startSpinner("Updating the git installation from the default branch...");
    let rebaseInProgress = false;
    try {
        execFileSync("git", ["rev-parse", "--git-dir"], {
            cwd: path,
            stdio: "pipe",
        });
        spinner.text = "Fetching from origin...";
        execFileSync("git", ["fetch", "origin"], {
            cwd: path,
            stdio: "pipe",
            timeout: 30000,
        });
        const dirty = execFileSync("git", ["status", "--porcelain"], {
            cwd: path,
            encoding: "utf-8",
        }).trim();
        if (dirty) {
            throw new FliskError("The Flisk source checkout has local changes. Commit or stash them, then run `flisk upgrade` again.", ["git stash", "flisk upgrade"]);
        }
        const branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
            cwd: path,
            encoding: "utf-8",
        }).trim();
        const defaultRef = resolveGitDefaultRef(path);
        const defaultBranch = defaultRef.slice("origin/".length);
        if (branch === defaultBranch) {
            spinner.text = `Fast-forwarding ${branch} from origin/${defaultBranch}...`;
            execFileSync("git", ["pull", "--ff-only", "origin", defaultBranch], {
                cwd: path,
                stdio: "pipe",
                timeout: 30000,
            });
        }
        else {
            spinner.text = `Rebasing ${branch} onto origin/${defaultBranch}...`;
            rebaseInProgress = true;
            execFileSync("git", ["rebase", defaultRef], {
                cwd: path,
                stdio: "pipe",
                timeout: 60000,
            });
            rebaseInProgress = false;
        }
        if (existsSync(join(path, "cli", PACKAGE_JSON))) {
            spinner.text = "Rebuilding CLI...";
            execFileSync(findOnPath("bun") ?? "bun", ["install"], {
                cwd: join(path, "cli"),
                stdio: "pipe",
                timeout: 60000,
            });
            execFileSync(findOnPath("bun") ?? "bun", ["run", "build"], {
                cwd: join(path, "cli"),
                stdio: "pipe",
                timeout: 60000,
            });
        }
        spinner.text = "Re-linking CLI...";
        execFileSync(findOnPath("bun") ?? "bun", ["link", "--force"], {
            cwd: join(path, "cli"),
            stdio: "pipe",
            timeout: 30000,
        });
        spinner.succeed(`Upgraded successfully from origin/${defaultBranch}`);
        return true;
    }
    catch (err) {
        if (rebaseInProgress) {
            try {
                execFileSync("git", ["rebase", "--abort"], { cwd: path, stdio: "pipe" });
            }
            catch { }
        }
        spinner.fail(`Git upgrade failed: ${getErrorMessage(err)}`);
        return false;
    }
}
/** True when `latest` is a plain x.y.z version strictly older than `current`, so applying it would downgrade (#275). */
function isChannelBehind(current, latest) {
    return isOlderVersion(latest, current);
}
function logAheadOfChannel(current, channel, latest) {
    console.log(chalk.green(`\n✅ You are on ${current}; the ${channel} channel's latest is ${latest} (older). Nothing to do.`));
    console.log(chalk.gray("   Tip: Use --force to install the channel's version anyway"));
}
/**
 * Prints the upgrade/no-op message for a channel and returns true when the
 * caller should stop because the running version is ahead of the channel (#275).
 */
function reportChannelVersionChoice(current, latest, channel, force) {
    if (isChannelBehind(current, latest) && !force) {
        logAheadOfChannel(current, channel, latest);
        return true;
    }
    if (latest !== current && !isChannelBehind(current, latest)) {
        console.log(chalk.yellow(`\n⬆️  Upgrade available: ${current} → ${latest}`));
    }
    else if (force) {
        console.log(chalk.yellow(`\n🔄 Force upgrade requested (currently ${current})`));
    }
    return false;
}
async function resolveUpgradeDryRunVersion(installInfo, currentVersion) {
    if (installInfo.method === "binary" && installInfo.path) {
        const hasBinaryAsset = Boolean(binaryAssetName());
        const [release, latestNpmVersion] = await Promise.all([
            getLatestBinaryRelease(),
            hasBinaryAsset ? getBestEffortNpmVersion() : Promise.resolve(null),
        ]);
        if (!release) {
            if (hasBinaryAsset) {
                throw new FliskError("Could not look up the latest Flisk binary release.", [
                    "Check your network connection and retry: flisk upgrade --dry-run --json",
                    "Or install manually: npm install -g @flisk-sh/flisk@latest",
                ]);
            }
            if (process.platform === "win32" && process.arch === "arm64") {
                throw new FliskError("Flisk Windows v1 supports AMD64 only. Use WSL2 Ubuntu or a 64-bit Intel/AMD PC.", ["Run flisk upgrade inside WSL2 Ubuntu or on a 64-bit Intel/AMD PC"]);
            }
            if (process.platform === "win32") {
                throw new FliskError("No Windows AMD64 binary in this Flisk release. Need asset flisk-windows-amd64.exe.", ["Run: irm https://flisk.sh/install.ps1 | iex"]);
            }
            throw new FliskError(`Unsupported OS: Flisk does not support this OS: ${process.platform}. Supported: linux, darwin, win32.`, ["Install via npm install -g @flisk-sh/flisk@latest"]);
        }
        const latestVersion = normalizeReleaseVersion(release.tag);
        return {
            latestVersion,
            upgradeAvailable: latestVersion !== currentVersion && !isChannelBehind(currentVersion, latestVersion),
            aheadOfChannel: isChannelBehind(currentVersion, latestVersion),
            channel: "binary",
            latestBinaryVersion: latestVersion,
            latestNpmVersion,
        };
    }
    if (installInfo.method === "git" && installInfo.path) {
        const gitPath = installInfo.path;
        try {
            execFileSync("git", ["fetch", "origin"], { cwd: gitPath, stdio: "pipe", timeout: 30000 });
            const defaultRef = resolveGitDefaultRef(gitPath);
            const localHash = execFileSync("git", ["rev-parse", "HEAD"], {
                cwd: gitPath,
                encoding: "utf-8",
            }).trim();
            const remoteHash = execFileSync("git", ["rev-parse", defaultRef], {
                cwd: gitPath,
                encoding: "utf-8",
            }).trim();
            const latestVersion = remoteHash.substring(0, 7);
            return { latestVersion, upgradeAvailable: localHash !== remoteHash, channel: "git" };
        }
        catch (err) {
            logVerbose("Git remote check failed", err);
            if (err instanceof FliskError)
                throw err;
            throw new FliskError(`Could not check the git installation for updates: ${getErrorMessage(err)}`, [
                "Check your network connection and retry: flisk upgrade --dry-run --json",
                "Or check the checkout manually: git fetch origin",
            ]);
        }
    }
    const latestVersion = await getLatestVersion({ quiet: true });
    if (!latestVersion) {
        throw new FliskError("Could not determine latest version", [
            "Check your network connection and npm registry access, then retry: flisk upgrade --dry-run --json",
            "Or install manually: npm install -g @flisk-sh/flisk@latest",
            "For Bun: bun install -g @flisk-sh/flisk@latest",
        ]);
    }
    return {
        latestVersion,
        upgradeAvailable: latestVersion !== currentVersion && !isChannelBehind(currentVersion, latestVersion),
        aheadOfChannel: isChannelBehind(currentVersion, latestVersion),
        channel: "npm",
    };
}
async function runUpgradeJson(options) {
    if (!options.dryRun) {
        writeMachineError(new FliskError("`flisk upgrade --json` requires `--dry-run` so an upgrade never runs silently", ["Run: flisk upgrade --dry-run --json", "Or run without --json: flisk upgrade"]));
    }
    const currentVersion = getCurrentVersion();
    let effective;
    let installations;
    if (options.all) {
        // One standalone-header cache for the whole --all run, so the primary lookup does not read the same file again.
        const standaloneCache = new Map();
        const allDetected = detectAllInstallations(standaloneCache);
        if (allDetected.length === 0) {
            writeMachineError(new FliskError("Could not find any Flisk installations on PATH.", [
                "Install with: npm install -g @flisk-sh/flisk@latest",
                "Or install with: bun install -g @flisk-sh/flisk@latest",
            ]));
        }
        installations = allDetected.map((item) => ({
            method: item.method,
            path: item.path ?? "",
        }));
        const primary = detectInstallation(standaloneCache);
        effective = primary.method !== "unknown" ? primary : allDetected[0];
    }
    else {
        const installInfo = detectInstallation();
        if (installInfo.method === "unknown") {
            writeMachineError(new FliskError("Could not detect installation method", [
                "npm install -g @flisk-sh/flisk@latest",
                "bun install -g @flisk-sh/flisk@latest",
            ]));
        }
        effective = installInfo;
        installations = installInfo.path
            ? [{ method: installInfo.method, path: installInfo.path }]
            : [];
    }
    const channel = upgradeChannelFor(effective);
    let latestVersion = null;
    let upgradeAvailable = false;
    let aheadOfChannel = false;
    let latestBinaryVersion = channel === "binary" ? null : undefined;
    let latestNpmVersion = channel === "binary" ? null : undefined;
    try {
        const resolved = await resolveUpgradeDryRunVersion(effective, currentVersion);
        latestVersion = resolved.latestVersion;
        upgradeAvailable = resolved.upgradeAvailable;
        aheadOfChannel = resolved.aheadOfChannel === true;
        latestBinaryVersion = resolved.latestBinaryVersion;
        latestNpmVersion = resolved.latestNpmVersion;
    }
    catch (err) {
        writeMachineError(err);
    }
    console.log(JSON.stringify(createMachineEnvelope({
        dryRun: true,
        currentVersion,
        latestVersion,
        upgradeAvailable,
        ...(aheadOfChannel ? { aheadOfChannel } : {}),
        channel,
        ...(channel === "binary"
            ? {
                latestBinaryVersion: latestBinaryVersion ?? null,
                latestNpmVersion: latestNpmVersion ?? null,
            }
            : {}),
        method: effective.method,
        path: effective.path ?? null,
        installations,
    })));
    process.exit(0);
}
/** @internal Exported for unit tests only; not part of the package API. */
export function createUpgradeCommand() {
    return addYesOption(new Command("upgrade"))
        .alias("update")
        .description("Upgrade Flisk CLI to the latest version")
        .option("-f, --force", "Upgrade even if already on the latest version", false)
        .option("--all", "Upgrade every Flisk installation found on PATH", false)
        .option("--dry-run", "Show what would be upgraded without actually doing it", false)
        .option("--json", "Print the dry-run result as a JSON envelope", false)
        .addHelpText("after", "\nExamples:\n  flisk upgrade\n  flisk upgrade --dry-run\n  flisk upgrade --dry-run --json\n  flisk upgrade --all")
        .action(async (options) => {
        if (options.json) {
            await runUpgradeJson(options);
            return;
        }
        console.log(chalk.cyan("🚀 Flisk CLI Upgrade\n"));
        const currentVersion = getCurrentVersion();
        console.log(chalk.gray(`Current version: ${currentVersion}`));
        // One standalone-header cache for the human path too, so the primary lookup and --all listing read each binary once.
        const standaloneCache = new Map();
        const installInfo = detectInstallation(standaloneCache);
        console.log(chalk.gray(`Installation method: ${installInfo.method}`));
        console.log();
        if (options.all) {
            const installations = detectAllInstallations(standaloneCache);
            if (!installations.length) {
                console.error(chalk.red("Could not find any Flisk installations on PATH."));
                process.exit(1);
            }
            if (!options.dryRun && !options.yes) {
                const confirm = await promptConfirm({
                    message: `Upgrade all ${installations.length} Flisk installations on PATH?`,
                    initial: true,
                });
                if (!confirm) {
                    showCancelled();
                    process.exit(0);
                }
            }
            const success = await upgradeAllInstallations(options.dryRun, options.force, installations);
            if (!success)
                process.exit(1);
            return;
        }
        const windowsNpmMessage = windowsNpmUpgradeMessage(process.platform, installInfo);
        if (windowsNpmMessage) {
            console.log(windowsNpmMessage);
            return;
        }
        const managedMessage = managedUpgradeMessage(installInfo);
        if (managedMessage) {
            console.log(managedMessage);
            return;
        }
        if (installInfo.method === "unknown") {
            console.error(chalk.red("Could not detect installation method"));
            console.log(chalk.yellow("\nManual upgrade using a published package:"));
            console.log(chalk.cyan("   npm install -g @flisk-sh/flisk@latest"));
            console.log(chalk.cyan("   bun install -g @flisk-sh/flisk@latest"));
            console.log(chalk.cyan("   git:  cd /path/to/flisk-cli && git pull && bun link --force"));
            console.log(chalk.yellow("\nTo remove Flisk (run the one you installed with, or both):"));
            console.log(chalk.cyan("   npm uninstall -g @flisk-sh/flisk"));
            console.log(chalk.cyan("   bun remove -g @flisk-sh/flisk"));
            process.exit(1);
        }
        let latestVersion = null;
        let binaryRelease = null;
        let gitDefaultRef = null;
        if (installInfo.method === "binary" && installInfo.path) {
            if (!options.dryRun) {
                cleanupStaleUpgradeArtifacts(dirname(installInfo.path), {
                    binaryName: basename(installInfo.path),
                });
            }
            console.log(chalk.blue("📦 Standalone binary installation detected"));
            console.log(chalk.gray(`Release channel: ${formatChannelLabel("binary")}`));
            const hasBinaryAsset = Boolean(binaryAssetName());
            const [fetchedRelease, latestNpmVersion] = await Promise.all([
                getLatestBinaryRelease(),
                hasBinaryAsset ? getBestEffortNpmVersion() : Promise.resolve(null),
            ]);
            binaryRelease = fetchedRelease;
            if (!binaryRelease) {
                if (process.platform === "win32" && process.arch === "arm64") {
                    showErrorAndExit("Flisk Windows v1 supports AMD64 only. Use WSL2 Ubuntu or a 64-bit Intel/AMD PC.");
                }
                if (process.platform === "win32") {
                    showErrorAndExit("No Windows AMD64 binary in this Flisk release. Need asset flisk-windows-amd64.exe.");
                }
                showErrorAndExit(`Unsupported OS: Flisk does not support this OS: ${process.platform}. Supported: linux, darwin, win32.`);
            }
            latestVersion = normalizeReleaseVersion(binaryRelease.tag);
            const npmAhead = latestNpmVersion !== null && isOlderVersion(latestVersion, latestNpmVersion);
            if (latestVersion === currentVersion && !options.force) {
                if (npmAhead && latestNpmVersion) {
                    console.log(chalk.yellow(`\n⚠️  You are on the latest binary release (${currentVersion}), but ${latestNpmVersion} has no binary yet.`));
                    logBinaryChannelLag(latestVersion, latestNpmVersion);
                    console.log(chalk.gray("   Wait for the binary release to publish, or install via npm: npm install -g @flisk-sh/flisk@latest"));
                }
                else {
                    console.log(chalk.green("\n✅ You are already on the latest version!"));
                    console.log(chalk.gray(`   ${currentVersion} (current) = ${latestVersion} (latest)`));
                }
                process.exit(0);
            }
            if (reportChannelVersionChoice(currentVersion, latestVersion, "binary", options.force)) {
                process.exit(0);
            }
            if (npmAhead && latestNpmVersion) {
                logBinaryChannelLag(latestVersion, latestNpmVersion);
            }
        }
        else if (installInfo.method === "git" && installInfo.path) {
            console.log(chalk.blue("📦 Git installation detected - will update from origin's default branch"));
            console.log(chalk.gray(`Release channel: ${formatChannelLabel("git")}`));
            try {
                execFileSync("git", ["fetch", "origin"], { cwd: installInfo.path, stdio: "pipe" });
                const defaultRef = resolveGitDefaultRef(installInfo.path);
                gitDefaultRef = defaultRef;
                const localHash = execFileSync("git", ["rev-parse", "HEAD"], {
                    cwd: installInfo.path,
                    encoding: "utf-8",
                }).trim();
                const remoteHash = execFileSync("git", ["rev-parse", defaultRef], {
                    cwd: installInfo.path,
                    encoding: "utf-8",
                }).trim();
                if (localHash === remoteHash && !options.force) {
                    console.log(chalk.green(`\n✅ Already up to date with ${defaultRef}!`));
                    console.log(chalk.gray(`   Current: ${localHash.substring(0, 7)}`));
                    console.log(chalk.gray("\n   Tip: Use --force to pull and rebuild anyway"));
                    process.exit(0);
                }
                if (localHash !== remoteHash) {
                    console.log(chalk.yellow(`\n⬆️  Updates available:`));
                    console.log(chalk.gray(`   Local:  ${localHash.substring(0, 7)}`));
                    console.log(chalk.gray(`   Remote: ${remoteHash.substring(0, 7)}`));
                }
                else {
                    console.log(chalk.yellow(`\n🔄 Force upgrade requested`));
                }
                latestVersion = remoteHash.substring(0, 7);
            }
            catch (err) {
                console.warn(chalk.yellow("⚠️  Could not check git remote, will attempt upgrade anyway"));
                logVerbose("Git remote check failed", err);
                latestVersion = "latest";
            }
        }
        else {
            console.log(chalk.gray(`Release channel: ${formatChannelLabel("npm")}`));
            latestVersion = await getLatestVersion();
            if (!latestVersion) {
                showErrorAndExit("Could not determine latest version");
            }
            if (currentVersion === latestVersion && !options.force) {
                console.log(chalk.green("\n✅ You are already on the latest version!"));
                console.log(chalk.gray(`   ${currentVersion} (current) = ${latestVersion} (latest)`));
                process.exit(0);
            }
            if (reportChannelVersionChoice(currentVersion, latestVersion, "npm", options.force)) {
                process.exit(0);
            }
        }
        // The plan is a method and action list, not the standard pair, so it supplies its own printer.
        if (handleDryRun(options, "", "", () => {
            console.log(chalk.blue("\n📋 Dry run mode - would perform:"));
            console.log(chalk.gray(`   Method: ${installInfo.method}`));
            console.log(chalk.gray(`   Channel: ${formatChannelLabel(upgradeChannelFor(installInfo))}`));
            if (installInfo.path) {
                console.log(chalk.gray(`   Path: ${installInfo.path}`));
            }
            const npmPrefix = installInfo.method === "npm" ? npmPrefixForInstallPath(installInfo.path) : null;
            if (npmPrefix)
                console.log(chalk.gray(`   Prefix: ${npmPrefix}`));
            if (installInfo.method === "git") {
                console.log(chalk.gray(`   Action: fetch origin, update from ${gitDefaultRef ?? "origin/HEAD"}, rebuild, and relink`));
            }
            else if (installInfo.method === "binary" && binaryRelease) {
                console.log(chalk.gray(`   Action: Download and replace with ${binaryRelease.downloadUrl}`));
                console.log(chalk.gray(`   Action: Refresh bundled engine from ${binaryRelease.engineDownloadUrl}`));
            }
            else {
                console.log(chalk.gray(`   Action: Upgrade to ${latestVersion}`));
            }
            console.log(chalk.yellow("\n   (Not actually upgrading due to --dry-run)"));
        })) {
            process.exit(0);
        }
        if (!options.yes) {
            console.log();
            const confirm = await promptConfirm({
                message: "Proceed with upgrade?",
                initial: true,
            });
            if (!confirm) {
                showCancelled();
                process.exit(0);
            }
        }
        else {
            console.log(chalk.gray("⚡ Auto-confirming (--yes flag)\n"));
        }
        console.log();
        let success = false;
        switch (installInfo.method) {
            case "npm":
                success = await upgradeViaNpm(npmPrefixForInstallPath(installInfo.path) ?? undefined);
                break;
            case "bun":
                success = await upgradeViaBun();
                break;
            case "git":
                if (installInfo.path) {
                    success = await upgradeViaGit(installInfo.path);
                }
                break;
            case "binary":
                if (installInfo.path && binaryRelease) {
                    success = await upgradeViaBinary(installInfo.path, binaryRelease);
                }
                break;
        }
        if (!success) {
            console.error(chalk.red("\nUpgrade failed"));
            if (installInfo.method === "git" && installInfo.path) {
                console.log(chalk.cyan(`   Check local changes with: git -C ${formatShellArg(installInfo.path)} status --short`));
                console.log(chalk.cyan("   Commit or stash them, then retry: flisk upgrade"));
            }
            else if (installInfo.method === "binary" && binaryRelease && installInfo.path) {
                const engineDir = join(dirname(installInfo.path), "flisk-cli");
                if (isWindows()) {
                    console.log(chalk.cyan("   irm https://flisk.sh/install.ps1 | iex"));
                }
                else {
                    const quotedPath = formatShellArg(installInfo.path);
                    const quotedEngineDir = formatShellArg(engineDir);
                    console.log(chalk.cyan(`   curl -fsSL -o ${quotedPath} ${binaryRelease.downloadUrl}`));
                    console.log(chalk.cyan(`   chmod +x ${quotedPath}`));
                    console.log(chalk.cyan(`   rm -rf ${quotedEngineDir} && mkdir -p ${quotedEngineDir}`));
                    console.log(chalk.cyan(`   curl -fsSL ${binaryRelease.engineDownloadUrl} | tar -xzf - -C ${quotedEngineDir} --strip-components=1`));
                }
            }
            process.exit(1);
        }
        console.log();
        const verifySpinner = startSpinner("Verifying upgrade...");
        try {
            const newVersion = execFileSync(findOnPath(executableName()) ?? executableName(), ["version"], {
                encoding: "utf-8",
                windowsHide: isWindows(),
            }).trim();
            // The upgrade was to another version, so the same one means that `flisk` still starts the old installation. A git
            // install moves by commit and often keeps its version.
            if (newVersion === currentVersion && !options.force && installInfo.method !== "git") {
                verifySpinner.warn(`Version is still ${chalk.yellow(newVersion)} (unchanged after upgrade)`);
                console.log();
                console.log(chalk.yellow.bold("⚠️  Upgrade did not change the active Flisk version."));
                console.log(chalk.gray(`   Version: ${currentVersion} → ${newVersion}`));
                console.log();
                console.log(chalk.yellow("💡 Tip: Version appears unchanged. You may need to restart your terminal, or another flisk installation earlier on PATH may be shadowing the upgraded one."));
                process.exit(1);
            }
            verifySpinner.succeed(`Verified: now running ${chalk.green(newVersion)}`);
            console.log();
            console.log(chalk.green.bold("✨ Upgrade complete!"));
            console.log(chalk.gray(`   Version: ${currentVersion} → ${newVersion}`));
            console.log();
            console.log(chalk.cyan.bold("📍 Installation Details:"));
            if (installInfo.method === "git" && installInfo.path) {
                console.log(chalk.gray(`   Location: ${installInfo.path}`));
                console.log(chalk.gray(`   Method:   git clone + bun link`));
            }
            else {
                console.log(chalk.gray(`   Method:   ${installInfo.method}`));
            }
            console.log(chalk.gray(`   Binary:   ${installInfo.path ?? findOnPath(executableName()) ?? "unknown"}`));
            console.log();
            console.log(chalk.cyan.bold("🚀 Quick Start:"));
            console.log(chalk.white(`   flisk --help         Show all commands`));
            console.log(chalk.white(`   flisk networks       View service URLs`));
            console.log(chalk.white(`   flisk doctor         Check environment`));
            if (newVersion === currentVersion && !options.force) {
                console.log();
                console.log(chalk.yellow("💡 Tip: Version appears unchanged. You may need to restart your terminal."));
            }
            console.log();
            console.log(chalk.green("Happy coding! 🎉"));
        }
        catch (err) {
            verifySpinner.warn("Could not verify new version");
            console.error(chalk.red(`Verification error: ${getErrorMessage(err)}`));
            console.log();
            console.log(chalk.yellow("⚠️  Upgrade status unknown - verification failed"));
            console.log();
            if (isPermissionError(err) && installInfo.method !== "git" && installInfo.path) {
                console.log(chalk.yellow("💡 The installed binary isn't executable. Fix it with:"));
                console.log(chalk.cyan(`   chmod +x ${formatShellArg(installInfo.path)}`));
                console.log(chalk.white("   then run: flisk version"));
            }
            else {
                console.log(chalk.yellow("💡 Verify manually:"));
                console.log(chalk.white("   1. Restart your terminal"));
                console.log(chalk.white("   2. Run: flisk version"));
                if (installInfo.method === "git" && installInfo.path) {
                    console.log(chalk.white(`   3. Compare with: git -C ${formatShellArg(installInfo.path)} rev-parse HEAD`));
                }
            }
        }
    });
}
export const upgradeCommand = createUpgradeCommand();
