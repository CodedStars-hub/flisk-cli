/** Prepends a stub for each named program to PATH. Returns the function that puts PATH back and removes them. */
export declare function installFakePrograms(programs: readonly string[]): () => void;
