// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkNodeVersion, NODE_FLOOR_LABEL, nodeTooOld } from "../node-floor.js";

const read = (path: string) =>
  readFileSync(new URL(`../../../../${path}`, import.meta.url), "utf8");

describe("the oldest supported Node.js", () => {
  it.each([
    ["18.20.0", true],
    ["20.8.1", true],
    ["20.9.0", false],
    ["20.20.2", false],
    ["22.0.0", false],
    ["24.0.0", false],
    ["not-a-version", true],
  ])("nodeTooOld(%s) is %s", (version, expected) => {
    expect(nodeTooOld(version)).toBe(expected);
  });

  it("is the same in both package.json files and in the launcher", () => {
    for (const file of ["package.json", "cli/package.json"]) {
      expect(JSON.parse(read(file)).engines.node, file).toBe(`>=${NODE_FLOOR_LABEL}.0`);
    }
    expect(read("cli/bin/flisk.js")).toContain(
      `isBundled ? [${NODE_FLOOR_LABEL.replace(".", ", ")}] : [22, 12]`,
    );
  });
});

describe("checkNodeVersion", () => {
  it("passes on a maintained line", () => {
    expect(checkNodeVersion({ version: "22.0.0" })).toMatchObject({ didPass: true });
  });

  it("warns on Node 20 without failing readiness, and fails under --strict", () => {
    const result = checkNodeVersion({ version: "20.9.0" });
    expect(result).toMatchObject({ name: "Node.js", didPass: false, isWarning: true });
    expect(result.message).toContain("no longer gets security fixes");
    expect(result.fix).toContain("Node.js 22 or newer");
    expect(checkNodeVersion({ version: "20.9.0", strict: true }).isWarning).toBeUndefined();
  });
});

describe("node20-compat-init", () => {
  const native = Object.getOwnPropertyDescriptor(Promise, "withResolvers");
  afterEach(() => {
    if (native) Object.defineProperty(Promise, "withResolvers", native);
    vi.resetModules();
  });

  it("adds Promise.withResolvers where it is missing", async () => {
    Reflect.deleteProperty(Promise, "withResolvers");
    await import("../node20-compat-init.js");
    type Resolvers = {
      promise: Promise<unknown>;
      resolve(v: unknown): void;
      reject(e: unknown): void;
    };
    const make = () => (Promise as unknown as { withResolvers(): Resolvers }).withResolvers();
    const ok = make();
    ok.resolve(1);
    await expect(ok.promise).resolves.toBe(1);
    const bad = make();
    bad.reject(new Error("no"));
    await expect(bad.promise).rejects.toThrow("no");
  });

  it("leaves a native Promise.withResolvers alone", async () => {
    const own = () => undefined;
    Object.defineProperty(Promise, "withResolvers", {
      value: own,
      configurable: true,
      writable: true,
    });
    await import("../node20-compat-init.js");
    expect(Reflect.get(Promise, "withResolvers")).toBe(own);
  });
});
