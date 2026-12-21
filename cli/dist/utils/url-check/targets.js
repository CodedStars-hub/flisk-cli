// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { profilesOf } from "../profiles.js";
import { isHealthCheckOptional } from "../service-manifest.js";
import { resolveServiceUrl } from "../service-urls.js";
import { printedHealthUrl } from "./classify.js";
/**
 * The URLs `flisk up` prints for the services it started: each routed service's URL and its health URL. Deferred services
 * (Sablier `deferStart`) are left out: a request would start them, and they are printed as starting on first request.
 */
export function buildPrintedUrlTargets(resources, ingressPort, deferred = new Set()) {
    const targets = [];
    for (const resource of resources) {
        if (deferred.has(resource.name) || isHealthCheckOptional(resource.config))
            continue;
        const url = resolveServiceUrl(resource, ingressPort);
        if (!url)
            continue;
        const port = resource.config?.port;
        const profiles = profilesOf(resource);
        const meta = {
            ...(port ? { port } : {}),
            ...(profiles.length > 0 ? { profiles } : {}),
        };
        targets.push({ service: resource.name, url, ...meta });
        const healthUrl = printedHealthUrl(resource, url);
        if (healthUrl)
            targets.push({ service: resource.name, url: healthUrl, ...meta });
    }
    return targets;
}
