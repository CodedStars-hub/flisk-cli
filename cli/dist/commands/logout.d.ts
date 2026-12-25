import { Command } from "commander";
import { endSignIn } from "../utils/flisk-sign-in.js";
import { type TokenStore } from "../utils/flisk-tokens.js";
export interface LogoutDependencies {
    endSignIn: typeof endSignIn;
    store: TokenStore;
}
export declare function createLogoutCommand(dependencies?: LogoutDependencies): Command;
export declare const logoutCommand: Command;
