import type React from "react";
import type { TabBarProps } from "../types/index.js";
import { TABS } from "../utils/ui-keymap.js";
export { TABS };
export type TabBarLayoutMode = "wide" | "standard" | "compact" | "narrow" | "minimal-all" | "minimal-active";
export interface TabBarLayout {
    mode: TabBarLayoutMode;
    availableWidth: number;
    ruleWidth: number;
    outerPaddingX: number;
    innerPaddingX: number;
    showDividers: boolean;
}
/**
 * Compute responsive layout parameters for {@link TabBar}.
 * Preserves legacy fixed-width behavior when `terminalWidth` is omitted, and
 * degrades cleanly below 52 columns so tabs never collide or wrap vertically.
 */
export declare function computeTabBarLayout(terminalWidth: number | undefined, compact: boolean): TabBarLayout;
export declare const TabBar: React.FC<TabBarProps>;
