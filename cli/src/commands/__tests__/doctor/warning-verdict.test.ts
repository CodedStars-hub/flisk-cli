// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT

import { stripVTControlCharacters } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CheckResult } from "../../../types/index.js";
import { DISK_CLEANUP_FIX } from "../../../utils/doctor-host.js";
import { renderDoctorOutput } from "../../../utils/doctor-render.js";
import { doctorVerdictLine, getDoctorOutcomeMessage } from "../../../utils/doctor-runner.js";

// A low-disk warning as checkDiskSpace returns it: not blocking, but with a cleanup command.
const diskWarning: CheckResult = {
  name: "Disk Space",
  didPass: false,
  isWarning: true,
  message: "12.4 GiB free on /: below 15 GiB; image builds fail below 5 GiB",
  fix: DISK_CLEANUP_FIX,
};
const passing: CheckResult = { name: "Host Ports", didPass: true, message: "OK" };
// A blocking failure whose Fix first command comes from the check itself, so it is listed on every platform.
// (Container Runtime has no command on Windows or WSL, so it cannot pin the section there.)
const serviceCommands: CheckResult = {
  name: "Service commands",
  didPass: false,
  message: "web: vite is not installed",
  fix: "cd services/web && npm install",
};

const strip = (text: string) => stripVTControlCharacters(text);

function render(results: CheckResult[], options: { all?: boolean } = {}): string[] {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  renderDoctorOutput(results, [], false, options);
  return log.mock.calls.map((call) => strip(String(call[0] ?? "")));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("doctor with only warnings (#126)", () => {
  it.each([{}, { all: true }])(
    "prints no Fix first section, and lists the warning's command (%o)",
    (options) => {
      const lines = render([passing, diskWarning], options);

      expect(lines).not.toContain("Fix first");
      expect(lines).toContain("Warnings");
      const warnings = lines.slice(lines.indexOf("Warnings"));
      expect(warnings.some((line) => line.includes("Disk Space"))).toBe(true);
    },
  );

  it("keeps Fix first for blocking failures only, and moves warnings to their own list", () => {
    const lines = render([serviceCommands, passing, diskWarning]);

    const fixFirst = lines.indexOf("Fix first");
    const warnings = lines.indexOf("Warnings");
    expect(fixFirst).toBeGreaterThanOrEqual(0);
    expect(warnings).toBeGreaterThan(fixFirst);
    const fixFirstSection = lines.slice(fixFirst, warnings);
    expect(fixFirstSection.some((line) => line.includes("Service commands"))).toBe(true);
    expect(fixFirstSection.some((line) => line.includes("Disk Space"))).toBe(false);
  });

  it("says how many warnings a passing run had", () => {
    expect(getDoctorOutcomeMessage(true, true, 1)).toBe(
      "Doctor passed with 1 warning. Next: flisk up",
    );
    expect(getDoctorOutcomeMessage(false, true, 2)).toBe(
      "Doctor passed with 2 warnings. Next: flisk project example",
    );
    expect(getDoctorOutcomeMessage(true, true, 0)).toBe("Doctor passed. Next: flisk up");
    expect(getDoctorOutcomeMessage(true, false, 3)).toBe(
      "Doctor failed. Fix the items above, then run: flisk doctor",
    );
  });

  it("marks a pass with warnings with ⚠, neither ✓ nor ✗", () => {
    expect(strip(doctorVerdictLine(false, true, 1))).toBe(
      "⚠ Doctor passed with 1 warning. Next: flisk project example",
    );
    expect(strip(doctorVerdictLine(false, true, 0))).toBe(
      "✓ Doctor passed. Next: flisk project example",
    );
    expect(strip(doctorVerdictLine(false, false, 1))).toMatch(/^✗ Doctor failed/);
  });
});
