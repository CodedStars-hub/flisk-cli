import type { CheckResult, DiscoveredResource } from "../../types/index.js";
/** A dependsOn that is not a list of service names cannot be followed, so say so instead of failing later. */
export declare function checkDependsOnShape(projectRoot?: string, resources?: DiscoveredResource[]): CheckResult;
/** Services that wait on each other can never both start. A dependsOn name that is not a service is left to the unknown-name check below. */
export declare function checkCircularDependencies(projectRoot?: string, resources?: DiscoveredResource[]): CheckResult;
/**
 * A dependsOn that names nothing — no service, no stack, no project-declared infra, no shared Postgres — is
 * a typo `flisk up` would silently ignore and the Tiltfile would drop, so refuse it here instead of at
 * startup. Unlike the shared-Postgres evaluation's unknown-name list, this does not depend on the database
 * capability being enabled, so `config verify` and `up --dry-run` agree about it on every project (#339).
 * A self-dependency is a real service name, so it stays a cycle for checkCircularDependencies.
 */
export declare function checkUnknownDependsOn(projectRoot?: string, resources?: DiscoveredResource[]): CheckResult;
/**
 * Local runtime only: an enabled service cannot start while a service it dependsOn is disabled, in service.json or
 * service.local.json. The Docker runtime starts such a dependent without it, so this must not fail there.
 */
export declare function checkDisabledDependsOn(projectRoot?: string, resources?: DiscoveredResource[]): CheckResult;
