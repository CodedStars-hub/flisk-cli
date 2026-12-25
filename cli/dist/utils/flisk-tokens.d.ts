export interface FliskTokens {
    accessToken: string;
    refreshToken: string;
    /** Milliseconds since 1970 after which the access token no longer works. */
    expiresAt: number;
    clientId: string;
    /** The person's GitHub name, when the server sent it. */
    login?: string;
}
export interface ProgramResult {
    /** Null when the program was stopped, for example because it took too long. */
    exitCode: number | null;
    stdout: string;
    stderr: string;
}
/** Runs a program with this stdin. Resolves with null when the program is missing. */
export type RunProgram = (command: string, args: string[], input?: string) => Promise<ProgramResult | null>;
export interface TokenStoreOptions {
    platform?: NodeJS.Platform;
    home?: string;
    run?: RunProgram;
}
export interface TokenStore {
    /** Saves the tokens and says where they went. */
    save: (tokens: FliskTokens) => Promise<"keychain" | "file">;
    /** Null when nobody is signed in. Throws when the keychain could not be read, which is not the same. */
    load: () => Promise<FliskTokens | null>;
    /** Throws when the tokens may still be there. */
    clear: () => Promise<void>;
}
export declare function createTokenStore(options?: TokenStoreOptions): TokenStore;
