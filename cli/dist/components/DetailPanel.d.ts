import type React from "react";
import type { DetailPanelProps } from "../types/index.js";
/** Branch glyph before each stack resource row in ASCII or Unicode mode. */
export declare function treeBranch(ascii: boolean, isLast: boolean): string;
/** Fit a detail panel string within `maxWidth` columns using ASCII `...` or Unicode `…`. */
export declare function fitDetailText(text: string, maxWidth: number, ascii: boolean): string;
/** Format the decorated panel heading so the frame stays on a single line within `innerWidth`. */
export declare function formatDetailTitle(name: string, innerWidth: number, ascii: boolean): string;
export declare const DetailPanel: React.FC<DetailPanelProps>;
