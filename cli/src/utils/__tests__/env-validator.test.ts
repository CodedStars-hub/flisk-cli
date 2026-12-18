// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as atomicWrite from "../atomic-write.js";
import * as envValidator from "../env-validator.js";

let root = "";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "flisk-env-validator-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const writeEnv = (content: string) => writeFileSync(join(root, ".env"), content);
const readEnv = () => readFileSync(join(root, ".env"), "utf-8");
const envValue = (content: string, name: string) => {
  const prefix = `${name}=`;
  const line = content.split("\n").find((l) => l.startsWith(prefix));
  return line?.slice(prefix.length).replace(/\r$/, "");
};

describe("generated project .env", () => {
  it("generates a random JWT secret per project", () => {
    const first = envValidator.generateEnvFile();
    const second = envValidator.generateEnvFile();
    expect(envValue(first, "JWT_SECRET")).toMatch(/^[0-9a-f]{64}$/);
    expect(envValue(first, "JWT_SECRET")).not.toBe(envValue(second, "JWT_SECRET"));
  });

  it("does not require the paid Verdaccio registry", () => {
    writeEnv("TILT_ENV=dev\nDB_PASSWORD=x\nJWT_SECRET=y\n");
    expect(envValidator.validateEnvFile(root).missing).toEqual([]);
  });

  it("uses the generated DB_PASSWORD in DATABASE_URL, not a shared literal", () => {
    const content = envValidator.generateEnvFile();
    const password = envValue(content, "DB_PASSWORD");
    expect(password).toMatch(/^[0-9a-f]{32}$/);
    const url = envValue(content, "DATABASE_URL");
    expect(url).toBe(`postgresql://postgres:${password}@postgres:5432/app_dev`);
    expect(url).not.toContain(":postgres@");
  });
});

