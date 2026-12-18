// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { renderToString } from "ink";
import { describe, expect, it } from "vitest";
import type { FileNode } from "../../types/index.js";
import { expandMarker, FileTree, findAncestorDirectoryPaths } from "../FileTree.js";
import { createTUITheme, TUIThemeContext } from "../ui-theme.js";

const nodes: FileNode[] = [
  {
    name: "orders-api",
    path: "orders-api",
    type: "directory",
    children: [
      {
        name: "Dockerfile",
        path: "orders-api/Dockerfile",
        type: "file",
        fileType: "docker",
        size: 1024,
      },
      {
        name: "Tiltfile",
        path: "orders-api/Tiltfile",
        type: "file",
        fileType: "tilt",
      },
      {
        name: "schema.prisma",
        path: "orders-api/prisma/schema.prisma",
        type: "file",
        fileType: "prisma",
        size: 256,
      },
    ],
  },
  {
    name: "service.json",
    path: "service.json",
    type: "file",
    fileType: "config",
    size: 512,
  },
];

function renderTree(selectedPath?: string): string {
  return renderToString(<FileTree nodes={nodes} selectedPath={selectedPath} />);
}

describe("FileTree", () => {
  it("renders root nodes and leaves nested files collapsed", () => {
    const output = renderTree();

    expect(output).toContain("orders-api");
    expect(output).toContain("service.json");
    expect(output).not.toContain("Dockerfile");
    expect(output).not.toContain("schema.prisma");
  });

  it("renders file metadata when a selected path is supplied", () => {
    const output = renderTree("service.json");

    expect(output).toContain("service.json");
    expect(output).toContain("512 B");
  });

  it("renders a 0-byte file with (0 B) instead of crashing Ink", () => {
    const emptyFileNodes: FileNode[] = [
      {
        name: "empty.env",
        path: "empty.env",
        type: "file",
        fileType: "config",
        size: 0,
      },
      {
        name: "Tiltfile",
        path: "Tiltfile",
        type: "file",
        fileType: "tilt",
      },
    ];

    const output = renderToString(<FileTree nodes={emptyFileNodes} />);

    expect(output).toContain("empty.env");
    expect(output).toContain("(0 B)");
    expect(output).toContain("Tiltfile");
    expect(output).not.toMatch(/Tiltfile\s+\(/);
  });

  it("expands all directories when defaultExpanded is true", () => {
    const asciiTheme = createTUITheme(false, { NO_COLOR: "1" });
    const output = renderToString(
      <TUIThemeContext.Provider value={asciiTheme}>
        <FileTree nodes={nodes} defaultExpanded />
      </TUIThemeContext.Provider>,
    );

    expect(output).toContain("[-] orders-api");
    expect(output).toContain("[D] Dockerfile");
    expect(output).toContain("(1.0 KB)");
    expect(output).toContain("[T] Tiltfile");
    expect(output).toContain("[P] schema.prisma");
    expect(output).toContain("(256 B)");
    expect(output).toContain("[C] service.json");
  });

  it("auto-expands ancestor directories of a nested selectedPath while keeping siblings collapsed", () => {
    const nestedNodes: FileNode[] = [
      {
        name: "orders-api",
        path: "orders-api",
        type: "directory",
        children: [
          {
            name: "prisma",
            path: "orders-api/prisma",
            type: "directory",
            children: [
              {
                name: "schema.prisma",
                path: "orders-api/prisma/schema.prisma",
                type: "file",
                fileType: "prisma",
                size: 256,
              },
            ],
          },
          {
            name: "Dockerfile",
            path: "orders-api/Dockerfile",
            type: "file",
            fileType: "docker",
            size: 1024,
          },
        ],
      },
      {
        name: "billing-api",
        path: "billing-api",
        type: "directory",
        children: [
          {
            name: "Tiltfile",
            path: "billing-api/Tiltfile",
            type: "file",
            fileType: "tilt",
          },
        ],
      },
    ];
    const asciiTheme = createTUITheme(false, { NO_COLOR: "1" });
    const output = renderToString(
      <TUIThemeContext.Provider value={asciiTheme}>
        <FileTree nodes={nestedNodes} selectedPath="orders-api/prisma/schema.prisma" />
      </TUIThemeContext.Provider>,
    );

    expect(output).toContain("[-] orders-api");
    expect(output).toContain("[-] prisma");
    expect(output).toContain("[P] schema.prisma");
    expect(output).toContain("[D] Dockerfile");
    expect(output).toContain("[+] billing-api");
    expect(output).not.toContain("Tiltfile");
  });

  it("does not expand a directory when selectedPath targets the directory itself or an unknown path", () => {
    const selectedDir = renderTree("orders-api");
    expect(selectedDir).toContain("orders-api");
    expect(selectedDir).not.toContain("Dockerfile");

    const unknownTarget = renderTree("missing/file.txt");
    expect(unknownTarget).toContain("orders-api");
    expect(unknownTarget).not.toContain("Dockerfile");
  });
});

describe("findAncestorDirectoryPaths", () => {
  it("returns empty set when targetPath is undefined or not nested", () => {
    expect(findAncestorDirectoryPaths(nodes, undefined)).toEqual(new Set());
    expect(findAncestorDirectoryPaths(nodes, "service.json")).toEqual(new Set());
    expect(findAncestorDirectoryPaths(nodes, "orders-api")).toEqual(new Set());
  });

  it("returns all enclosing directories for a nested targetPath", () => {
    expect(findAncestorDirectoryPaths(nodes, "orders-api/Dockerfile")).toEqual(
      new Set(["orders-api"]),
    );
  });
});

describe("expandMarker", () => {
  it("uses arrows in unicode mode and brackets in ascii mode", () => {
    expect(expandMarker(false, false)).toBe("▶");
    expect(expandMarker(false, true)).toBe("▼");
    expect(expandMarker(true, false)).toBe("[+]");
    expect(expandMarker(true, true)).toBe("[-]");
  });
});
