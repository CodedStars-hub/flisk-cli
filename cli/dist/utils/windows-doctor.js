// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { lookup } from "node:dns/promises";
import { toComposeProjectName } from "./compose-project-name.js";
import { parsePublishedPortHolders, probeHostPort } from "./doctor-runtime.js";
import { execFileAsync } from "./exec-async.js";
import { bunInstallCommand, tiltInstallCommand } from "./install-commands.js";
import { findProjectRoot } from "./paths.js";
import { getProjectName } from "./service-urls.js";
import { findOnPath } from "./which.js";
const PROBE_TIMEOUT_MS = 10_000;
const WINDOWS_DNS_FAILURE = "Windows did not resolve *.flisk.localhost to 127.0.0.1. Browser URLs with hostnames will fail until you fix hosts or use the 127.0.0.1 URLs printed by flisk networks.";
export function loopbackAddresses(addresses) {
    return (addresses.length > 0 &&
        addresses.every((address) => address === "127.0.0.1" || address === "::1"));
}
export function parseExcludedPortRanges(output) {
    return output.split(/\r?\n/).flatMap((line) => {
        const match = line.match(/^\s*(\d+)\s+(\d+)(?:\s|$)/);
        return match ? [[Number(match[1]), Number(match[2])]] : [];
    });
}
export function findExternallyOccupiedPorts(occupied, dockerHolders, projectName) {
    const prefix = toComposeProjectName(projectName).toLowerCase();
    return occupied.filter((port) => {
        const holder = dockerHolders.find((candidate) => candidate.publishedPorts.includes(port));
        if (!holder || !prefix)
            return true;
        const name = holder.name.toLowerCase();
        return !name.startsWith(`${prefix}_`) && !name.startsWith(`${prefix}-`);
    });
}
/** Run one Windows probe without blocking the event loop; resolves with its trimmed stdout. */
async function runWindowsProbe(file, args, timeoutMs = PROBE_TIMEOUT_MS) {
    const { stdout } = await execFileAsync(file, args, {
        encoding: "utf-8",
        timeout: timeoutMs,
        windowsHide: true,
    });
    return String(stdout).trim();
}
function checkDockerTool() {
    return findOnPath("docker");
}
export function checkWindowsRuntimeTools() {
    const docker = checkDockerTool();
    if (!docker) {
        return {
            name: "Windows Runtime Tools",
            didPass: false,
            message: "Docker is not running or not installed.",
            fix: '1. Install Docker Desktop: https://www.docker.com/products/docker-desktop/\n2. Start Docker Desktop and wait for "Running" status\n3. Enable WSL2 backend in Settings → General\n4. Enable WSL Integration for Ubuntu in Settings → Resources → WSL Integration\n5. Verify: docker version && docker compose version\nDocs: https://docs.docker.com/desktop/wsl/',
        };
    }
    if (!findOnPath("tilt")) {
        return {
            name: "Windows Runtime Tools",
            didPass: false,
            message: "tilt.exe not found on PATH.",
            fix: "Install Tilt:\n  " +
                tiltInstallCommand +
                "\nOr download from: https://docs.tilt.dev/install.html\nVerify: tilt version",
        };
    }
    // The engine runs PowerShell (cmd_bat) wherever the POSIX shell scripts would run, so a host without it cannot start a stack.
    if (!findOnPath("powershell")) {
        return {
            name: "Windows Runtime Tools",
            didPass: false,
            message: "powershell.exe not found on PATH; the Tilt engine runs its host scripts with it.",
            fix: "Windows PowerShell 5.1 ships with Windows. Add C:\\Windows\\System32\\WindowsPowerShell\\v1.0 to PATH.\nVerify: powershell -NoProfile -Command $PSVersionTable.PSVersion",
        };
    }
    const bun = findOnPath("bun");
    const npmInstall = (process.argv[1] ?? "").toLowerCase().includes("node_modules");
    const node = npmInstall ? findOnPath("node") : true;
    if (!node) {
        return {
            name: "Windows Runtime Tools",
            didPass: false,
            message: "node.exe not found on PATH for this npm installation.",
            fix: "Install Node.js 22.12+: https://nodejs.org/\nOr use Bun (includes Node.js): https://bun.sh/install",
        };
    }
    return {
        name: "Windows Runtime Tools",
        didPass: true,
        message: bun
            ? `Docker (${docker}), Tilt, and Bun found on PATH`
            : `Docker (${docker}) and Tilt found on PATH; ⚠️ Bun was not found (generated services need Bun)\n  Fix: ${bunInstallCommand}\n  Verify: bun --version`,
    };
}
/** The Docker container-mode finding for one `docker info --format {{.OSType}}` answer. */
export function dockerModeResult(osType) {
    if (osType.toLowerCase() === "windows") {
        return {
            name: "Docker container mode",
            didPass: false,
            message: "Docker Desktop is using Windows containers. Flisk requires Linux containers.",
            fix: '1. Open Docker Desktop → Settings → General\n2. Ensure "Use WSL 2 instead of Hyper-V" is checked\n3. Click "Apply & Restart"\n4. Verify: docker info --format \'{{.OSType}}\' (should print "linux")\nDocs: https://docs.docker.com/desktop/wsl/',
        };
    }
    return {
        name: "Docker container mode",
        didPass: true,
        message: "Docker Desktop is using Linux containers",
    };
}
/**
 * Read the Docker container mode without blocking the event loop. The caller starts this together
 * with the host probes, so a hung daemon costs one timeout for the whole run (#863).
 */