describe("parseEnv Compose-compatible parsing", () => {
  it("matches the issue cases across BOM and CRLF input", () => {
    const content = [
      "\uFEFFA=1 # inline comment",
      "# whole-line comment",
      'B="x y" # c',
      'E="line\\nbreak"',
      'M="he said \\"hi\\""',
      "export H=1",
      "I = 2",
      "J=",
      "K=first",
      "K=second",
      "L=postgres://u:p=ss@h/db",
      "C='a#b'",
      "D=a#b",
      "Q='line\\nbreak'",
      "S='Let\\'s go!'",
    ].join("\r\n");

    expect([...envValidator.parseEnv(content)]).toEqual([
      ["A", "1"],
      ["B", "x y"],
      ["E", "line\nbreak"],
      ["M", 'he said "hi"'],
      ["H", "1"],
      ["I", "2"],
      ["J", ""],
      ["K", "second"],
      ["L", "postgres://u:p=ss@h/db"],
      ["C", "a#b"],
      ["D", "a#b"],
      ["Q", "line\\nbreak"],
      ["S", "Let's go!"],
    ]);
  });

  it("keeps empty values empty when followed by an inline comment", () => {
    expect([...envValidator.parseEnv("N= # c\nVALUE= foo # c\n")]).toEqual([
      ["N", ""],
      ["VALUE", "foo"],
    ]);
  });

  it("skips malformed assignments without dropping valid neighbours", () => {
    const content = [
      "NO_EQUALS",
      "=orphan",
      "1BAD=1",
      "BAD-NAME=2",
      "GOOD=kept",
      "ALSO_GOOD = spaced",
    ].join("\n");

    expect([...envValidator.parseEnv(content)]).toEqual([
      ["GOOD", "kept"],
      ["ALSO_GOOD", "spaced"],
    ]);
  });

  it.each([
    {
      name: "multiline double-quoted value",
      content: 'PRIVATE_KEY="-----BEGIN KEY-----\nAAAA\n-----END KEY-----"\nAFTER=kept\n',
      expected: [
        ["PRIVATE_KEY", "-----BEGIN KEY-----\nAAAA\n-----END KEY-----"],
        ["AFTER", "kept"],
      ],
    },
    {
      name: "multiline single-quoted value with a blank line",
      content: "CERT='line one\n\nline three'\nAFTER=kept\n",
      expected: [
        ["CERT", "line one\n\nline three"],
        ["AFTER", "kept"],
      ],
    },
    {
      name: "hash inside and after values",
      content: "A=\"x # y\" # comment\nB='x # y' # comment\nC=x # comment\nD=x#y\n",
      expected: [
        ["A", "x # y"],
        ["B", "x # y"],
        ["C", "x"],
        ["D", "x#y"],
      ],
    },
    {
      name: "export prefix on a multiline value",
      content: 'export TOKEN="one\ntwo"\n',
      expected: [["TOKEN", "one\ntwo"]],
    },
    {
      name: "tab after the export prefix, and export as part of a name",
      content: "export\tTABBED=1\nexport  SPACED=2\nexportFOO=3\n",
      expected: [
        ["TABBED", "1"],
        ["SPACED", "2"],
        ["exportFOO", "3"],
      ],
    },
    {
      name: "equals signs in values",
      content: 'A="x=y=z"\nB=x=y\n',
      expected: [
        ["A", "x=y=z"],
        ["B", "x=y"],
      ],
    },
    {
      name: "dollar signs stay literal unless escaped in double quotes",
      content: 'A="$HOME and ${HOME}"\nB="cost \\$5"\nC=$HOME\n',
      expected: [
        ["A", "$HOME and ${HOME}"],
        ["B", "cost $5"],
        ["C", "$HOME"],
      ],
    },
    {
      name: "escaped quote does not close a multiline value",
      content: 'A="one \\"still inside\ntwo" # comment\nB=kept\n',
      expected: [
        ["A", 'one "still inside\ntwo'],
        ["B", "kept"],
      ],
    },
    {
      name: "CRLF multiline value",
      content: 'A="one\r\ntwo"\r\nB=kept\r\n',
      expected: [
        ["A", "one\ntwo"],
        ["B", "kept"],
      ],
    },
    {
      name: "trailing whitespace on the first line of a multiline value",
      content: "A=\"first   \nsecond\"\nB='one\t \ntwo'\nAFTER=kept\n",
      expected: [
        ["A", "first   \nsecond"],
        ["B", "one\t \ntwo"],
        ["AFTER", "kept"],
      ],
    },
  ])("parses $name", ({ content, expected }) => {
    expect([...envValidator.parseEnv(content)]).toEqual(expected);
  });

  it("reports an unterminated quoted value with its source and line", () => {
    expect(() =>
      envValidator.parseEnv('A=1\nVALUE="unterminated\nstill open\n', { source: "custom.env" }),
    ).toThrow(/Unterminated quoted value for VALUE in custom\.env at line 2/);
    expect(() => envValidator.parseEnv("VALUE='unterminated")).toThrow(
      /Unterminated quoted value for VALUE in \.env at line 1/,
    );
  });

  it("decodes the specified double-quoted escapes", () => {
    const quote = String.fromCharCode(34);
    const content = [
      "VALUE=",
      quote,
      "line\\nnext\\r\\ttab",
      "\\",
      quote,
      "quote",
      "\\\\",
      "slash",
      "\\$dollar",
      quote,
    ].join("");

    expect(envValidator.parseEnv(content).get("VALUE")).toBe(
      'line\nnext\r\ttab"quote\\slash$dollar',
    );
  });
});

describe("Compose-compatible .env consumers", () => {
  it("does not report a false database password mismatch for an inline comment", () => {
    writeEnv(
      "DB_PASSWORD=abc123 # developer note\nDATABASE_URL=postgresql://postgres:abc123@postgres:5432/app_dev\n",
    );

    expect(envValidator.validateEnvFile(root).warnings).not.toContain(
      "DATABASE_URL carries a different password than DB_PASSWORD; the database container uses DB_PASSWORD",
    );
  });
});

