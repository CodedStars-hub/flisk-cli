import type React from "react";
import type { ResourceTableProps } from "../types/index.js";
export type ResourceTableMode = "wide" | "narrow" | "compact" | "minimal";
export interface ResourceTableLayout {
    mode: ResourceTableMode;
    maxWidth: number;
    contentWidth: number;
    paddingX: number;
    showBorder: boolean;
    showStack: boolean;
    showType: boolean;
    showStatus: boolean;
    showCreated: boolean;
    nameWidth: number;
    stackWidth: number;
    typeWidth: number;
    statusWidth: number;
    createdWidth: number;
}
/**
 * Compute responsive column widths for `ResourceTable` so every visible column
 * stays strictly positive (`>= 1`) and every rendered line fits within `maxWidth`.
 */
export declare function computeResourceTableLayout(maxWidth: number, hasBorder?: boolean): ResourceTableLayout;
export declare const ResourceTable: React.FC<ResourceTableProps>;