export async function checkWindowsDockerMode() {
    try {
        const osType = await runWindowsProbe(findOnPath("docker") ?? "docker", [
            "info",
            "--format",
            "{{.OSType}}",
        ]);
        return dockerModeResult(osType);
    }
    catch {
        return {
            name: "Docker container mode",
            didPass: false,
            message: "Docker daemon is not responding.",
            fix: '1. Start Docker Desktop and wait for "Running" status\n2. Verify: docker version\n3. If stuck: restart Docker Desktop or run `systemctl restart docker` in WSL2\nDocs: https://docs.docker.com/desktop/troubleshoot/',
        };
    }
}
/** True when every *.flisk.localhost name resolves to loopback, probed together. */
async function checkLocalhostDns() {
    const answers = await Promise.all(["flisk.localhost", "example.flisk.localhost"].map(async (host) => {
        try {
            const records = await lookup(host, { all: true, verbatim: true });
            return loopbackAddresses(records.map((record) => record.address));
        }
        catch {
            return false;
        }
    }));
    return answers.every(Boolean);
}
export async function checkWindowsHostConfiguration() {
    const warnings = [];
    const requiredPorts = [80, 443, 5432];
    // Every probe below waits on an external program, and each can wait out its own timeout. Start
    // them together so the probes overlap, the event loop keeps running, and a hung Docker daemon
    // costs one timeout for the run instead of one per probe (#863).
    const [excludedRanges, dockerPs, occupied, autocrlf, dnsOk] = await Promise.all([
        runWindowsProbe("netsh", [
            "interface",
            "ipv4",
            "show",
            "excludedportrange",
            "protocol=tcp",
        ]).then(parseExcludedPortRanges, () => null),
        runWindowsProbe(findOnPath("docker") ?? "docker", [
            "ps",
            "--format",
            "{{.Names}}\\t{{.Ports}}",
        ]).catch(() => null),
        Promise.all(requiredPorts.map(async (port) => ((await probeHostPort(port)) === "in-use" ? port : null))).then((ports) => ports.filter((port) => port !== null)),
        runWindowsProbe("git", ["config", "core.autocrlf"], 5_000).catch(() => null),
        checkLocalhostDns(),
    ]);
    if (excludedRanges === null) {
        warnings.push("Could not inspect Windows Hyper-V excluded TCP port ranges.\n  Fix: run as Administrator: netsh interface ipv4 show excludedportrange protocol=tcp\n  If netsh fails, this check is skipped.");
    }
    const excluded = requiredPorts.filter((port) => (excludedRanges ?? []).some(([start, end]) => port >= start && port <= end));
    if (excluded.length > 0) {
        warnings.push(`⚠️ Windows reserved port${excluded.length > 1 ? "s" : ""} ${excluded.join(", ")} for Hyper-V/WSL.\n  Fix 1 (reset reserved ranges): run as Administrator: net stop winnat && net start winnat\n  Fix 2 (change Flisk ports): set FLISK_HTTP_PORT, FLISK_HTTPS_PORT, FLISK_POSTGRES_PORT in project config\n  Verify: flisk doctor\n  Docs: https://github.com/flisk-sh/flisk-cli/blob/main/docs/wsl2.md#troubleshooting`);
    }
    let dockerHolders = [];
    if (dockerPs !== null)
        dockerHolders = parsePublishedPortHolders(dockerPs, requiredPorts);
    const projectName = findProjectRoot() ? getProjectName() : "";
    const externallyOccupied = findExternallyOccupiedPorts(occupied, dockerHolders, projectName);
    if (externallyOccupied.length > 0) {
        try {
            const owners = await runWindowsProbe("powershell.exe", [
                "-NoProfile",
                "-Command",
                `$ports = '${externallyOccupied.join(",")}'.Split(','); $svc = @{}; Get-CimInstance Win32_Service | ForEach-Object { if (-not $svc.ContainsKey([int]$_.ProcessId)) { $svc[[int]$_.ProcessId] = $_ } }; foreach ($port in $ports) { Get-NetTCPConnection -LocalPort ([int]$port) -State Listen -ErrorAction SilentlyContinue | ForEach-Object { $connection = $_; $service = $svc[[int]$connection.OwningProcess]; if ([int]$port -eq 80 -and ($service.Name -eq 'W3SVC' -or $connection.OwningProcess -eq 4)) { '80: IIS / World Wide Web Publishing (HTTP.sys)' } elseif ($service) { '{0}: {1}' -f $port, $service.DisplayName } else { '{0}: PID {1}' -f $port, $connection.OwningProcess } } }`,
            ]);
            warnings.push(`⚠️ Ports ${externallyOccupied.join(", ")} are already listening${owners ? `:\n${owners}` : "."}\n  Fix: stop the conflicting service or change Flisk ports (FLISK_HTTP_PORT, etc.)\n  Verify: flisk doctor\n  Docs: https://github.com/flisk-sh/flisk-cli/blob/main/docs/wsl2.md#troubleshooting`);
        }
        catch {
            warnings.push(`⚠️ Ports ${externallyOccupied.join(", ")} are already in use.\n  Fix: netstat -ano | findstr :${externallyOccupied.join(" :")}\n  Verify: flisk doctor`);
        }
    }
    if (!dnsOk) {
        warnings.push(`${WINDOWS_DNS_FAILURE}\n  Fix: add these lines to C:\\Windows\\System32\\drivers\\etc\\hosts (run Notepad as Administrator):\n    127.0.0.1 flisk.localhost\n    127.0.0.1 example.flisk.localhost\n  Verify: ping flisk.localhost (should resolve to 127.0.0.1)\n  Docs: https://github.com/flisk-sh/flisk-cli/blob/main/docs/wsl2.md#troubleshooting`);
    }
    if (autocrlf?.toLowerCase() === "true") {
        warnings.push('git core.autocrlf is true; generated files may get CRLF while Docker Linux containers expect LF.\n  Fix: git config core.autocrlf input (run in Flisk repo root)\n  Verify: git config core.autocrlf (should show "input")');
    }
    warnings.push("Docker Desktop Settings → Resources → File sharing must include this project directory.\n  Fix: Docker Desktop → Settings → Resources → File sharing → add project path\n  Verify: flisk doctor");
    return {
        name: "Windows ports and DNS",
        didPass: dnsOk && externallyOccupied.length === 0,
        message: warnings.length > 0
            ? warnings.join("\n\n")
            : "Required ports are available and Flisk localhost DNS resolves to loopback",
        ...(dnsOk ? {} : { fix: WINDOWS_DNS_FAILURE }),
    };
}