describe("validateEnvFile parsing", () => {
  it("recognises names written with an export prefix", () => {
    writeEnv("export TILT_ENV=dev\nexport DB_PASSWORD=x\nexport JWT_SECRET=y\n");
    expect(envValidator.validateEnvFile(root).missing).toEqual([]);
  });

  it("treats a quoted empty value as empty", () => {
    writeEnv("TILT_ENV=dev\nDB_PASSWORD=\"\"\nJWT_SECRET=''\n");
    const { invalid } = envValidator.validateEnvFile(root);
    expect(invalid).toContain("DB_PASSWORD is set but empty");
    expect(invalid).toContain("JWT_SECRET is set but empty");
  });

  it("warns when DATABASE_URL carries a different password than DB_PASSWORD", () => {
    writeEnv(
      "TILT_ENV=dev\nDB_PASSWORD=abc123\nJWT_SECRET=y\nDATABASE_URL=postgresql://postgres:postgres@postgres:5432/app_dev\n",
    );
    expect(envValidator.validateEnvFile(root).warnings.join("\n")).toMatch(
      /DATABASE_URL.*DB_PASSWORD/,
    );
  });

  it("does not warn when DATABASE_URL references a variable", () => {
    writeEnv(
      "TILT_ENV=dev\nDB_PASSWORD=abc123\nJWT_SECRET=y\nDATABASE_URL=postgresql://postgres:$" +
        "{DB_PASSWORD}@postgres:5432/app_dev\n",
    );
    expect(envValidator.validateEnvFile(root).warnings).toEqual([]);
  });

  it("does not warn when DATABASE_URL carries no password", () => {
    writeEnv(
      "TILT_ENV=dev\nDB_PASSWORD=abc123\nJWT_SECRET=y\nDATABASE_URL=postgresql://postgres@postgres:5432/app_dev\n",
    );
    expect(envValidator.validateEnvFile(root).warnings).toEqual([]);
  });
});

describe.skipIf(process.platform === "win32")("private permissions during .env completion", () => {
  it.each(
    [0o644, 0o664, 0o666, 0o600].flatMap((mode) =>
      [false, true].map((repair) => ({ mode, repair })),
    ),
  )(
    "restricts mode $mode before writing generated values (repair: $repair)",
    ({ mode, repair }) => {
      const original =
        "# preserved\nCUSTOM_VALUE=keep\nTILT_ENV=dev\nDB_PASSWORD=fake-existing-password\n";
      writeEnv(original + (repair ? "JWT_SECRET=\n" : ""));
      const file = join(root, ".env");
      chmodSync(file, mode);
      const actualWrite = atomicWrite.writeTextFileAtomic;
      const write = vi
        .spyOn(atomicWrite, "writeTextFileAtomic")
        .mockImplementation((filePath, content) => {
          expect(statSync(filePath).mode & 0o777).toBe(0o600);
          actualWrite(filePath, content);
        });
      try {
        expect(envValidator.completeEnvFile(root)).toContain("JWT_SECRET");
        expect(write).toHaveBeenCalledOnce();
        expect(statSync(file).mode & 0o777).toBe(0o600);
        expect(readEnv()).toContain(original);
        expect(envValue(readEnv(), "DB_PASSWORD")).toBe("fake-existing-password");
        expect(envValue(readEnv(), "JWT_SECRET")).toMatch(/^[0-9a-f]{64}$/);
      } finally {
        write.mockRestore();
      }
    },
  );

  it("leaves permissions unchanged when no generated values need writing", () => {
    writeEnv(envValidator.generateEnvFile());
    const file = join(root, ".env");
    chmodSync(file, 0o644);
    const original = readEnv();
    expect(envValidator.completeEnvFile(root)).toEqual([]);
    expect(readEnv()).toBe(original);
    expect(statSync(file).mode & 0o777).toBe(0o644);
  });
});

