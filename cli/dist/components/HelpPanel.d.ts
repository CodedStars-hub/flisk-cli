import type React from "react";
import type { HelpPanelProps } from "../types/index.js";
export interface HelpPanelLayout {
    boxWidth: number;
    showBorder: boolean;
    paddingX: number;
    innerWidth: number;
    inlineHeader: boolean;
}
/**
 * Compute responsive box dimensions and header layout for {@link HelpPanel}.
 * Clamps width to `[1, 64]` (defaulting to `64` when omitted or non-finite) and
 * degrades borders, horizontal padding, and header stacking on narrow terminals.
 */
export declare function computeHelpPanelLayout(maxWidth: number | undefined, hasBorder: boolean): HelpPanelLayout;
export declare const HelpPanel: React.FC<HelpPanelProps>;
