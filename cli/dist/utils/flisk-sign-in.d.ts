import type { FliskTokens } from "./flisk-tokens.js";
export declare const CONNECTORS_ORIGIN = "https://connectors.flisk.si";
export interface SignInPrompt {
    code: string;
    url: string;
}
export interface SignInOptions {
    /** Shows the code and the address, and opens the browser. Aborted when the answer is there or the wait is over. */
    prompt: (prompt: SignInPrompt, signal: AbortSignal) => Promise<void>;
    origin?: string;
    fetch?: typeof fetch;
    timeoutMs?: number;
}
/**
 * The code shown here and on the page, calculated by both from the PKCE challenge. It is not a secret. The server has the
 * same function (flisk-sh/connectors, worker/src/agents.js); changing one means changing both.
 */
export declare function matchCode(challenge: string): string;
export declare function signIn(options: SignInOptions): Promise<FliskTokens>;
/**
 * New tokens for a sign-in whose access token is about to end, or null when the server no longer knows the sign-in. The
 * old refresh token works once, so the caller must save what this returns.
 */
export declare function refreshSignIn(tokens: FliskTokens, options?: {
    origin?: string;
    fetch?: typeof fetch;
}): Promise<FliskTokens | null>;
/** Ends the connection on the server, so the tokens stop working everywhere. False when the server did not confirm it. */
export declare function endSignIn(tokens: FliskTokens, options?: {
    origin?: string;
    fetch?: typeof fetch;
}): Promise<boolean>;