describe("completing an existing .env", () => {
  it("appends keys a newer CLI expects without touching existing values", () => {
    writeEnv("TILT_ENV=dev\nDB_PASSWORD=keep-this-password\n");
    const added = envValidator.completeEnvFile(root);
    const content = readEnv();
    expect(added).toContain("JWT_SECRET");
    expect(envValue(content, "DB_PASSWORD")).toBe("keep-this-password");
    expect(envValue(content, "TILT_ENV")).toBe("dev");
    expect(envValue(content, "JWT_SECRET")).toMatch(/^[0-9a-f]{64}$/);
  });

  it("is idempotent and does not rotate a secret it already added", () => {
    writeEnv("TILT_ENV=dev\nDB_PASSWORD=keep-this-password\n");
    envValidator.completeEnvFile(root);
    const afterFirst = readEnv();
    expect(envValidator.completeEnvFile(root)).toEqual([]);
    expect(readEnv()).toBe(afterFirst);
  });

  it("creates the file when it is missing", () => {
    expect(existsSync(join(root, ".env"))).toBe(false);
    expect(envValidator.completeEnvFile(root).length).toBeGreaterThan(0);
    expect(envValue(readEnv(), "JWT_SECRET")).toMatch(/^[0-9a-f]{64}$/);
  });

  it("repairs empty generated keys in place and preserves the other file bytes", () => {
    const original = [
      "# keep this comment",
      "TILT_ENV=   # cleared",
      "DB_PASSWORD=keep-this-password",
      "JWT_SECRET=",
      "CUSTOM_VAR=unchanged",
      "",
    ].join("\r\n");
    writeEnv(original);

    const completed = envValidator.completeEnvFile(root);
    const content = readEnv();
    const secret = envValue(content, "JWT_SECRET");

    expect(completed).toEqual(["TILT_ENV", "JWT_SECRET"]);
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    expect(content).toBe(
      original
        .replace("TILT_ENV=   # cleared", "TILT_ENV=dev # cleared")
        .replace("JWT_SECRET=", `JWT_SECRET=${secret}`),
    );
  });

  it("leaves the existing file intact when an atomic repair write fails", () => {
    const original = envValidator.generateEnvFile().replace(/^TILT_ENV=.*$/m, "TILT_ENV=");
    writeEnv(original);
    const write = vi.spyOn(atomicWrite, "writeTextFileAtomic").mockImplementation(() => {
      throw new Error("atomic replacement failed");
    });

    try {
      expect(() => envValidator.completeEnvFile(root)).toThrow("atomic replacement failed");
      expect(write).toHaveBeenCalledTimes(1);
      expect(readEnv()).toBe(original);
    } finally {
      write.mockRestore();
    }
  });

  it("repairs an empty database password without changing the database URL", () => {
    const original = [
      "TILT_ENV=dev",
      "DB_PASSWORD=",
      "JWT_SECRET=existing-secret",
      "DATABASE_URL=postgresql://postgres:configured@postgres:5432/app_dev",
      "",
    ].join("\r\n");
    writeEnv(original);

    const completed = envValidator.completeEnvFile(root);
    const content = readEnv();
    const password = envValue(content, "DB_PASSWORD");

    expect(completed).toEqual(["DB_PASSWORD"]);
    expect(password).toMatch(/^[0-9a-f]{32}$/);
    expect(content).toBe(original.replace("DB_PASSWORD=", `DB_PASSWORD=${password}`));
  });

  it("repairs the real empty key, not a key-like line inside a multiline value", () => {
    const original = [
      "TILT_ENV=dev",
      "DB_PASSWORD=",
      "JWT_SECRET=existing-secret",
      'NOTE="first line',
      "DB_PASSWORD=inside-the-note",
      'last line"',
      "CUSTOM_VAR=unchanged",
      "",
    ].join("\r\n");
    writeEnv(original);

    const completed = envValidator.completeEnvFile(root);
    const content = readEnv();
    const password = envValue(content, "DB_PASSWORD");

    expect(completed).toEqual(["DB_PASSWORD"]);
    expect(password).toMatch(/^[0-9a-f]{32}$/);
    // Byte for byte: only the real empty assignment changes, the NOTE value is untouched.
    expect(content).toBe(original.replace("DB_PASSWORD=\r\n", `DB_PASSWORD=${password}\r\n`));
    expect(envValidator.parseEnv(content).get("NOTE")).toBe(
      "first line\nDB_PASSWORD=inside-the-note\nlast line",
    );
  });

  it("repairs an empty multiline quoted value as one assignment", () => {
    const original = [
      "TILT_ENV=dev",
      "DB_PASSWORD=keep-this-password",
      'JWT_SECRET="  ',
      '  " # keep this comment',
      "CUSTOM_VAR=unchanged",
      "",
    ].join("\n");
    writeEnv(original);

    const completed = envValidator.completeEnvFile(root);
    const content = readEnv();
    const secret = envValidator.parseEnv(content).get("JWT_SECRET") ?? "";
    expect(completed).toEqual(["JWT_SECRET"]);
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    expect(content).toBe(
      original.replace(
        'JWT_SECRET="  \n  " # keep this comment',
        `JWT_SECRET=${secret} # keep this comment`,
      ),
    );
  });

  it("adds a separator when the existing file has no trailing newline", () => {
    writeEnv("TILT_ENV=dev\nDB_PASSWORD=keep-this-password");
    const added = envValidator.completeEnvFile(root);
    const content = readEnv();

    expect(added).toEqual(["JWT_SECRET"]);
    expect(
      content.startsWith("TILT_ENV=dev\nDB_PASSWORD=keep-this-password\n\n# Added by Flisk"),
    ).toBe(true);
  });

  it("appends directly after a file ending in a bare carriage return", () => {
    writeEnv("TILT_ENV=dev\nDB_PASSWORD=keep-this-password\r");
    const added = envValidator.completeEnvFile(root);
    const content = readEnv();

    expect(added).toEqual(["JWT_SECRET"]);
    expect(
      content.startsWith("TILT_ENV=dev\nDB_PASSWORD=keep-this-password\r\n# Added by Flisk"),
    ).toBe(true);
  });

  it("does not change non-empty generated keys", () => {
    const original = "TILT_ENV=prod\nDB_PASSWORD=keep-this-password\nJWT_SECRET=keep-this-secret\n";
    writeEnv(original);

    expect(envValidator.completeEnvFile(root)).toEqual([]);
    expect(readEnv()).toBe(original);
  });
  it("keeps ensureEnvFile reporting only a newly created file", () => {
    writeEnv("TILT_ENV=dev\nDB_PASSWORD=keep-this-password\n");
    expect(envValidator.ensureEnvFile(root)).toBe(false);
    expect(envValue(readEnv(), "DB_PASSWORD")).toBe("keep-this-password");
  });
});

