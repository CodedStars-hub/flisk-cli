// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { Command } from "commander";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createShipCommand,
  parseGitHubRemote,
  planShip,
  readPublicRepository,
  type ShipDependencies,
} from "../ship.js";

const HERE = "a".repeat(40);
const OTHER = "b".repeat(40);
const refs = (commit: string) =>
  `001e# service=git-upload-pack\n0000015b${commit} HEAD\0multi_ack symref=HEAD:refs/heads/main\n003d${commit} refs/heads/main\n0000`;

interface World {
  remote?: string | null;
  changes?: string;
  github?: () => Response;
  ship?: () => Response;
  isRepository?: boolean;
}

function fakes(world: World = {}) {
  const requests: { url: string; init: RequestInit | undefined }[] = [];
  const git: ShipDependencies["git"] = async (args) => {
    if (world.isRepository === false) throw new Error("fatal: not a git repository");
    if (args[0] === "remote") {
      if (world.remote === null) throw new Error("error: No such remote 'origin'");
      return world.remote ?? "git@github.com:octo/shop.git";
    }
    if (args[0] === "status") return world.changes ?? "";
    return args.includes("HEAD") ? HERE : ".git";
  };
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    requests.push({ url, init });
    return url.startsWith("https://github.com/")
      ? (world.github ?? (() => new Response(refs(HERE))))()
      : (world.ship ?? (() => new Response("<svg/>")))();
  }) as typeof fetch;
  const open = vi.fn(async () => true);
  return { git, fetch: fetchFn, open, requests };
}

async function run(dependencies: ShipDependencies, args: string[] = []): Promise<string> {
  const printed: string[] = [];
  vi.spyOn(console, "log").mockImplementation((...parts: unknown[]) => {
    printed.push(parts.join(" "));
  });
  const program = new Command().exitOverride();
  program.addCommand(createShipCommand(dependencies));
  await program.parseAsync(["ship", ...args], { from: "user" });
  return printed.join("\n");
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("parseGitHubRemote", () => {
  it.each([
    "https://github.com/octo/shop",
    "https://github.com/octo/shop.git",
    "https://github.com/octo/shop/",
    "https://user:token@github.com/octo/shop.git",
    "git@github.com:octo/shop.git",
    "ssh://git@github.com/octo/shop.git",
    "ssh://git@github.com:22/octo/shop.git",
  ])("reads %s", (remote) => {
    expect(parseGitHubRemote(remote)).toBe("octo/shop");
  });

  it.each([
    "https://gitlab.com/octo/shop.git",
    "https://github.com.evil.test/octo/shop",
    "https://evil.test/github.com/octo/shop",
    "git@notgithub.com:octo/shop.git",
    "https://github.com/octo",
    "https://github.com/octo/shop/tree/main",
    "https://github.com/octo/shop&target=x",
    "/srv/git/shop.git",
  ])("refuses %s", (remote) => {
    expect(parseGitHubRemote(remote)).toBeNull();
  });
});

describe("readPublicRepository", () => {
  const read = (response: () => Response) =>
    readPublicRepository("octo/shop", fakes({ github: response }).fetch);

  it("returns the commit of the default branch", async () => {
    expect(await read(() => new Response(refs(OTHER)))).toEqual({
      status: "public",
      commit: OTHER,
    });
  });

  it("reads a commit that arrives in several chunks, and stops there", async () => {
    let pulls = 0;
    const text = refs(OTHER);
    const parts = [text.slice(0, 50), text.slice(50, 90), text.slice(90)];
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          controller.enqueue(new TextEncoder().encode(parts[pulls] ?? "more refs"));
          pulls += 1;
        },
      },
      { highWaterMark: 0 },
    );
    expect(await read(() => new Response(body))).toEqual({ status: "public", commit: OTHER });
    expect(pulls).toBeLessThanOrEqual(3);
  });

  it.each([401, 403, 404])("treats HTTP %i as not public", async (status) => {
    expect(await read(() => new Response("", { status }))).toEqual({ status: "not-public" });
  });

  it("knows an empty repository", async () => {
    const empty = `0000${"0".repeat(40)} capabilities^{}\0multi_ack\n0000`;
    expect(await read(() => new Response(empty))).toEqual({ status: "empty" });
  });

  it("is unknown when GitHub fails or cannot be reached", async () => {
    expect(await read(() => new Response("", { status: 500 }))).toEqual({ status: "unknown" });
    expect(
      await read(() => {
        throw new TypeError("fetch failed");
      }),
    ).toEqual({ status: "unknown" });
  });
});

