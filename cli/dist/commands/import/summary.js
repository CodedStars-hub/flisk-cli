// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { missingBuildContextFindings } from "./build-contexts.js";
import { parseImportPlan } from "./plan.js";
import { parseComposePortRanges } from "./port-ranges.js";
const COVERAGE_DOC = "docs/project/ADOPTER-COVERAGE.md";
const COVERAGE_DOC_URL = `https://github.com/flisk-sh/flisk-cli/blob/main/${COVERAGE_DOC}`;
const TABLE_ANCHOR = "compose-features";
// The coverage rows a finding can link to by name; anything else links to the table itself.
const FEATURE_ANCHORS = [
    [/container_name/, "cov-container-name"],
    [/deploy\.resources\.reservations/, "cov-deploy-resources-reservations"],
    [/^restart not set for /, "cov-no-restart"],
    [/host port ranges are not supported/, "cov-port-ranges"],
    [/build context .* does not exist|Dockerfile .* not found in build context/, "cov-build-context"],
    [/depends_on condition /, "cov-depends-on-condition"],
    [/^top-level name /, "cov-top-level-name"],
    [/^profiles for /, "cov-profiles"],
    [/^include is not supported/, "cov-include"],
    [/^build\.target /, "cov-build-target"],
    [/^build\.args /, "cov-build-args"],
    [
        /env interpolation default for |reads bare \$.* from the project \.env|which flisk import does not resolve from \.env/,
        "cov-env-interpolation",
    ],
    [/build\.cache_from/, "cov-build-cache-from"],
    [/network_mode/, "cov-network-mode"],
    [/it is outside the project\b/, "cov-outside-project"],
];
/** The anchor for the coverage row a plan line belongs to. */
function anchorFor(text) {
    return FEATURE_ANCHORS.find(([pattern]) => pattern.test(text))?.[1] ?? TABLE_ANCHOR;
}
// A feature Flisk kept approximately: it renamed, assigned, assumed or substituted something.
const APPROXIMATED = [
    /^renamed from /,
    /^port \d+ assigned:/,
    / is assumed:/,
    / keeps the Compose name,/,
    / is kept as Compose wrote it;/,
    / reads its path from /,
];
// A feature that was not carried over at all.
const DROPPED = [
    / is dropped:/,
    / is not carried over/,
    / is not translated/,
    /keys not translated:/,
    / not written:/,
    / is not written:/,
    /; not used\b/,
    /; not mounted\b/,
    / is not kept as /,
    / is not imported\b/,
    / not understood and ignored/,
];
/**
 * Which bucket a plan line falls into, or null when it only informs. "By design" wins over
 * "dropped" for lines that describe a deliberate difference (an outside-the-project file is
 * skipped on purpose even though it is "not written"), matching the coverage table's status.
 */
