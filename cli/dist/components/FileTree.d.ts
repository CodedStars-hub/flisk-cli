import type React from "react";
import type { FileNode, FileTreeProps } from "../types/index.js";
/** Directory expand/collapse glyph in ASCII or Unicode mode. */
export declare function expandMarker(ascii: boolean, isExpanded: boolean): string;
/** Return the set of ancestor directory paths that must be expanded to reveal `targetPath`. */
export declare function findAncestorDirectoryPaths(nodes: readonly FileNode[], targetPath: string | undefined): Set<string>;
export declare const FileTree: React.FC<FileTreeProps>;
