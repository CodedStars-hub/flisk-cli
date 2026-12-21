import { execFileSync } from "node:child_process";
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
export declare function buildTraefikTlsYaml(): string;
/**
 * Generates a local TLS certificate and Traefik dynamic `tls.yml` under `.flisk/.flisk-out/traefik-dynamic/`
 * (gitignored, never committed) so `https://*.<project>.localhost` does not fall back to `TRAEFIK DEFAULT CERT`.
 * Uses `mkcert` when available, otherwise falls back to a self-signed `openssl` certificate.
 */
export declare function ensureLocalTraefikTls(projectRoot: string, projectDomain?: string, deps?: LocalTraefikTlsDeps): LocalTraefikTlsResult;