function categoryOf(text) {
    if (/^restart not set for /.test(text))
        return "byDesign";
    if (/it is outside the project\b/.test(text))
        return "byDesign";
    if (APPROXIMATED.some((pattern) => pattern.test(text)))
        return "approximated";
    if (DROPPED.some((pattern) => pattern.test(text)))
        return "dropped";
    return null;
}
const SERVICE_HEADER = /^ {2}(\S+)\s+\((?:service|job)\b/;
const NOTE_LINE = /^\s+note:\s+(\S.*)$/;
const REJECTED_LINE = /^ {2}not written: (.*?): (.*)$/;
const SKIPPED_HEADER = "Skipped / not fully imported:";
const SCAN_NOTES_HEADER = "Scan notes:";
// A skip line is "<indent><name> [<tag>]: <text>". The indented head and the tag are matched
// separately and the tag from the right: a ".*" between overlapping sets is what made the old
// single expression super-linear (typescript:S8786).
const SKIP_HEAD = /^ {2}\S/;
const SKIP_TAG = /\[[^\][]+\]:/g;
const READ_ONLY_LINE = /^Read only: (.+?)\. Lines below/m;
/**
 * Reads the importer's printed plan into the summary: the per-service `note:` lines and the
 * "Skipped / not fully imported:" lines, bucketed as dropped, approximated or by design. Scan
 * notes and purely informational lines (port publication, env hints) are left out.
 */
export function importCoverage(importerStdout) {
    const coverage = { dropped: [], approximated: [], byDesign: [] };
    const seen = new Set();
    const add = (category, label, anchor) => {
        const key = `${category}|${label}`;
        if (seen.has(key))
            return;
        seen.add(key);
        coverage[category].push({ label, anchor });
    };
    let service = "";
    let inSkips = false;
    for (const rawLine of importerStdout.split("\n")) {
        const line = rawLine.trimEnd();
        if (!line.trim()) {
            inSkips = false;
            continue;
        }
        const header = SERVICE_HEADER.exec(line);
        if (header) {
            service = header[1];
            continue;
        }
        if (line === SKIPPED_HEADER) {
            inSkips = true;
            continue;
        }
        if (line === SCAN_NOTES_HEADER) {
            inSkips = false;
            continue;
        }
        const note = NOTE_LINE.exec(line);
        if (note) {
            const category = categoryOf(note[1]);
            if (category) {
                add(category, service ? `${service}: ${note[1]}` : note[1], anchorFor(note[1]));
            }
            continue;
        }
        const rejected = REJECTED_LINE.exec(line);
        if (rejected) {
            add("dropped", `service "${rejected[1]}" not written: ${rejected[2]}`, TABLE_ANCHOR);
            continue;
        }
        if (!inSkips || !SKIP_HEAD.test(line))
            continue;
        // The tag the text belongs to is the last "[tag]:" on the line, which is what the greedy
        // ".*\[" the old expression used picked out as well.
        let tag = null;
        for (const m of line.matchAll(SKIP_TAG)) {
            if (m.index > 2)
                tag = m;
        }
        if (!tag)
            continue;
        const text = line.slice(tag.index + tag[0].length).trimStart();
        const category = categoryOf(text);
        if (category)
            add(category, text, anchorFor(text));
    }
    return coverage;
}
/** The files the importer says it read, from the plan's "Read only: a, b." line. */
export function importedFiles(importerStdout) {
    const match = READ_ONLY_LINE.exec(importerStdout);
    return match ? match[1].split(/,\s*/).map((file) => file.trim()) : [];
}
// A `networks:` key and the entries directly under it; deeper keys (aliases, addresses)
// belong to the entry, not to the list, so only the first indent level below is read.
const NETWORKS_LINE = /^(\s*)networks\s*:(.*)$/;
const NETWORK_ENTRY = /^\s*-\s*([A-Za-z0-9_.-]+)\s*$|^\s*([A-Za-z0-9_.-]+)\s*:/;
function stripYamlComment(line) {
    if (/^\s*#/.test(line))
        return "";
    // The comment starts at the first '#' directly behind whitespace; trimEnd drops the run of
    // whitespace in front of it, matching what the old \s+#.*$ replace did (typescript:S8786).
    const comment = line.search(/\s#/);
    return comment < 0 ? line : line.slice(0, comment).trimEnd();
}
/**
 * The custom networks a Compose file declares: children of the top-level `networks:` map and
 * the names a service `networks:` entry gives. `default` is Compose's own, so it never counts.
 * The importer collapses these to the one Flisk network without a note, so the summary reads
 * the file itself (#3108).
 */
export function customNetworkNames(composeText) {
    const names = new Set();
    const lines = composeText.split("\n");
    for (let i = 0; i < lines.length; i++) {
        const line = stripYamlComment(lines[i]);
        const match = NETWORKS_LINE.exec(line);
        if (!match)
            continue;
        const inline = match[2].trim();
        if (inline.startsWith("[")) {
            for (const name of inline.replace(/[[\]]/g, "").split(",")) {
                if (name.trim())
                    names.add(name.trim());
            }
            continue;
        }
        if (inline && inline !== "{}")
            continue;
        const parentIndent = match[1].length;
        let entryIndent = -1;
        for (let j = i + 1; j < lines.length; j++) {
            const child = stripYamlComment(lines[j]);
            if (!child.trim())
                continue;
            const indent = child.length - child.trimStart().length;
            if (indent <= parentIndent)
                break;
            if (entryIndent === -1)
                entryIndent = indent;
            if (indent !== entryIndent)
                continue;
            const entry = NETWORK_ENTRY.exec(child);
            const name = entry?.[1] ?? entry?.[2];
            if (name)
                names.add(name);
        }
    }
    names.delete("default");
    return [...names].sort((a, b) => a.localeCompare(b));
}
/** The `networks` approximation the importer leaves unreported, read from the Compose file. */
export function networksFinding(dir, files, readFile = (path) => existsSync(path) ? readFileSync(path, "utf-8") : null) {
    for (const file of files) {
        const names = customNetworkNames(readFile(join(dir, file)) ?? "");
        if (names.length > 0) {
            return {
                label: `custom networks "${names.join('", "')}" run as the default Flisk network`,
                anchor: "cov-networks",
            };
        }
    }
    return null;
}
/**
 * The full summary: the plan's findings plus the `networks` approximation the importer does
 * not name. `dir` is the directory argument given to `flisk import`; without it (or when the
 * Compose files cannot be read) the summary reports the plan alone.
 */
export function importCoverageSummary(importerStdout, options = {}) {
    const coverage = importCoverage(importerStdout);
    if (!options.dir)
        return coverage;
    const files = importedFiles(importerStdout);
    const finding = networksFinding(options.dir, files, options.readFile);
    if (finding)
        coverage.approximated.unshift(finding);
    coverage.dropped.push(...portRangeFindings(options.dir, files, options.readFile));
    coverage.dropped.push(...envFileFindings(options.dir, files, options.readFile));
    coverage.approximated.push(...dependsOnConditionFindings(options.dir, files, options.readFile));
    const buildTargetAndArgs = buildTargetAndArgsFindings(options.dir, files, options.readFile);
    const envFindings = envInterpolationFindings(options.dir, files, options.readFile);
    coverage.dropped.push(...missingBuildContextFindings(parseImportPlan(importerStdout).services, options.dir), ...untranslatedContainerKeyFindings(options.dir, files, importerStdout, options.readFile), ...composeStructureFindings(options.dir, files, importerStdout, options.readFile), ...buildTargetAndArgs.dropped, ...envFindings.dropped, ...buildCacheFromFindings(options.dir, files, options.readFile), ...serviceSecretsConfigsFindings(options.dir, files, options.readFile), ...networkModeFindings(options.dir, files, importerStdout, options.readFile));
    coverage.byDesign.push(...buildTargetAndArgs.byDesign);
    coverage.approximated.push(...envFindings.approximated);
    return coverage;
}
/**
 * The Compose port ranges (#156) a file declares, each as a dropped finding: the importer
 * rewrites the range to a single 127.0.0.1 port with no skip line, so the summary names it with
 * the skip text the importer would have printed. Read from the Compose file like the networks
 * finding, because the plan never mentions the range.
 */
export function portRangeFindings(dir, files, readFile = (path) => existsSync(path) ? readFileSync(path, "utf-8") : null) {
    const findings = [];
    const seen = new Set();
    for (const file of files) {
        const text = readFile(join(dir, file));
        if (!text)
            continue;
        for (const range of parseComposePortRanges(text)) {
            const label = `${range.service}: ports "${range.raw}": host port ranges are not supported; ` +
                "publish one port or edit service.json";
            if (seen.has(label))
                continue;
            seen.add(label);
            findings.push({ label, anchor: "cov-port-ranges" });
        }
    }
    return findings;
}
const SERVICES_KEY = /^services\s*:/;
const SERVICE_KEY = /^\s*(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_.-]+))\s*:/;
const UNTRANSLATED_CONTAINER_KEYS = [
    "extra_hosts",
    "init",
    "read_only",
    "security_opt",
    "shm_size",
    "stop_grace_period",
    "tmpfs",
];
/**
 * Reports Compose container/runtime keys (`extra_hosts`, `init`, `shm_size`, `stop_grace_period`, `read_only`, `tmpfs`, `security_opt`)
 * when `flisk-import` neither translated nor listed them in `keys not translated:` (#629, #637).
 */
export function untranslatedContainerKeyFindings(dir, files, importerStdout, readFile = (path) => existsSync(path) ? readFileSync(path, "utf-8") : null) {
    const findings = [];
    const seen = new Set();
    for (const file of files) {
        const text = readFile(join(dir, file));
        if (!text)
            continue;
        const keysByService = new Map();
        let inServices = false;
        let serviceIndent = -1;
        let fieldIndent = -1;
        let service = "";
        for (const rawLine of text.split("\n")) {
            const line = stripYamlComment(rawLine).trimEnd();
            if (!line.trim())
                continue;
            const indent = line.length - line.trimStart().length;
            if (indent === 0) {
                inServices = SERVICES_KEY.test(line);
                serviceIndent = -1;
                fieldIndent = -1;
                service = "";
                continue;
            }
            if (!inServices)
                continue;
            if (serviceIndent === -1)
                serviceIndent = indent;
            if (indent === serviceIndent) {
                const key = SERVICE_KEY.exec(line);
                service = key ? (key[1] ?? key[2] ?? key[3] ?? "") : "";
                fieldIndent = -1;
                continue;
            }
            if (!service)
                continue;
            if (fieldIndent === -1)
                fieldIndent = indent;
            if (indent !== fieldIndent)
                continue;
            const keyMatch = SERVICE_KEY.exec(line);
            const keyName = keyMatch ? (keyMatch[1] ?? keyMatch[2] ?? keyMatch[3] ?? "") : "";
            if (UNTRANSLATED_CONTAINER_KEYS.includes(keyName) &&
                !new RegExp(`service "${service.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}" keys not translated:[^\\n]*\\b${keyName}\\b`).test(importerStdout)) {
                const set = keysByService.get(service) ?? new Set();
                set.add(keyName);
                keysByService.set(service, set);
            }
        }
        for (const [svc, keys] of keysByService) {
            const sorted = [...keys].sort((a, b) => a.localeCompare(b));
            const label = `service "${svc}" keys not translated: ${sorted.join(", ")}`;
            if (!seen.has(label)) {
                seen.add(label);
                findings.push({ label, anchor: TABLE_ANCHOR });
            }
        }
    }
    return findings;
}
/** The services whose `network_mode` or `sidecarOf` the printed plan already names: in their block, or at the start of the line. */
function servicesWithNetworkNote(importerStdout) {
    const named = new Set();
    let service = "";
    for (const line of importerStdout.split("\n")) {
        const header = SERVICE_HEADER.exec(line);
        if (header)
            service = header[1];
        else if (!line.trim())
            service = "";
        if (!/network_mode|sidecarOf/.test(line))
            continue;
        const lead = /^\s*(?:service\s+)?"?([\w.-]+)"?\s*[:(]/.exec(line)?.[1];
        if (lead && lead !== "note" && lead !== "network_mode" && lead !== "sidecarOf")
            named.add(lead);
        else if (service)
            named.add(service);
    }
    return named;
}
const NETWORK_MODE_FIELD = /^\s*network_mode\s*:\s*(.*)$/;
/** What the user must change for one untranslated `network_mode` value. */
function networkModeGuidance(service, value) {
    if (value.startsWith("service:")) {
        const target = value.slice("service:".length);
        return (`${service} gets its own network namespace, so call ${target} by its service name ` +
            "instead of localhost");
    }
    if (value.startsWith("container:")) {
        const target = value.slice("container:".length);
        return (`${service} gets its own network namespace, so call ${target} by its service name ` +
            "instead of localhost");
    }
    if (value === "host") {
        return (`${service} runs on the default Flisk network instead of the host network, so publish ` +
            "the ports it needs and call other services by name");
    }
    if (value === "none") {
        return (`${service} runs on the default Flisk network instead of having no network, so remove ` +
            "network_mode or keep it out of the imported stack if it must stay isolated");
    }
    return `${service} runs on the default Flisk network; check service.json and adjust its networking`;
}
/**
 * Reports a Compose `network_mode` the importer neither translated nor named (#595). The
 * imported service runs on the default Flisk network, so `service:<name>` no longer shares
 * that service's network namespace (localhost stops reaching it) and `host`/`none` lose
 * their meaning, all silently without this finding. Report only: translating
 * `service:<name>` to `sidecarOf` is left to the importer. A service whose `network_mode` or
 * `sidecarOf` the plan already names is left out; the others are still reported. The default
 * `bridge` mode matches the Flisk network closely enough to stay unreported.
 */
export function networkModeFindings(dir, files, importerStdout, readFile = (path) => existsSync(path) ? readFileSync(path, "utf-8") : null) {
    const handled = servicesWithNetworkNote(importerStdout);
    const findings = [];
    const seen = new Set();
    for (const file of files) {
        const text = readFile(join(dir, file));
        if (!text)
            continue;
        let inServices = false;
        let serviceIndent = -1;
        let fieldIndent = -1;
        let service = "";
        for (const rawLine of text.split("\n")) {
            const line = stripYamlComment(rawLine).trimEnd();
            if (!line.trim())
                continue;
            const indent = line.length - line.trimStart().length;
            if (indent === 0) {
                inServices = SERVICES_KEY.test(line);
                serviceIndent = -1;
                fieldIndent = -1;
                service = "";
                continue;
            }
            if (!inServices)
                continue;
            if (serviceIndent === -1)
                serviceIndent = indent;
            if (indent === serviceIndent) {
                const key = SERVICE_KEY.exec(line);
                service = key ? (key[1] ?? key[2] ?? key[3] ?? "") : "";
                fieldIndent = -1;
                continue;
            }
            if (!service)
                continue;
            if (fieldIndent === -1)
                fieldIndent = indent;
            if (indent !== fieldIndent)
                continue;
            const field = NETWORK_MODE_FIELD.exec(line);
            if (!field)
                continue;
            const value = field[1].trim().replace(/^["']|["']$/g, "");
            if (!value || value === "bridge" || value === "default" || handled.has(service))
                continue;
            const label = `${service}: network_mode "${value}" is not translated; ` +
                networkModeGuidance(service, value);
            if (!seen.has(label)) {
                seen.add(label);
                findings.push({ label, anchor: "cov-network-mode" });
            }
        }
    }
    return findings;
}
const DEPENDS_ON_FIELD = /^\s*depends_on\s*:\s*(.*)$/;
const CONDITION_FIELD = /^\s*condition\s*:\s*(.*)$/;
/** Reports `depends_on` conditions like `service_completed_successfully` that Flisk downgrades (#606). */
export function dependsOnConditionFindings(dir, files, readFile = (path) => existsSync(path) ? readFileSync(path, "utf-8") : null) {
    const findings = [];
    const seen = new Set();
    for (const file of files) {
        const text = readFile(join(dir, file));
        if (!text)
            continue;
        let inServices = false;
        let serviceIndent = -1;
        let fieldIndent = -1;
        let dependsIndent = -1;
        let depIndent = -1;
        let service = "";
        let dep = "";
        for (const rawLine of text.split("\n")) {
            const line = stripYamlComment(rawLine).trimEnd();
            if (!line.trim())
                continue;
            const indent = line.length - line.trimStart().length;
            if (indent === 0) {
                inServices = SERVICES_KEY.test(line);
                serviceIndent = -1;
                fieldIndent = -1;
                dependsIndent = -1;
                depIndent = -1;
                service = "";
                dep = "";
                continue;
            }
            if (!inServices)
                continue;
            if (serviceIndent === -1)
                serviceIndent = indent;
            if (indent === serviceIndent) {
                const key = SERVICE_KEY.exec(line);
                service = key ? (key[1] ?? key[2] ?? key[3] ?? "") : "";
                fieldIndent = -1;
                dependsIndent = -1;
                depIndent = -1;
                dep = "";
                continue;
            }
            if (!service)
                continue;
            if (fieldIndent === -1)
                fieldIndent = indent;
            if (indent === fieldIndent) {
                dependsIndent =
                    DEPENDS_ON_FIELD.test(line) && !DEPENDS_ON_FIELD.exec(line)?.[1]?.trim() ? indent : -1;
                depIndent = -1;
                dep = "";
                continue;
            }
            if (dependsIndent < 0 || indent <= dependsIndent)
                continue;
            if (depIndent === -1 || indent === depIndent) {
                depIndent = indent;
                const depKey = SERVICE_KEY.exec(line);
                dep = depKey ? (depKey[1] ?? depKey[2] ?? depKey[3] ?? "") : "";
                continue;
            }
            if (!dep)
                continue;
            const condMatch = CONDITION_FIELD.exec(line);
            if (!condMatch)
                continue;
            const condition = condMatch[1].trim().replace(/^["']|["']$/g, "");
            if (condition === "service_completed_successfully") {
                const label = `depends_on condition "${condition}" on ${dep} for ${service} is not carried over; ${service} waits only for ${dep} to start`;
                if (!seen.has(label)) {
                    seen.add(label);
                    findings.push({ label, anchor: "cov-depends-on-condition" });
                }
            }
        }
    }
    return findings;
}
const TOP_NAME_FIELD = /^name\s*:\s*(.+)$/;
const INCLUDE_KEY = /^include\s*:\s*(.*)$/;
const PROFILES_FIELD = /^\s*profiles\s*:\s*(.*)$/;
/** Extracts top-level `include:` file paths from a Compose file. */
export function composeIncludeTargets(composeText) {
    const targets = [];
    let inInclude = false;
    let itemIndent = -1;
    for (const rawLine of composeText.split("\n")) {
        const line = stripYamlComment(rawLine).trimEnd();
        if (!line.trim())
            continue;
        const indent = line.length - line.trimStart().length;
        if (indent === 0) {
            inInclude = INCLUDE_KEY.test(line);
            itemIndent = -1;
            const inline = INCLUDE_KEY.exec(line)?.[1]?.trim() ?? "";
            if (inline.startsWith("[")) {
                for (const item of inline.replace(/[[\]]/g, "").split(",")) {
                    const clean = item.trim().replace(/^["']|["']$/g, "");
                    if (clean)
                        targets.push(clean);
                }
            }
            continue;
        }
        if (!inInclude)
            continue;
        if (itemIndent === -1)
            itemIndent = indent;
        const itemMatch = /^\s*-\s*(.+)$/.exec(line);
        if (itemMatch) {
            const value = itemMatch[1].trim().replace(/^["']|["']$/g, "");
            if (value && !value.startsWith("path:"))
                targets.push(value);
            continue;
        }
        const pathMatch = /^\s*path\s*:\s*(.+)$/.exec(line);
        if (pathMatch) {
            const value = pathMatch[1].trim().replace(/^["']|["']$/g, "");
            if (value)
                targets.push(value);
        }
    }
    return targets;
}
/** Returns any `include:` targets in the root Compose file that do not exist on disk. */
export function missingComposeIncludeTargets(dir, exists = existsSync, readFile = (path) => existsSync(path) ? readFileSync(path, "utf-8") : null) {
    const candidates = ["compose.yaml", "compose.yml", "docker-compose.yaml", "docker-compose.yml"];
    const missing = [];
    for (const file of candidates) {
        const text = readFile(join(dir, file));
        if (!text)
            continue;
        for (const target of composeIncludeTargets(text)) {
            if (!exists(join(dir, target)) && !missing.includes(target))
                missing.push(target);
        }
        break;
    }
    return missing;
}
/** Reports dropped top-level `name`, `include`, and per-service `profiles` (#641). */
export function composeStructureFindings(dir, files, importerStdout, readFile = (path) => existsSync(path) ? readFileSync(path, "utf-8") : null) {
    const findings = [];
    const seen = new Set();
    const add = (label, anchor) => {
        if (seen.has(label))
            return;
        seen.add(label);
        findings.push({ label, anchor });
    };
    for (const file of files) {
        const text = readFile(join(dir, file));
        if (!text)
            continue;
        let inServices = false;
        let serviceIndent = -1;
        let fieldIndent = -1;
        let service = "";
        for (const rawLine of text.split("\n")) {
            const line = stripYamlComment(rawLine).trimEnd();
            if (!line.trim())
                continue;
            const indent = line.length - line.trimStart().length;
            if (indent === 0) {
                const nameMatch = TOP_NAME_FIELD.exec(line);
                if (nameMatch) {
                    const name = nameMatch[1].trim().replace(/^["']|["']$/g, "");
                    if (name) {
                        add(`top-level name "${name}" is not carried over; Flisk names the project from its directory`, "cov-top-level-name");
                    }
                }
                inServices = SERVICES_KEY.test(line);
                serviceIndent = -1;
                fieldIndent = -1;
                service = "";
                continue;
            }
            if (!inServices)
                continue;
            if (serviceIndent === -1)
                serviceIndent = indent;
            if (indent === serviceIndent) {
                const key = SERVICE_KEY.exec(line);
                service = key ? (key[1] ?? key[2] ?? key[3] ?? "") : "";
                fieldIndent = -1;
                continue;
            }
            if (!service)
                continue;
            if (fieldIndent === -1)
                fieldIndent = indent;
            if (indent === fieldIndent && PROFILES_FIELD.test(line) && !/profiles/.test(importerStdout)) {
                add(`profiles for ${service} is not carried over; every imported service starts on flisk up`, "cov-profiles");
            }
        }
        const includes = composeIncludeTargets(text);
        if (includes.length > 0) {
            add(`include is not supported by flisk import (${includes.join(", ")})`, "cov-include");
        }
    }
    return findings;
}
const BUILD_KEY = /^\s*build\s*:\s*(.*)$/;
const TARGET_KEY = /^\s*target\s*:\s*(.*)$/;
const CONTEXT_KEY = /^\s*context\s*:\s*(.*)$/;
const DOCKERFILE_KEY = /^\s*dockerfile\s*:\s*(.*)$/;
const ARGS_KEY = /^\s*args\s*:\s*(.*)$/;
/** Extracts per-service `build.target` and `build.args` from a Compose file (#612). */
export function parseComposeBuildSpecs(composeText) {
    const specs = new Map();
    let inServices = false;
    let serviceIndent = -1;
    let fieldIndent = -1;
    let buildIndent = -1;
    let argsIndent = -1;
    let service = "";
    const ensure = (svc) => {
        let entry = specs.get(svc);
        if (!entry) {
            entry = { service: svc, context: ".", dockerfile: "Dockerfile", args: [] };
            specs.set(svc, entry);
        }
        return entry;
    };
    for (const rawLine of composeText.split("\n")) {
        const line = stripYamlComment(rawLine).trimEnd();
        if (!line.trim())
            continue;
        const indent = line.length - line.trimStart().length;
        if (indent === 0) {
            inServices = SERVICES_KEY.test(line);
            serviceIndent = -1;
            fieldIndent = -1;
            buildIndent = -1;
            argsIndent = -1;
            service = "";
            continue;
        }
        if (!inServices)
            continue;
        if (serviceIndent === -1)
            serviceIndent = indent;
        if (indent === serviceIndent) {
            const key = SERVICE_KEY.exec(line);
            service = key ? (key[1] ?? key[2] ?? key[3] ?? "") : "";
            fieldIndent = -1;
            buildIndent = -1;
            argsIndent = -1;
            continue;
        }
        if (!service)
            continue;
        if (fieldIndent === -1)
            fieldIndent = indent;
        if (indent === fieldIndent) {
            buildIndent = BUILD_KEY.test(line) && !BUILD_KEY.exec(line)?.[1]?.trim() ? indent : -1;
            argsIndent = -1;
            continue;
        }
        if (buildIndent < 0 || indent <= buildIndent)
            continue;
        if (argsIndent >= 0 && indent > argsIndent) {
            const argKey = SERVICE_KEY.exec(line);
            const argName = argKey?.[1] ?? argKey?.[2] ?? argKey?.[3];
            if (argName)
                ensure(service).args.push(argName);
            continue;
        }
        argsIndent = -1;
        const ctxMatch = CONTEXT_KEY.exec(line);
        if (ctxMatch)
            ensure(service).context = ctxMatch[1].trim().replace(/^["']|["']$/g, "");
        const dfMatch = DOCKERFILE_KEY.exec(line);
        if (dfMatch)
            ensure(service).dockerfile = dfMatch[1].trim().replace(/^["']|["']$/g, "");
        const targetMatch = TARGET_KEY.exec(line);
        if (targetMatch) {
            const target = targetMatch[1].trim().replace(/^["']|["']$/g, "");
            if (target)
                ensure(service).target = target;
        }
        if (ARGS_KEY.test(line) && !ARGS_KEY.exec(line)?.[1]?.trim()) {
            argsIndent = indent;
        }
    }
    return [...specs.values()];
}
/** Returns error messages for any `build.target` stage that does not exist in its Dockerfile. */
export function missingBuildTargetErrors(dir, readFile = (path) => existsSync(path) ? readFileSync(path, "utf-8") : null) {
    const candidates = ["compose.yaml", "compose.yml", "docker-compose.yaml", "docker-compose.yml"];
    const errors = [];
    for (const file of candidates) {
        const compose = readFile(join(dir, file));
        if (!compose)
            continue;
        for (const spec of parseComposeBuildSpecs(compose)) {
            if (!spec.target)
                continue;
            const dfPath = join(dir, spec.context, spec.dockerfile);
            const dfText = readFile(dfPath);
            if (dfText === null)
                continue;
            const stagePattern = new RegExp(`^\\s*FROM\\s+[^\\n]+?\\s+AS\\s+${spec.target.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "im");
            if (!stagePattern.test(dfText)) {
                errors.push(`service "${spec.service}" build.target "${spec.target}" not found in ${spec.dockerfile}`);
            }
        }
        break;
    }
    return errors;
}
/** Coverage findings for `build.target` (dropped) and `build.args` (translated) (#612). */
export function buildTargetAndArgsFindings(dir, files, readFile = (path) => existsSync(path) ? readFileSync(path, "utf-8") : null) {
    const dropped = [];
    const byDesign = [];
    const seen = new Set();
    for (const file of files) {
        const text = readFile(join(dir, file));
        if (!text)
            continue;
        for (const spec of parseComposeBuildSpecs(text)) {
            if (spec.target) {
                const label = `build.target "${spec.target}" for ${spec.service} is not carried over; Flisk builds the default Dockerfile stage`;
                if (!seen.has(label)) {
                    seen.add(label);
                    dropped.push({ label, anchor: "cov-build-target" });
                }
            }
            if (spec.args.length > 0) {
                const label = `build.args for ${spec.service} (${spec.args.join(", ")}) are written to service.json buildArgs`;
                if (!seen.has(label)) {
                    seen.add(label);
                    byDesign.push({ label, anchor: "cov-build-args" });
                }
            }
        }
    }
    return { dropped, byDesign };
}
const ENVIRONMENT_FIELD = /^\s*environment\s*:\s*(.*)$/;
const ENV_DEFAULT_VAR = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-|-|:\?|\?)[^}]*\}/g;
const BRACED_VAR = /\$\{[A-Za-z_][A-Za-z0-9_]*[^}]*\}/g;
const BARE_ENV_VAR = /(^|[^$])\$([A-Za-z_][A-Za-z0-9_]*)/g;
// Fields whose placeholders Flisk keeps on purpose and resolves when the project runs:
// `ports` publish strings, volume sources and `extra_hosts` addresses read the project
// `.env` at runtime, and `build.args` values are interpolated by the build engine. Every
// other service field keeps the placeholder as written (#589).
const PRESERVED_PLACEHOLDER_FIELDS = new Set(["ports", "volumes", "extra_hosts"]);
/** A Compose line with `$$` escapes masked, so only real interpolation is matched. */
function maskEscapedDollars(line) {
    return line.replace(/\$\$/g, "\0\0");
}
/** True when a quote at `index` opens a quoted scalar rather than sitting inside a plain one. */
function isFlowQuoteStart(text, index) {
    for (let i = index - 1; i >= 0; i--) {
        const char = text[i];
        if (char === " " || char === "\t" || char === "\n")
            continue;
        return char === ":" || char === "[" || char === "{" || char === ",";
    }
    return true;
}
/** The entries of a YAML flow mapping body, split on top-level commas outside quotes. */
function splitFlowEntries(body) {
    const entries = [];
    let start = 0;
    let depth = 0;
    let quote = "";
    for (let i = 0; i < body.length; i++) {
        const char = body[i];
        if (quote) {
            if (quote === '"' && char === "\\")
                i++;
            else if (char === quote && quote === "'" && body[i + 1] === "'")
                i++;
            else if (char === quote)
                quote = "";
            continue;
        }
        if ((char === '"' || char === "'") && isFlowQuoteStart(body, i))
            quote = char;
        else if (char === "{" || char === "[")
            depth++;
        else if (char === "}" || char === "]")
            depth--;
        else if (char === "," && depth === 0) {
            entries.push(body.slice(start, i));
            start = i + 1;
        }
    }
    entries.push(body.slice(start));
    return entries.map((entry) => entry.trim()).filter(Boolean);
}
/** The key/value pairs of a YAML flow mapping body (`{image: nginx:$TAG, hostname: web}`). */
function flowEntries(body) {
    const entries = [];
    for (const entry of splitFlowEntries(body)) {
        let depth = 0;
        let quote = "";
        for (let i = 0; i < entry.length; i++) {
            const char = entry[i];
            if (quote) {
                if (quote === '"' && char === "\\")
                    i++;
                else if (char === quote && quote === "'" && entry[i + 1] === "'")
                    i++;
                else if (char === quote)
                    quote = "";
                continue;
            }
            if ((char === '"' || char === "'") && isFlowQuoteStart(entry, i))
                quote = char;
            else if (char === "{" || char === "[")
                depth++;
            else if (char === "}" || char === "]")
                depth--;
            else if (char === ":" && depth === 0) {
                // The key separator is followed by a space or a flow indicator; a colon inside a
                // plain scalar such as `nginx:$TAG` is part of the value.
                const next = entry[i + 1] ?? "";
                if (!" \t\n,}]".includes(next) &&
                    next !== "{" &&
                    next !== "[" &&
                    next !== '"' &&
                    next !== "'") {
                    continue;
                }
                let rawKey = entry.slice(0, i).trim();
                // "? key" is YAML's explicit key indicator, not part of the key.
                if (/^\?\s/.test(rawKey))
                    rawKey = rawKey.slice(1).trimStart();
                const key = unquoteYamlValue(rawKey);
                if (key)
                    entries.push({ key, value: entry.slice(i + 1).trim() });
                break;
            }
        }
    }
    return entries;
}
/**
 * The body of a YAML flow mapping value (`{image: nginx:$TAG}`), or null when the value is not
 * a complete flow mapping on the text given. A leading anchor or tag is allowed.
 */
function flowMappingBody(value) {
    const text = value.trim().replace(/^(&[^\s{]+|!!?[A-Za-z]+)\s+(?=\{)/, "");
    if (!text.startsWith("{"))
        return null;
    let depth = 0;
    let quote = "";
    for (let i = 0; i < text.length; i++) {
        const char = text[i];
        if (quote) {
            if (quote === '"' && char === "\\")
                i++;
            else if (char === quote && quote === "'" && text[i + 1] === "'")
                i++;
            else if (char === quote)
                quote = "";
            continue;
        }
        if ((char === '"' || char === "'") && isFlowQuoteStart(text, i))
            quote = char;
        else if (char === "{")
            depth++;
        else if (char === "}") {
            depth--;
            if (depth === 0)
                return text.slice(1, i);
        }
    }
    return null;
}
/** True when a value opens a flow mapping that a later line closes. */
function isIncompleteFlowMapping(value) {
    const text = value.trim().replace(/^(&[^\s{]+|!!?[A-Za-z]+)\s+(?=\{)/, "");
    return text.startsWith("{") && flowMappingBody(text) === null;
}
/**
 * Finds Compose interpolation the importer does not resolve. Inside `environment:` a
 * `${VAR:-default}` fallback is dropped and a bare `$VAR` read is approximated (#640),
 * while a plain `${VAR}` becomes a `.env` reference. Outside `environment:` (for example
 * `image: nginx:${TAG:-latest}`) the placeholder is written into the imported project as
 * written and never read from `.env`, so each one is a dropped finding naming the service
 * and field (#589). A service or field written as an inline flow mapping
 * (`web: {image: nginx:$TAG}`) is scanned like the block form. Fields that preserve
 * placeholders for runtime resolution are skipped.
 */
export function envInterpolationFindings(dir, files, readFile = (path) => existsSync(path) ? readFileSync(path, "utf-8") : null) {
    const dropped = [];
    const approximated = [];
    const seen = new Set();
    const add = (bucket, label) => {
        if (seen.has(label))
            return;
        seen.add(label);
        bucket.push({ label, anchor: "cov-env-interpolation" });
    };
    const scanEnvironmentLine = (line, service) => {
        const masked = maskEscapedDollars(line);
        for (const match of masked.matchAll(ENV_DEFAULT_VAR)) {
            add(dropped, `env interpolation default for ${match[1]} in ${service} is not carried over; ${match[1]} reads from .env without a fallback (optional/with-default)`);
        }
        for (const match of masked.matchAll(BARE_ENV_VAR)) {
            add(approximated, `env in ${service} reads bare $${match[2]} from the project .env; add ${match[2]} there`);
        }
    };
    const scanFieldLine = (line, service, field) => {
        const masked = maskEscapedDollars(line);
        const placeholders = [...masked.matchAll(BRACED_VAR)].map((match) => match[0]);
        // A bare $VAR inside a ${...} default is part of that placeholder, not a second one.
        const withoutBraced = masked.replace(BRACED_VAR, (match) => " ".repeat(match.length));
        for (const match of withoutBraced.matchAll(BARE_ENV_VAR)) {
            placeholders.push(`$${match[2]}`);
        }
        for (const placeholder of placeholders) {
            add(dropped, `${field} in ${service} uses ${placeholder}, which flisk import does not resolve from .env; check service.json and replace the placeholder with a literal value`);
        }
    };
    const scanFlowMapping = (body, service, prefix) => {
        for (const entry of flowEntries(body)) {
            const field = prefix ? `${prefix}.${entry.key}` : entry.key;
            if (!prefix && PRESERVED_PLACEHOLDER_FIELDS.has(entry.key))
                continue;
            if (field === "build.args")
                continue;
            if (!prefix && entry.key === "environment") {
                scanEnvironmentLine(entry.value, service);
                continue;
            }
            if (entry.key.includes("$"))
                scanFieldLine(entry.key, service, field);
            const nested = flowMappingBody(entry.value);
            if (nested !== null)
                scanFlowMapping(nested, service, field);
            else
                scanFieldLine(entry.value, service, field);
        }
    };
    const scanServicesFlowMapping = (body) => {
        for (const entry of flowEntries(body)) {
            const nested = flowMappingBody(entry.value);
            if (nested !== null)
                scanFlowMapping(nested, entry.key, "");
        }
    };
    for (const file of files) {
        const text = readFile(join(dir, file));
        if (!text)
            continue;
        // Held in an object so the startFlow closure assignment is visible to the line loop.
        const flowState = { pending: null };
        const processFlow = (kind, service, prefix, value) => {
            // An unterminated mapping at end of file is scanned as written rather than skipped.
            const open = value.indexOf("{");
            const body = flowMappingBody(value) ?? (open >= 0 ? value.slice(open + 1) : value);
            if (kind === "services")
                scanServicesFlowMapping(body);
            else
                scanFlowMapping(body, service, prefix);
        };
        const startFlow = (kind, service, prefix, value) => {
            if (flowMappingBody(value) !== null) {
                processFlow(kind, service, prefix, value);
                return true;
            }
            if (isIncompleteFlowMapping(value)) {
                flowState.pending = { kind, service, prefix, text: value };
                return true;
            }
            return false;
        };
        let inServices = false;
        let serviceIndent = -1;
        let fieldIndent = -1;
        let envIndent = -1;
        let skipIndent = -1;
        let service = "";
        let keyStack = [];
        for (const rawLine of text.split("\n")) {
            const line = stripYamlComment(rawLine).trimEnd();
            if (!line.trim())
                continue;
            const indent = line.length - line.trimStart().length;
            if (flowState.pending) {
                flowState.pending.text += `\n${line.trim()}`;
                if (flowMappingBody(flowState.pending.text) !== null) {
                    const pending = flowState.pending;
                    flowState.pending = null;
                    processFlow(pending.kind, pending.service, pending.prefix, pending.text);
                }
                continue;
            }
            if (indent === 0) {
                inServices = SERVICES_KEY.test(line);
                serviceIndent = -1;
                fieldIndent = -1;
                envIndent = -1;
                skipIndent = -1;
                service = "";
                keyStack = [];
                if (inServices) {
                    const value = line.slice(line.indexOf(":") + 1).trim();
                    if (value)
                        startFlow("services", "", "", value);
                }
                continue;
            }
            if (!inServices)
                continue;
            if (serviceIndent === -1)
                serviceIndent = indent;
            if (indent === serviceIndent) {
                const key = SERVICE_KEY.exec(line);
                service = key ? (key[1] ?? key[2] ?? key[3] ?? "") : "";
                fieldIndent = -1;
                envIndent = -1;
                skipIndent = -1;
                keyStack = [];
                const value = line.slice(line.indexOf(":") + 1).trim();
                if (service && value)
                    startFlow("service", service, "", value);
                continue;
            }
            if (!service)
                continue;
            if (fieldIndent === -1)
                fieldIndent = indent;
            const keyMatch = SERVICE_KEY.exec(line);
            const key = keyMatch ? (keyMatch[1] ?? keyMatch[2] ?? keyMatch[3] ?? "") : "";
            while (keyStack.length > 0 && keyStack[keyStack.length - 1].indent >= indent) {
                keyStack.pop();
            }
            if (key)
                keyStack.push({ indent, key });
            const field = keyStack.map((entry) => entry.key).join(".");
            if (envIndent >= 0 && indent > envIndent) {
                scanEnvironmentLine(line, service);
                continue;
            }
            envIndent = -1;
            if (skipIndent >= 0 && indent > skipIndent)
                continue;
            skipIndent = -1;
            if (indent === fieldIndent && key === "environment") {
                const inline = ENVIRONMENT_FIELD.exec(line)?.[1]?.trim();
                if (inline)
                    scanEnvironmentLine(line, service);
                else
                    envIndent = indent;
                continue;
            }
            const inlineValue = key ? line.slice(line.indexOf(":") + 1).trim() : "";
            if ((indent === fieldIndent && PRESERVED_PLACEHOLDER_FIELDS.has(key)) ||
                field === "build.args") {
                if (!inlineValue)
                    skipIndent = indent;
                continue;
            }
            if (key.includes("$"))
                scanFieldLine(key, service, field || "a field");
            if (inlineValue && startFlow("field", service, field, inlineValue))
                continue;
            scanFieldLine(line, service, field || "a field");
        }
        if (flowState.pending) {
            const pending = flowState.pending;
            processFlow(pending.kind, pending.service, pending.prefix, pending.text);
            flowState.pending = null;
        }
    }
    return { dropped, approximated };
}
const CACHE_FROM_FIELD = /^\s*cache_from\s*:\s*(.*)$/;
/** Services in a Compose file that declare `build.cache_from`, which the importer drops. */
export function composeBuildCacheFromServices(composeText) {
    const services = [];
    let inServices = false;
    let serviceIndent = -1;
    let fieldIndent = -1;
    let buildIndent = -1;
    let service = "";
    for (const rawLine of composeText.split("\n")) {
        const line = stripYamlComment(rawLine).trimEnd();
        if (!line.trim())
            continue;
        const indent = line.length - line.trimStart().length;
        if (indent === 0) {
            inServices = SERVICES_KEY.test(line);
            serviceIndent = -1;
            fieldIndent = -1;
            buildIndent = -1;
            service = "";
            continue;
        }
        if (!inServices)
            continue;
        if (serviceIndent === -1)
            serviceIndent = indent;
        if (indent === serviceIndent) {
            const key = SERVICE_KEY.exec(line);
            service = key ? (key[1] ?? key[2] ?? key[3] ?? "") : "";
            fieldIndent = -1;
            buildIndent = -1;
            continue;
        }
        if (!service)
            continue;
        if (fieldIndent === -1)
            fieldIndent = indent;
        if (indent === fieldIndent) {
            buildIndent = BUILD_KEY.test(line) && !BUILD_KEY.exec(line)?.[1]?.trim() ? indent : -1;
            continue;
        }
        if (buildIndent >= 0 && indent > buildIndent && CACHE_FROM_FIELD.test(line)) {
            if (!services.includes(service))
                services.push(service);
        }
    }
    return services;
}
/** Dropped findings for `build.cache_from` keys that `flisk-import` omits without a note. */
export function buildCacheFromFindings(dir, files, readFile = (path) => existsSync(path) ? readFileSync(path, "utf-8") : null) {
    const findings = [];
    const seen = new Set();
    for (const file of files) {
        const text = readFile(join(dir, file));
        if (!text)
            continue;
        for (const service of composeBuildCacheFromServices(text)) {
            const label = `build.cache_from for ${service} is not carried over; the imported build will not use those cache sources`;
            if (seen.has(label))
                continue;
            seen.add(label);
            findings.push({ label, anchor: "cov-build-cache-from" });
        }
    }
    return findings;
}
const ENV_FILE_FIELD = /^\s*env_file\s*:\s*(.*)$/;
const ENV_LIST_ENTRY = /^\s*-\s+(.*)$/;
const ENV_PATH_FIELD = /^path\s*:\s*(.*)$/;
const ENV_REQUIRED_FIELD = /^required\s*:\s*(.*)$/;
function unquoteYamlValue(value) {
    const quoted = /^(["'])(.*)\1$/.exec(value);
    return quoted?.[2] ?? value;
}
/**
 * The `env_file` entries a Compose text declares, per service: a scalar, a block list of scalars
 * or `{path, required}` maps, or a flow list. `required` is false only where Compose says so.
 */
export function composeEnvFiles(composeText) {
    const entries = [];
    let inServices = false;
    let serviceIndent = -1;
    let fieldIndent = -1;
    let service = "";
    let envListIndent = -1;
    let inEnvList = false;
    let current;
    const add = (raw) => {
        const path = unquoteYamlValue(raw.trim());
        if (path)
            entries.push({ service, path, required: true });
    };
    for (const rawLine of composeText.split("\n")) {
        const line = stripYamlComment(rawLine).trimEnd();
        if (!line.trim())
            continue;
        const indent = line.length - line.trimStart().length;
        if (indent === 0) {
            inServices = SERVICES_KEY.test(line);
            serviceIndent = -1;
            fieldIndent = -1;
            service = "";
            envListIndent = -1;
            inEnvList = false;
            current = undefined;
            continue;
        }
        if (!inServices)
            continue;
        if (serviceIndent === -1)
            serviceIndent = indent;
        if (indent === serviceIndent) {
            const key = SERVICE_KEY.exec(line);
            service = key ? (key[1] ?? key[2] ?? key[3] ?? "") : "";
            fieldIndent = -1;
            envListIndent = -1;
            inEnvList = false;
            current = undefined;
            continue;
        }
        if (!service)
            continue;
        if (fieldIndent === -1)
            fieldIndent = indent;
        if (indent === fieldIndent) {
            envListIndent = -1;
            inEnvList = false;
            current = undefined;
            const field = ENV_FILE_FIELD.exec(line);
            if (!field?.[1] && field)
                inEnvList = true;
            else if (field?.[1]) {
                const raw = field[1].trim();
                if (raw.startsWith("[")) {
                    for (const part of raw.slice(1, raw.lastIndexOf("]")).split(","))
                        add(part);
                }
                else
                    add(raw);
            }
            continue;
        }
        if (!inEnvList)
            continue;
        if (envListIndent === -1)
            envListIndent = indent;
        if (indent === envListIndent) {
            current = undefined;
            const item = ENV_LIST_ENTRY.exec(line);
            const value = item?.[1]?.trim();
            if (!value)
                continue;
            const pathField = ENV_PATH_FIELD.exec(value);
            if (pathField?.[1]) {
                current = { service, path: unquoteYamlValue(pathField[1].trim()), required: true };
            }
            else if (!value.startsWith("{")) {
                current = { service, path: unquoteYamlValue(value), required: true };
            }
            if (current?.path)
                entries.push(current);
            continue;
        }
        if (indent > envListIndent && current) {
            const required = ENV_REQUIRED_FIELD.exec(line.trimStart());
            if (required?.[1])
                current.required = !/^false$/i.test(required[1].trim());
        }
    }
    return entries;
}
/**
 * The required `env_file` references a Compose file declares that do not exist (#593): the
 * importer carries the paths into `envFile` without checking them, so a missing file (which
 * Compose would reject) would otherwise import silently. Read from the Compose file like the
 * port-range finding, because the plan never mentions `env_file`.
 */
export function envFileFindings(dir, files, readFile = (path) => existsSync(path) ? readFileSync(path, "utf-8") : null) {
    const findings = [];
    const seen = new Set();
    for (const file of files) {
        const text = readFile(join(dir, file));
        if (!text)
            continue;
        for (const entry of composeEnvFiles(text)) {
            if (!entry.required || entry.path.includes("$") || isAbsolute(entry.path))
                continue;
            if (readFile(join(dir, entry.path)) !== null)
                continue;
            const label = `${entry.service}: env_file "${entry.path}" does not exist in the Compose project; ` +
                "the imported envFile reference points at a missing file (Compose would reject it)";
            if (seen.has(label))
                continue;
            seen.add(label);
            findings.push({ label, anchor: TABLE_ANCHOR });
        }
    }
    return findings;
}
const FIELD_LINE = /^\s*([A-Za-z_]+)\s*:\s*(.*)/;
const LIST_ITEM = /^\s*-\s*(?:source\s*:\s*)?["']?([^"'\s#:]+)["']?$/;
/**
 * The entries a service's `secrets:` or `configs:` list references, per service, read from the
 * Compose file. Handles `- name`, `- source: name` and the inline `[a, b]` form; the top-level
 * `secrets:` and `configs:` declarations are not service references and are left out.
 */
export function composeServiceReferences(composeText, field) {
    const references = [];
    let inServices = false;
    let serviceIndent = -1;
    let fieldIndent = -1;
    let service = "";
    let current = null;
    for (const rawLine of composeText.split("\n")) {
        const line = stripYamlComment(rawLine).trimEnd();
        if (!line.trim())
            continue;
        const indent = line.length - line.trimStart().length;
        if (indent === 0) {
            inServices = SERVICES_KEY.test(line);
            serviceIndent = -1;
            fieldIndent = -1;
            service = "";
            current = null;
            continue;
        }
        if (!inServices)
            continue;
        if (serviceIndent === -1)
            serviceIndent = indent;
        if (indent === serviceIndent) {
            const key = SERVICE_KEY.exec(line);
            service = key ? (key[1] ?? key[2] ?? key[3] ?? "") : "";
            fieldIndent = -1;
            current = null;
            continue;
        }
        if (!service)
            continue;
        if (fieldIndent === -1)
            fieldIndent = indent;
        if (indent === fieldIndent && !line.trimStart().startsWith("-")) {
            current = null;
            const keyMatch = FIELD_LINE.exec(line);
            if (!keyMatch || keyMatch[1] !== field)
                continue;
            const entry = { service, names: [] };
            const inline = keyMatch[2].trim();
            if (inline.startsWith("[")) {
                for (const name of inline.replace(/[[\]]/g, "").split(",")) {
                    if (name.trim())
                        entry.names.push(name.trim());
                }
            }
            else {
                current = entry;
            }
            references.push(entry);
            continue;
        }
        if (!current)
            continue;
        const item = LIST_ITEM.exec(line);
        if (item)
            current.names.push(item[1]);
    }
    return references.filter((reference) => reference.names.length > 0);
}
/**
 * The service-level `secrets:` and `configs:` a Compose file references (#590). The importer does
 * not translate them, so each is a dropped finding naming the service and entries, with the Flisk
 * mechanism to use instead.
 */
export function serviceSecretsConfigsFindings(dir, files, readFile = (path) => existsSync(path) ? readFileSync(path, "utf-8") : null) {
    const findings = [];
    const seen = new Set();
    const add = (label) => {
        if (seen.has(label))
            return;
        seen.add(label);
        findings.push({ label, anchor: "cov-service-secrets-configs" });
    };
    for (const file of files) {
        const text = readFile(join(dir, file));
        if (!text)
            continue;
        for (const { service, names } of composeServiceReferences(text, "secrets")) {
            const list = names.map((name) => `"${name}"`).join(", ");
            const noun = names.length === 1 ? "secret" : "secrets";
            const verb = names.length === 1 ? "is" : "are";
            add(`${service}: ${noun} ${list} ${verb} not translated; ` +
                "use secrets.required in service.json and the project .env instead");
        }
        for (const { service, names } of composeServiceReferences(text, "configs")) {
            const list = names.map((name) => `"${name}"`).join(", ");
            const noun = names.length === 1 ? "config" : "configs";
            const verb = names.length === 1 ? "is" : "are";
            add(`${service}: ${noun} ${list} ${verb} not translated; ` +
                "Flisk does not mount Compose configs, so pass their values as env in service.json");
        }
    }
    return findings;
}
/**
 * The one block `flisk import` prints after the plan (#3108): each finding with the anchor of
 * its row in docs/project/ADOPTER-COVERAGE.md. Empty when nothing was dropped, approximated or
 * skipped by design.
 */
export function formatCoverageBlock(coverage) {
    const groups = [
        ["dropped", "dropped"],
        ["approximated", "approximated"],
        ["byDesign", "by design"],
    ];
    const lines = [];
    for (const [category, title] of groups) {
        const findings = coverage[category];
        if (findings.length === 0)
            continue;
        lines.push(`  ${title}:`);
        for (const finding of findings) {
            lines.push(`    - ${finding.label} (${COVERAGE_DOC}#${finding.anchor})`);
        }
    }
    if (lines.length === 0)
        return "";
    return [
        "Some Compose features did not translate exactly:",
        ...lines,
        `  coverage: ${COVERAGE_DOC_URL}#${TABLE_ANCHOR}`,
    ].join("\n");
}
