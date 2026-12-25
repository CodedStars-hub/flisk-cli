import { Command } from "commander";
import { refreshSignIn } from "../utils/flisk-sign-in.js";
import { type Deployment, type ShipDeployOptions } from "../utils/ship-deploy.js";
import { type LoginDependencies } from "./login.js";
export declare const SHIP_ORIGIN = "https://ship.flisk.si";
/** What GitHub shows someone who is not signed in. `unknown` means GitHub could not be asked. */
export type PublicRepository = {
    status: "public";
    commit: string;
} | {
    status: "empty" | "not-public" | "unknown";
};
export interface ShipDependencies {
    /** Runs git in the current folder and returns trimmed stdout; rejects when git fails. */
    git: (args: string[]) => Promise<string>;
    fetch: typeof fetch;
    open: (url: string) => Promise<boolean>;
    login: LoginDependencies;
    refresh: typeof refreshSignIn;
    deploy: (options: ShipDeployOptions) => Promise<Deployment>;
}
export interface ShipPlan {
    repository: string;
    url: string;
    warnings: string[];
}
/** `owner/name` of a GitHub remote URL (https, ssh or git@), or null for any other host or shape. */
export declare function parseGitHubRemote(remote: string): string | null;
/**
 * Asks GitHub for the repository the way an anonymous `git clone` does, which is how Ship reads it. A plain request
 * is used instead of `git ls-remote`, because git would add the user's own credentials and show a private repository
 * as readable.
 */
export declare function readPublicRepository(repository: string, fetchFn: typeof fetch): Promise<PublicRepository>;
/** Checks that Ship can read this repository, and collects what the user should know before deploying it. */
export declare function planShip({ git, fetch: fetchFn, }: Pick<ShipDependencies, "git" | "fetch">): Promise<ShipPlan>;
export declare function createShipCommand(dependencies?: ShipDependencies): Command;
export declare const shipCommand: Command;
