import { Command } from "commander";
import { endSignIn, signIn } from "../utils/flisk-sign-in.js";
import { type TokenStore } from "../utils/flisk-tokens.js";
export interface LoginDependencies {
    signIn: typeof signIn;
    endSignIn: typeof endSignIn;
    store: TokenStore;
    open: (url: string) => Promise<boolean>;
    /** True when a person can press Enter here. An agent or a script gets the address instead. */
    isInteractive: () => boolean;
    /** Resolves when the person presses Enter, or when the signal says that it no longer matters. */
    waitForEnter: (signal: AbortSignal) => Promise<void>;
}
export declare function createLoginCommand(dependencies?: LoginDependencies): Command;
export declare const loginCommand: Command;
