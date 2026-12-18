// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";
import { removeStaleProjectImages } from "../stale-projects.js";

const record = (name: string, root: string) => ({
  name,
  roots: [root],
  stacks: ["shop"],
  updatedAt: "2026-12-17T00:00:00.000Z",
});

const IMAGES = [
  "gone_shop_api:latest",
  "gone_shop_api:tilt-abc",
  "gone-l4-backend-node:latest",
  "kept_shop_api:latest",
  "flisk-wake-gateway:1-abc",
  "postgres:16",
].join("\n");

function fakeDocker(refused: string[] = []) {
  const calls: string[][] = [];
  const docker = (args: string[]) => {
    calls.push(args);
    if (args[0] === "images") return IMAGES;
    if (args.some((arg) => refused.includes(arg))) throw new Error("image is being used");
    return "";
  };
  return { calls, docker };
}

const records = [record("gone", "/gone"), record("kept", "/kept")];
const holds = (root: string) => root === "/kept";

describe("removeStaleProjectImages", () => {
  it("removes only the images of projects whose folders are gone, and nothing else", () => {
    const { calls, docker } = fakeDocker();
    const removed = removeStaleProjectImages({ docker, records, holds });
    expect(removed.sort()).toEqual([
      "gone-l4-backend-node:latest",
      "gone_shop_api:latest",
      "gone_shop_api:tilt-abc",
    ]);
    expect(calls.map((c) => c.slice(0, 2).join(" "))).toEqual(["images --format", "image rm"]);
  });

  it("keeps an image a container still uses", () => {
    const { docker } = fakeDocker(["gone_shop_api:tilt-abc"]);
    const removed = removeStaleProjectImages({ docker, records, holds });
    expect(removed).not.toContain("gone_shop_api:tilt-abc");
    expect(removed).toContain("gone_shop_api:latest");
  });

  it("makes no Docker call when every project folder is still there", () => {
    const { calls, docker } = fakeDocker();
    expect(removeStaleProjectImages({ docker, records, holds: () => true })).toEqual([]);
    expect(calls).toEqual([]);
  });
});
