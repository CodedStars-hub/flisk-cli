// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
// Puts stub executables first on PATH, so a successful scaffold test does not depend on the runner
// having the programs the generated project needs installed. `flisk create` now stops before
// claiming the folder when one is missing (#1114), and a hosted runner has no uvicorn or
// rattle-build. The stubs are never run by scaffolding, which only checks they are on PATH; the
// missing-program cases stay isolated in create-missing-program.test.ts, which mocks that check.
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
/** Prepends a stub for each named program to PATH. Returns the function that puts PATH back and removes them. */
export function installFakePrograms(programs) {
    const dir = mkdtempSync(join(tmpdir(), "flisk-fake-programs-"));
    for (const program of programs) {
        const file = join(dir, program);
        writeFileSync(file, "#!/bin/sh\nexit 0\n");
        chmodSync(file, 0o755);
    }
    const previous = process.env.PATH;
    process.env.PATH = previous ? `${dir}${delimiter}${previous}` : dir;
    return () => {
        if (previous === undefined)
            delete process.env.PATH;
        else
            process.env.PATH = previous;
        rmSync(dir, { recursive: true, force: true });
    };
}
