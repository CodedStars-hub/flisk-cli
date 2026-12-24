// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { execFile } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dockerPortHolder } from "../docker-startup-error.js";

vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  execFile: vi.fn(),
}));

/** Makes the mocked `docker ps` finish with this error and output. */
function dockerAnswers(error: Error | null, stdout: string): void {
  vi.mocked(execFile).mockImplementation(((...args: unknown[]) => {
    (args.at(-1) as (error: Error | null, stdout: string) => void)(error, stdout);
  }) as unknown as typeof execFile);
}

describe("dockerPortHolder", () => {
  afterEach(() => vi.mocked(execFile).mockReset());

  it("names the first container publishing the port and its project folder", async () => {
    dockerAnswers(null, "shop-db\t/work/shop\r\nother\t/work/other\n");
    await expect(dockerPortHolder({})(5432)).resolves.toEqual({
      container: "shop-db",
      projectRoot: "/work/shop",
    });
    expect(vi.mocked(execFile).mock.calls[0]?.[1]).toContain("publish=5432");
  });

  it("leaves out the project folder for a container Flisk did not start", async () => {
    dockerAnswers(null, "postgres\t\n");
    await expect(dockerPortHolder({})(5432)).resolves.toStrictEqual({ container: "postgres" });
  });

  it("answers null when no container publishes the port", async () => {
    dockerAnswers(null, "");
    await expect(dockerPortHolder({})(5432)).resolves.toBeNull();
  });

  it("answers null when Docker cannot be asked", async () => {
    dockerAnswers(new Error("docker: not found"), "");
    await expect(dockerPortHolder({})(5432)).resolves.toBeNull();
  });
});
