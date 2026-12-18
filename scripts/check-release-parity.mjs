// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
// Verifies that release tags on flisk-sh/flisk-cli have matching published releases on flisk-sh/releases (#211).
// Usage:
//   node scripts/check-release-parity.mjs [--source-repo flisk-sh/flisk-cli] [--binary-repo flisk-sh/releases] [--limit 20]
//   node scripts/check-release-parity.mjs --tag v1.4.78
//   node scripts/check-release-parity.mjs --version 1.4.78
import path from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_SOURCE_REPO = "flisk-sh/flisk-cli";
export const DEFAULT_BINARY_REPO = "flisk-sh/releases";
export const DEFAULT_TAG_LIMIT = 20;

const SEMVER_TAG_RE = /^v(\d+)\.(\d+)\.(\d+)$/;

/** Parses a stable release tag ("v1.4.78") into numeric [major, minor, patch], or null. */
export function parseSemverTag(tag) {
  if (typeof tag !== "string") return null;
  const match = SEMVER_TAG_RE.exec(tag.trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** Sorts semver tags newest-first (negative when `a` is newer than `b`). */
export function compareSemverTagsDesc(a, b) {
  const left = parseSemverTag(a);
  const right = parseSemverTag(b);
  if (!left || !right) return String(a).localeCompare(String(b));
  for (let i = 0; i < 3; i++) {
    if (left[i] !== right[i]) return right[i] - left[i];
  }
  return 0;
}

/** Accepts "v1.4.78" or "1.4.78" and returns canonical "v1.4.78", or null if not a plain semver release. */
export function normalizeReleaseTag(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  const candidate = trimmed.startsWith("v") ? trimmed : `v${trimmed}`;
  return parseSemverTag(candidate) ? candidate : null;
}

/**
 * Checks whether release tags on `sourceTags` have matching tags in `binaryTags`.
 * Non-semver tags (such as rc-* or pre-releases) are ignored.
 */
export function checkReleaseParity({
  sourceTags,
  binaryTags,
  targetTag,
  limit = DEFAULT_TAG_LIMIT,
}) {
  const sortedSource = [...new Set(sourceTags.filter((tag) => parseSemverTag(tag) !== null))].sort(
    compareSemverTagsDesc,
  );
  const sortedBinary = [...new Set(binaryTags.filter((tag) => parseSemverTag(tag) !== null))].sort(
    compareSemverTagsDesc,
  );
  const binarySet = new Set(sortedBinary);
  const latestSourceTag = sortedSource[0] ?? null;
  const latestBinaryTag = sortedBinary[0] ?? null;

  if (targetTag !== undefined) {
    const normalized = normalizeReleaseTag(targetTag);
    if (!normalized) {
      throw new Error(`Invalid release tag/version: ${JSON.stringify(targetTag)}`);
    }
    const missing = binarySet.has(normalized) ? [] : [normalized];
    return {
      ok: missing.length === 0,
      mode: "tag",
      checkedTags: [normalized],
      missing,
      latestSourceTag,
      latestBinaryTag,
    };
  }

  const oldestBinary = sortedBinary.at(-1) ?? null;
  const recentSource = sortedSource.slice(0, limit);
  const checkedTags = oldestBinary
    ? recentSource.filter((tag) => compareSemverTagsDesc(tag, oldestBinary) <= 0)
    : recentSource;
  const missing = checkedTags.filter((tag) => !binarySet.has(tag));

  return {
    ok: missing.length === 0,
    mode: "recent",
    checkedTags,
    missing,
    latestSourceTag,
    latestBinaryTag,
  };
}

export function formatParityResult({ sourceRepo, binaryRepo, result }) {
  if (result.ok) {
    if (result.mode === "tag") {
      return `${result.checkedTags[0]} is published in ${binaryRepo}.`;
    }
    return `Release parity OK: ${result.checkedTags.length} tag(s) on ${sourceRepo} matched ${binaryRepo} (latest: ${result.latestSourceTag ?? "none"}).`;
  }
  const latestSummary =
    result.latestSourceTag || result.latestBinaryTag
      ? ` (latest ${sourceRepo}: ${result.latestSourceTag ?? "none"}; latest ${binaryRepo}: ${result.latestBinaryTag ?? "none"})`
      : "";
  return `Release parity failed: ${result.missing.length} tag(s) on ${sourceRepo} have no published release in ${binaryRepo}: ${result.missing.join(", ")}${latestSummary}`;
}

function githubHeaders(token) {
  const headers = {
    accept: "application/vnd.github+json",
    "user-agent": "flisk-cli-release-parity",
  };
  if (token) headers.authorization = `Bearer ${token}`;
  return headers;
}

async function fetchJson(url, { fetchImpl = fetch, token } = {}) {
  const response = await fetchImpl(url, {
    headers: githubHeaders(token),
    signal: AbortSignal.timeout(15_000),
  });
  return response;
}

export async function fetchSourceTags(sourceRepo, options = {}) {
  const response = await fetchJson(
    `https://api.github.com/repos/${sourceRepo}/tags?per_page=100`,
    options,
  );
  if (!response.ok) {
    throw new Error(`GitHub API returned ${response.status} listing tags for ${sourceRepo}`);
  }
  const tags = await response.json();
  return Array.isArray(tags) ? tags.map((entry) => entry?.name).filter(Boolean) : [];
}

export async function fetchPublishedBinaryTags(binaryRepo, options = {}) {
  const response = await fetchJson(
    `https://api.github.com/repos/${binaryRepo}/releases?per_page=100`,
    options,
  );
  if (!response.ok) {
    throw new Error(`GitHub API returned ${response.status} listing releases for ${binaryRepo}`);
  }
  const releases = await response.json();
  return Array.isArray(releases)
    ? releases
        .filter((release) => release && !release.draft && !release.prerelease)
        .map((release) => release.tag_name)
        .filter(Boolean)
    : [];
}

export async function checkSingleBinaryTag(binaryRepo, tag, options = {}) {
  const response = await fetchJson(
    `https://api.github.com/repos/${binaryRepo}/releases/tags/${encodeURIComponent(tag)}`,
    options,
  );
  if (response.status === 404) {
    return { present: false, reason: `release ${tag} not found in ${binaryRepo}` };
  }
  if (!response.ok) {
    throw new Error(`GitHub API returned ${response.status} checking ${binaryRepo} release ${tag}`);
  }
  const release = await response.json();
  if (release?.draft) {
    return { present: false, reason: `release ${tag} in ${binaryRepo} is still a draft` };
  }
  return { present: true };
}

export function parseArgs(argv) {
  const opts = {
    sourceRepo: DEFAULT_SOURCE_REPO,
    binaryRepo: DEFAULT_BINARY_REPO,
    limit: DEFAULT_TAG_LIMIT,
    targetTag: undefined,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--source-repo") opts.sourceRepo = argv[++i];
    else if (arg === "--binary-repo") opts.binaryRepo = argv[++i];
    else if (arg === "--tag" || arg === "--version") opts.targetTag = argv[++i];
    else if (arg === "--limit") opts.limit = Number(argv[++i]);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!opts.sourceRepo || !opts.binaryRepo) {
    throw new Error("--source-repo and --binary-repo require non-empty owner/repo values");
  }
  if (!Number.isInteger(opts.limit) || opts.limit <= 0) {
    throw new Error("--limit must be a positive integer");
  }
  return opts;
}

export async function runParityCheck(argv, deps = {}) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    return { exitCode: 2, message: `check-release-parity: ${err.message}` };
  }
  const token = deps.token ?? process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
  const fetchOpts = { fetchImpl: deps.fetchImpl ?? fetch, token };

  if (opts.targetTag !== undefined) {
    const normalized = normalizeReleaseTag(opts.targetTag);
    if (!normalized) {
      return {
        exitCode: 2,
        message: `check-release-parity: invalid tag/version "${opts.targetTag}" (expected vX.Y.Z or X.Y.Z)`,
      };
    }
    const single = await checkSingleBinaryTag(opts.binaryRepo, normalized, fetchOpts);
    const result = checkReleaseParity({
      sourceTags: [normalized],
      binaryTags: single.present ? [normalized] : [],
      targetTag: normalized,
    });
    const baseMessage = formatParityResult({
      sourceRepo: opts.sourceRepo,
      binaryRepo: opts.binaryRepo,
      result,
    });
    return {
      exitCode: result.ok ? 0 : 1,
      message: single.reason && !result.ok ? `${baseMessage} (${single.reason})` : baseMessage,
    };
  }

  const [sourceTags, binaryTags] = await Promise.all([
    fetchSourceTags(opts.sourceRepo, fetchOpts),
    fetchPublishedBinaryTags(opts.binaryRepo, fetchOpts),
  ]);
  const result = checkReleaseParity({
    sourceTags,
    binaryTags,
    limit: opts.limit,
  });
  return {
    exitCode: result.ok ? 0 : 1,
    message: formatParityResult({
      sourceRepo: opts.sourceRepo,
      binaryRepo: opts.binaryRepo,
      result,
    }),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runParityCheck(process.argv.slice(2))
    .then(({ exitCode, message }) => {
      if (exitCode === 0) {
        console.log(message);
      } else {
        const prefix = process.env.GITHUB_ACTIONS === "true" ? "::error::" : "";
        console.error(`${prefix}${message}`);
      }
      process.exitCode = exitCode;
    })
    .catch((err) => {
      const prefix = process.env.GITHUB_ACTIONS === "true" ? "::error::" : "";
      console.error(`${prefix}check-release-parity: ${String(err.message).replaceAll(/[\r\n]+/g, " ")}`);
      process.exitCode = 1;
    });
}