describe("ensureEnvFile", () => {
  it("creates .env and returns true when missing", () => {
    expect(existsSync(join(root, ".env"))).toBe(false);
    expect(envValidator.ensureEnvFile(root)).toBe(true);
    expect(existsSync(join(root, ".env"))).toBe(true);
    expect(readEnv()).toContain("TILT_ENV=dev");
  });

  it("returns false and leaves an existing file untouched", () => {
    const original = "CUSTOM_VAR=custom_val\nTILT_ENV=prod\n";
    writeEnv(original);
    expect(envValidator.ensureEnvFile(root)).toBe(false);
    expect(readEnv()).toBe(original);
  });
});

describe("generateEnvFile", () => {
  it("contains every variable in REQUIRED_ENV_VARS when the paid service is asked for", () => {
    const content = envValidator.generateEnvFile({ verdaccio: true });
    const parsed = envValidator.parseEnv(content);

    const expectedVars = [
      "VERDACCIO_URL_DOCKER",
      "VERDACCIO_URL",
      "TILT_ENV",
      "DATABASE_URL",
      "DB_PASSWORD",
      "JWT_SECRET",
    ];

    for (const name of expectedVars) {
      expect(parsed.has(name)).toBe(true);
      expect(content).toContain(`${name}=`);
    }
  });

  it("never writes the paid Verdaccio URLs unless the project asks for them (#3711)", () => {
    const content = envValidator.generateEnvFile();
    expect(content).not.toContain("VERDACCIO_URL_DOCKER");
    expect(content).not.toContain("VERDACCIO_URL");
    expect(content).not.toContain("verdaccio");
  });

  it("writes no Docker/Postgres keys for a project without the shared database (#3711)", () => {
    const content = envValidator.generateEnvFile({ databaseKeys: false });
    const parsed = envValidator.parseEnv(content);
    for (const name of ["DATABASE_URL", "DB_PASSWORD", "VERDACCIO_URL", "VERDACCIO_URL_DOCKER"]) {
      expect(parsed.has(name)).toBe(false);
      expect(content).not.toContain(name);
    }
    expect(content).not.toContain("postgres");
    expect(parsed.get("TILT_ENV")).toBe("dev");
    expect(parsed.get("JWT_SECRET")).toMatch(/^[0-9a-f]{64}$/);
  });

  it("regenerates a fresh project's .env with only the keys the finished project needs (#3711)", () => {
    writeEnv(envValidator.generateEnvFile());
    const original = readEnv();
    const password = envValue(original, "DB_PASSWORD");
    const secret = envValue(original, "JWT_SECRET");
    const names = envValidator.regenerateEnvFile(root, { databaseKeys: false });

    expect(names).toEqual(["TILT_ENV", "JWT_SECRET"]);
    const content = readEnv();
    expect(envValue(content, "JWT_SECRET")).toBe(secret);
    expect(content).not.toContain("DATABASE_URL");
    expect(content).not.toContain("DB_PASSWORD");
    expect(content).not.toContain("postgres");
    expect(content).not.toContain("VERDACCIO");
    expect(password).toMatch(/^[0-9a-f]{32}$/);
  });
});