describe("planShip", () => {
  it("has no warnings when everything is on GitHub", async () => {
    expect(await planShip(fakes())).toEqual({
      repository: "octo/shop",
      url: "https://ship.flisk.si/?repo=octo/shop",
      warnings: [],
    });
  });

  it("sends no credentials, even when the remote URL holds a token", async () => {
    const world = fakes({ remote: "https://user:s3cret@github.com/octo/shop.git" });
    const plan = await planShip(world);
    expect(world.requests).toHaveLength(2);
    for (const { url, init } of world.requests) {
      expect(url).not.toContain("s3cret");
      expect(init?.headers).toBeUndefined();
    }
    expect(JSON.stringify(plan)).not.toContain("s3cret");
  });

  it("warns about another commit and about uncommitted changes", async () => {
    const plan = await planShip(
      fakes({ github: () => new Response(refs(OTHER)), changes: " M app.ts" }),
    );
    expect(plan.warnings).toHaveLength(2);
    expect(plan.warnings[0]).toContain("not the latest one");
    expect(plan.warnings[1]).toContain("not committed");
  });

  it("only warns when GitHub cannot be asked", async () => {
    const plan = await planShip(fakes({ github: () => new Response("", { status: 503 }) }));
    expect(plan.warnings).toEqual([expect.stringContaining("Could not ask GitHub")]);
  });

  it.each<[string, World]>([
    ["NOT_A_GIT_REPOSITORY", { isRepository: false }],
    ["NO_GITHUB_REMOTE", { remote: null }],
    ["NO_GITHUB_REMOTE", { remote: "https://x:s3cret@gitlab.com/octo/shop.git" }],
    ["REPOSITORY_NOT_PUBLIC", { github: () => new Response("", { status: 401 }) }],
    ["SHIP_BUSY", { ship: () => new Response("error code: 1027", { status: 429 }) }],
  ])("stops with %s", async (code, world) => {
    const failure = await planShip(fakes(world)).catch((error: unknown) => error);
    expect(failure).toMatchObject({ code });
    expect(String(failure)).not.toContain("s3cret");
  });

  it("goes on when Ship cannot be reached, so the browser can show why", async () => {
    const plan = await planShip(
      fakes({
        ship: () => {
          throw new TypeError("fetch failed");
        },
      }),
    );
    expect(plan.warnings).toEqual([]);
  });
});

describe("flisk ship", () => {
  it("opens Ship with the repository filled in", async () => {
    const world = fakes();
    const output = await run(world);
    expect(world.open).toHaveBeenCalledExactlyOnceWith("https://ship.flisk.si/?repo=octo/shop");
    expect(output).toContain("press Deploy");
  });

  it("prints the address and opens nothing with --no-open", async () => {
    const world = fakes();
    expect(await run(world, ["--no-open"])).toContain("https://ship.flisk.si/?repo=octo/shop");
    expect(world.open).not.toHaveBeenCalled();
  });

  it("says so when no browser opens", async () => {
    const world = { ...fakes(), open: async () => false };
    expect(await run(world)).toContain("Could not open a browser");
  });

  it("prints one envelope and opens nothing with --json", async () => {
    const world = fakes();
    const written: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      written.push(String(chunk));
      return true;
    });
    await run(world, ["--json"]);
    expect(JSON.parse(written.join(""))).toMatchObject({
      data: { repository: "octo/shop", url: "https://ship.flisk.si/?repo=octo/shop", warnings: [] },
    });
    expect(world.open).not.toHaveBeenCalled();
  });
});
