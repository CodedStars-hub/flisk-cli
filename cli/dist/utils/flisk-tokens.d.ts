export interface FliskTokens {
    accessToken: string;
    refreshToken: string;
    /** Milliseconds since 1970 after which the access token no longer works. */
    expiresAt: number;
    clientId: string;
    /** The person's GitHub name, when the server sent it. */
    login?: string;
}
/** Runs a program with this stdin. Resolves with its stdout, or null when it is missing, failed or took too long. */
export type RunProgram = (command: string, args: string[], input?: string) => Promise<string | null>;
export interface TokenStoreOptions {
    platform?: NodeJS.Platform;
    home?: string;
    run?: RunProgram;
}
export interface TokenStore {
    /** Saves the tokens and says where they went. */
    save: (tokens: FliskTokens) => Promise<"keychain" | "file">;
    load: () => Promise<FliskTokens | null>;
    clear: () => Promise<void>;
}
export declare function createTokenStore(options?: TokenStoreOptions): TokenStore;
