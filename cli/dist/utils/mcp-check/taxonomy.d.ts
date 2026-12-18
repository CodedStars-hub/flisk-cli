/**
 * Whether a failed fetch is a refused connection to a loopback host: the operating system has said that nothing listens
 * there, so a retry would get the same answer (#3887). Bun puts the code on the error, Node on its cause.
 */
export declare function isFinalNetworkError(target: string, error: unknown): boolean;
/**
 * Whether a failed fetch ran into the request timeout. `AbortSignal.timeout` rejects with a DOMException named
 * TimeoutError; Node wraps it in some paths, so the cause is read too. A server that did not answer within the timeout
 * is not retried: the retry would wait the whole timeout again (#888).
 */
export declare function isTimeoutError(error: unknown): boolean;
