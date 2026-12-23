// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";
import type { CheckResult } from "../../types/index.js";
import { CONTAINER_RUNTIME_CHECK } from "../constants.js";
import { formatFixFirst, rankDoctorFixes } from "../doctor-fix-first.js";
import { createDoctorReport } from "../doctor-report.js";

const fail = (name: string, extra: Partial<CheckResult> = {}): CheckResult => ({
  name,
  didPass: false,
  message: `${name} failed`,
  ...extra,
});
const diskWarning = fail("Disk Space", { isWarning: true });
const ports = fail("Host Ports", {
  message: "Ports Flisk needs are taken:\n    5432 (Postgres) is used by a program",
});
const runtime = fail(CONTAINER_RUNTIME_CHECK);

describe("rankDoctorFixes", () => {
  it("puts a stopped Docker daemon before port conflicts before disk-space warnings", () => {
    const fixes = rankDoctorFixes([diskWarning, ports, runtime], "darwin");
    expect(fixes.map((fix) => [fix.rank, fix.checkId])).toEqual([
      [1, "container-runtime"],
      [2, "host-ports"],
      [3, "disk-space"],
    ]);
    expect(fixes[0]?.command).toBe("open -a Docker");
    expect(fixes[1]?.command).toBe("lsof -nP -iTCP:5432 -sTCP:LISTEN");
  });

  it("ranks a hard disk failure above a project-level failure but below the daemon", () => {
    const fixes = rankDoctorFixes([fail("Master Configs"), fail("Disk Space"), runtime], "linux");
    expect(fixes.map((fix) => fix.checkId)).toEqual([
      "container-runtime",
      "disk-space",
      "master-configs",
    ]);
  });

  it("uses a command valid for the platform", () => {
    expect(rankDoctorFixes([runtime], "linux")[0]?.command).toBe("sudo systemctl start docker");
    expect(rankDoctorFixes([ports], "linux")[0]?.command).toBe("ss -ltnp 'sport = :5432'");
    expect(rankDoctorFixes([runtime], "win32")).toEqual([]);
  });

  it("points Windows port conflicts at netstat", () => {
    expect(rankDoctorFixes([ports], "win32")[0]?.command).toBe(
      'netstat -ano | findstr /c:":5432 "',
    );
  });

  it("skips passing, skipped and command-less checks", () => {
    const fixes = rankDoctorFixes(
      [
        { name: "Bun", didPass: true, message: "ok" },
        fail("Tilt CLI", { isSkipped: true }),
        fail("Resource Discovery"),
      ],
      "darwin",
    );
    expect(fixes).toEqual([]);
  });

  it("shows the pinned install command, not flisk upgrade, for a pinnedFliskVersion mismatch (#1110)", () => {
    const pinMismatch = fail("Flisk version", {
      message: "flisk 1.4.86 does not match pinnedFliskVersion 1.4.80 in .flisk/project.json",
      fix: [
        "Run: npm install -g @flisk-sh/flisk@1.4.80",
        "To move the pin deliberately, edit pinnedFliskVersion in .flisk/project.json.",
      ].join("\n"),
    });
    expect(rankDoctorFixes([pinMismatch], "darwin")[0]?.command).toBe(
      "npm install -g @flisk-sh/flisk@1.4.80",
    );
  });

  it("keeps flisk upgrade for a plain outdated CLI and omits a malformed pin (#1110)", () => {
    const tooOld = fail("Flisk version", {
      message: "flisk 1.4.80 is older than the 1.4.86 this project requires (minFliskVersion)",
      fix: "Run: flisk upgrade",
    });
    expect(rankDoctorFixes([tooOld], "darwin")[0]?.command).toBe("flisk upgrade");
    const malformedPin = fail("Flisk version", {
      message: '.flisk/project.json pinnedFliskVersion "latest" is not a version like "1.3.80"',
      fix: 'Set pinnedFliskVersion to MAJOR.MINOR.PATCH (for example "1.3.80").',
    });
    expect(rankDoctorFixes([malformedPin], "darwin")).toEqual([]);
  });

  it("prints one command per line", () => {
    const lines = formatFixFirst(rankDoctorFixes([diskWarning, runtime], "darwin"));
    expect(lines).toEqual([
      "  1. Container Runtime",
      "     open -a Docker",
      "  2. Disk Space",
      "     docker builder prune -f",
    ]);
    // The headline fix on a working stack must not delete its images (`docker system prune -af` did).
    expect(lines.join("\n")).not.toContain("system prune");
  });
});

describe("doctor report fixFirst", () => {
  it("adds ranked fixes to the JSON data only when there are some", () => {
    expect(
      createDoctorReport([{ name: "Bun", didPass: true, message: "ok" }], true).data,
    ).not.toHaveProperty("fixFirst");
    const report = createDoctorReport([diskWarning, runtime], true);
    const expected = process.platform === "win32" ? undefined : ["container-runtime", "disk-space"];
    expect(report.data.fixFirst?.map((fix) => fix.checkId)).toEqual(expected);
  });

  it("ranks failing Local service dependencies and Service commands ahead of Flisk installs warning (#714)", () => {
    const installsWarn = {
      name: "Flisk installs",
      didPass: false,
      isWarning: true,
      message: "2 installs",
    };
    const localDepsFail = {
      name: "Local service dependencies",
      didPass: false,
      message: "missing node_modules",
      fix: "cd api && bun install",
    };
    const serviceCmdsFail = {
      name: "Service commands",
      didPass: false,
      message: "vite not installed",
      fix: "cd web && bun install",
    };
    const fixes = rankDoctorFixes([installsWarn, serviceCmdsFail, localDepsFail], "darwin");
    expect(fixes.map((f) => f.check)).toEqual([
      "Local service dependencies",
      "Service commands",
      "Flisk installs",
    ]);
    expect(fixes[0]?.command).toBe("cd api && bun install");
  });
});
