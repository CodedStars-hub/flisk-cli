/**
 * A `docker run` failure that fails the same way on every retry (#530). Docker reports these on stderr and exits 125,
 * before the container ever starts, so restarting only repeats the error and hides it behind "kept exiting".
 */
export type DockerStartupError = {
    kind: "port";
    port: number;
} | {
    kind: "mount";
} | {
    kind: "image";
};
/** Exit code `docker run` uses when the daemon refused to create or start the container. */
export declare const DOCKER_RUN_FAILED_EXIT = 125;
/** The deterministic Docker startup error a line reports, or null for any other line. */
export declare function classifyDockerStartupError(line: string): DockerStartupError | null;
/** The container publishing a host port, and the Flisk project folder that started it (from its native-root label). */
export interface PortHolder {
    container: string;
    projectRoot?: string;
}
/** Looks up who publishes a host port; null when nothing does or Docker cannot answer. */
export type PortHolderLookup = (port: number) => Promise<PortHolder | null>;
/** Asks Docker once which running container publishes `port`. Never throws: a failed lookup only loses detail. */
export declare function dockerPortHolder(env: NodeJS.ProcessEnv): PortHolderLookup;
/**
 * The failure reason for a deterministic Docker startup error: what is wrong, who holds a taken port, and one thing to
 * do. The log stays the secondary detail, as the caller's "see its output above" pointer.
 */
export declare function dockerStartupFailureReason(error: DockerStartupError, holder: PortHolder | null): string;
