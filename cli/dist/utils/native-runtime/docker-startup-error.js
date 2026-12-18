// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { execFile } from "node:child_process";
import { basename } from "node:path";
import { NATIVE_CONTAINER_LABEL } from "../native-container.js";
/** Exit code `docker run` uses when the daemon refused to create or start the container. */
export const DOCKER_RUN_FAILED_EXIT = 125;
// "Bind for 127.0.0.1:3306 failed: port is already allocated", "listen tcp 0.0.0.0:5432: bind: address already in use".
const PORT_TAKEN = /port is already allocated|address already in use/i;
const PORT_IN_LINE = /(?:Bind for|listen tcp)\s+(?:\[[0-9a-f:.]{1,45}\]|[0-9.]{1,15}|[0-9a-z.-]{1,253})?:(\d{1,5})\b/i;
const BAD_MOUNT = /invalid mount config|bind source path does not exist|error while creating mount source path|invalid volume specification/i;
// "Unable to find image ... locally" is not here: Docker prints it before a pull that may well succeed.
const MISSING_IMAGE = /pull access denied|manifest unknown|manifest for \S{1,300} not found|repository does not exist/i;
/** The deterministic Docker startup error a line reports, or null for any other line. */
export function classifyDockerStartupError(line) {
    if (PORT_TAKEN.test(line)) {
        const port = Number(PORT_IN_LINE.exec(line)?.[1]);
        if (Number.isInteger(port) && port > 0 && port <= 65_535)
            return { kind: "port", port };
    }
    if (BAD_MOUNT.test(line))
        return { kind: "mount" };
    if (MISSING_IMAGE.test(line))
        return { kind: "image" };
    return null;
}
/** Asks Docker once which running container publishes `port`. Never throws: a failed lookup only loses detail. */
export function dockerPortHolder(env) {
    return (port) => new Promise((resolve) => {
        execFile("docker", [
            "ps",
            "--filter",
            `publish=${port}`,
            "--format",
            `{{.Names}}\t{{.Label "${NATIVE_CONTAINER_LABEL}"}}`,
        ], { env, timeout: 5_000, windowsHide: true }, (error, stdout) => {
            if (error)
                return resolve(null);
            const [container = "", projectRoot = ""] = String(stdout).split(/\r?\n/)[0]?.split("\t") ?? [];
            if (!container.trim())
                return resolve(null);
            resolve({
                container: container.trim(),
                ...(projectRoot.trim() ? { projectRoot: projectRoot.trim() } : {}),
            });
        });
    });
}
/**
 * The failure reason for a deterministic Docker startup error: what is wrong, who holds a taken port, and one thing to
 * do. The log stays the secondary detail, as the caller's "see its output above" pointer.
 */
export function dockerStartupFailureReason(error, holder) {
    if (error.kind === "mount") {
        return "docker could not mount a volume (a bind source path is missing or invalid); fix the volumes in service.json, then run flisk up again";
    }
    if (error.kind === "image") {
        return "docker could not find or pull the image; check the image name and tag in service.json, then run flisk up again";
    }
    if (!holder) {
        return `port ${error.port} is already in use on this machine; stop what is using it, or set a free port in service.json, then run flisk up again`;
    }
    if (holder.projectRoot) {
        return `port ${error.port} is already in use by container ${holder.container} of Flisk project "${basename(holder.projectRoot)}" (${holder.projectRoot}); run flisk down in that project, or set a free port in service.json`;
    }
    return `port ${error.port} is already in use by container ${holder.container}; stop it (docker stop ${holder.container}), or set a free port in service.json`;
}
