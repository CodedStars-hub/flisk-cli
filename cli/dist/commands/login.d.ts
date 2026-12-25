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
export declare const defaultLoginDependencies: LoginDependencies;
interface LoginResult {
    login: string | null;
    /** False when this sign-in replaced another one that the server did not confirm as ended. */
    isPreviousEnded: boolean;
}
/** Signs the person in and saves it. `flisk ship` uses it too, when nobody is signed in yet. */
export declare function login(canOpen: boolean, dependencies: LoginDependencies): Promise<LoginResult>;
export declare function showSignedIn({ login: name, isPreviousEnded }: LoginResult): void;
export declare function createLoginCommand(dependencies?: LoginDependencies): Command;
export declare const loginCommand: Command;
export {};