describe("validateEnvFile coverage", () => {
  it("reports required variables as missing and warning when .env does not exist", () => {
    expect(existsSync(join(root, ".env"))).toBe(false);
    const result = envValidator.validateEnvFile(root);

    expect(result.missing).toContain("TILT_ENV");
    expect(result.missing).toContain("DB_PASSWORD");
    expect(result.missing).not.toContain("VERDACCIO_URL_DOCKER");
    expect(result.invalid).toEqual([]);
    expect(result.warnings).toContain(".env file not found - will be auto-generated");
  });

  it("reports no missing or invalid entries for a complete generated .env", () => {
    const generated = envValidator.generateEnvFile();
    writeEnv(generated);

    const result = envValidator.validateEnvFile(root);
    expect(result.missing).toEqual([]);
    expect(result.invalid).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  it("reports missing required variables when absent", () => {
    writeEnv("TILT_ENV=dev\n");
    const result = envValidator.validateEnvFile(root);

    expect(result.missing).toEqual(["DB_PASSWORD"]);
    expect(result.invalid).toEqual([]);
  });

  it("reports invalid entry when a variable is set but empty", () => {
    writeEnv("TILT_ENV=dev\nDB_PASSWORD=\n");
    const result = envValidator.validateEnvFile(root);

    expect(result.missing).toEqual([]);
    expect(result.invalid).toContain("DB_PASSWORD is set but empty");
  });

  it("does not count commented lines as set", () => {
    writeEnv("# TILT_ENV=dev\n# DB_PASSWORD=my-secret-password\n");
    const result = envValidator.validateEnvFile(root);

    expect(result.missing).toContain("TILT_ENV");
    expect(result.missing).toContain("DB_PASSWORD");
  });
});

describe("a project without the shared PostgreSQL (#3200)", () => {
  const noDatabase = { databaseKeys: false };

  it("creates a .env without DB_PASSWORD or DATABASE_URL, and keeps JWT_SECRET", () => {
    const added = envValidator.completeEnvFile(root, noDatabase);
    const content = readEnv();
    expect(added).toContain("TILT_ENV");
    expect(added).toContain("JWT_SECRET");
    expect(added).not.toContain("DB_PASSWORD");
    expect(added).not.toContain("DATABASE_URL");
    expect(envValue(content, "TILT_ENV")).toBe("dev");
    expect(content).not.toContain("DB_PASSWORD");
    expect(content).not.toContain("DATABASE_URL");
    expect(content).not.toContain("postgres");
    expect(envValue(content, "JWT_SECRET")).toMatch(/^[0-9a-f]{64}$/);
  });

  it("adds only JWT_SECRET to a .env the user already has", () => {
    writeEnv("TILT_ENV=dev\nAPP_COLOR=blue\n");
    const added = envValidator.completeEnvFile(root, noDatabase);
    expect(added).toEqual(["JWT_SECRET"]);
    expect(envValue(readEnv(), "APP_COLOR")).toBe("blue");
    expect(readEnv()).not.toContain("DB_PASSWORD");
  });

  it("keeps a DB_PASSWORD or JWT_SECRET the project already has", () => {
    writeEnv("TILT_ENV=dev\nDB_PASSWORD=keep-me\nJWT_SECRET=keep-me-too\n");
    envValidator.completeEnvFile(root, noDatabase);
    expect(envValue(readEnv(), "DB_PASSWORD")).toBe("keep-me");
    expect(envValue(readEnv(), "JWT_SECRET")).toBe("keep-me-too");
  });

  it("does not report DB_PASSWORD missing, but still requires nothing else new", () => {
    writeEnv("TILT_ENV=dev\nJWT_SECRET=abc\n");
    expect(envValidator.validateEnvFile(root, noDatabase).missing).toEqual([]);
    expect(envValidator.validateEnvFile(root).missing).toContain("DB_PASSWORD");
  });

  it("still generates every key when no option is given, as before", () => {
    envValidator.completeEnvFile(root);
    expect(envValue(readEnv(), "DB_PASSWORD")).toMatch(/^[0-9a-f]{32}$/);
    expect(envValue(readEnv(), "JWT_SECRET")).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("scopeCheckoutEnvFile (#4698)", () => {
  function makeWorktree(id = "deadbee5"): void {
    writeFileSync(join(root, ".git"), "gitdir: /elsewhere/.git/worktrees/task\n", "utf8");
    mkdirSync(join(root, ".flisk"), { recursive: true });
    writeFileSync(
      join(root, ".flisk", ".project-id"),
      JSON.stringify({ id, path: realpathSync(root) }),
      "utf8",
    );
  }

  it("scopes a copied generated DATABASE_URL but keeps its password and comment", () => {
    makeWorktree();
    writeEnv(
      "DB_PASSWORD=secret\nDATABASE_URL=postgresql://postgres:secret@postgres:5432/app_dev # local\n",
    );

    expect(envValidator.scopeCheckoutEnvFile(root)).toBe(true);
    expect(envValidator.parseEnv(readEnv()).get("DATABASE_URL")).toBe(
      "postgresql://postgres:secret@postgres:5432/app_dev_deadbee5",
    );
    expect(readEnv()).toContain("# local");
    // A second pass is idempotent.
    expect(envValidator.scopeCheckoutEnvFile(root)).toBe(false);
  });

  it("scopes the real DATABASE_URL, not a key-like line inside a multiline value", () => {
    makeWorktree();
    const original = [
      'NOTE="first line',
      "DATABASE_URL=postgresql://postgres:inside@postgres:5432/app_dev",
      'last line"',
      "DATABASE_URL=postgresql://postgres:secret@postgres:5432/app_dev # local",
      "",
    ].join("\n");
    writeEnv(original);

    expect(envValidator.scopeCheckoutEnvFile(root)).toBe(true);
    // Byte for byte: only the real assignment changes, the NOTE value is untouched.
    expect(readEnv()).toBe(
      original.replace(
        "DATABASE_URL=postgresql://postgres:secret@postgres:5432/app_dev # local",
        "DATABASE_URL=postgresql://postgres:secret@postgres:5432/app_dev_deadbee5 # local",
      ),
    );
  });

  it("does not rewrite a custom database URL", () => {
    makeWorktree();
    writeEnv("DATABASE_URL=postgres://app:pw@db.example.com:5432/custom\n");
    expect(envValidator.scopeCheckoutEnvFile(root)).toBe(false);
    expect(envValue(readEnv(), "DATABASE_URL")).toBe(
      "postgres://app:pw@db.example.com:5432/custom",
    );
  });

  it("does nothing in the main checkout", () => {
    mkdirSync(join(root, ".git"));
    writeEnv("DATABASE_URL=postgresql://postgres:pw@postgres:5432/app_dev\n");
    expect(envValidator.scopeCheckoutEnvFile(root)).toBe(false);
  });
});
