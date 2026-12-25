/** The person approves here. Not taken from the server's answer, because it is opened in their browser. */
export declare const APPROVE_URL = "https://account.flisk.si/waiting";
export interface Deployment {
    id: string;
    url: string;
}
export interface ShipDeployOptions {
    repository: string;
    accessToken: string;
    onApprovalNeeded: (url: string) => Promise<void>;
    onStarted: () => void;
    origin?: string;
    fetch?: typeof fetch;
    wait?: (milliseconds: number) => Promise<void>;
}
export declare function deployWithShip(options: ShipDeployOptions): Promise<Deployment>;
