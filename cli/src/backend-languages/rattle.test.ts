// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";
import { LOCAL_FRONTEND_ORIGIN_PATTERN } from "../utils/generated-cors.js";
import { RATTLE_DEV_COMMAND, rattleBackendProvider } from "./rattle.js";
import { getBackendLanguage } from "./registry.js";

function mainSource(name: string): string {
  const file = (rattleBackendProvider.createFiles?.(name) ?? []).find(
    (entry) => entry.filename === "src/main.rt",
  );
  if (!file) throw new Error("missing generated file src/main.rt");
  return file.content;
}

describe("Rattle backend language module", () => {
  it("is registered under the rattle id", () => {
    expect(getBackendLanguage("rattle")).toBe(rattleBackendProvider);
    expect(getBackendLanguage("Rattle")).toBe(rattleBackendProvider);
    expect(rattleBackendProvider.label).toBe("Rattle (std::net)");
  });

  it("builds with the toolchain's rattle-build wrapper", () => {
    expect(RATTLE_DEV_COMMAND).toBe("rattle-build src/main.rt app");
    expect(rattleBackendProvider.devCommand).toBe(RATTLE_DEV_COMMAND);
    expect(rattleBackendProvider.watch).toEqual(["src/**/*.rt"]);
    expect(rattleBackendProvider.gitignore).toEqual(["app", "build/"]);
  });

  it("generates only the entrypoint, which the engine requires", () => {
    const files = rattleBackendProvider.createFiles?.("orders") ?? [];
    expect(files.map((file) => file.filename)).toEqual(["src/main.rt"]);
    expect(files[0]?.content.trim().length).toBeGreaterThan(0);
  });

  it("serves the health contract with the resource name", () => {
    const main = mainSource("orders");
    expect(main).toContain('path == b"/health"');
    expect(main).toContain('{\\"status\\":\\"ok\\",\\"service\\":\\"orders\\"}');
    expect(main).toContain(
      '{\\"service\\":\\"orders\\",\\"version\\":\\"1.0.0\\",\\"endpoints\\":[\\"/health\\"]}',
    );
    expect(main).toContain("orders listening on 0.0.0.0:{port}");
  });

  it("reads PORT, falls back to 3000 and binds every interface", () => {
    const main = mainSource("orders");
    expect(main).toContain('std::env::var("PORT")');
    expect(main).toContain("fn parse_port(value: &[u8]) -> u16");
    expect(main).toContain("port == 0 || port > 65535");
    expect(main).toContain("TcpListener::bind((Ipv4Addr::new(0, 0, 0, 0), port))");
  });

  it("states the local frontend CORS rule it implements", () => {
    const main = mainSource("orders");
    expect(main).toContain(LOCAL_FRONTEND_ORIGIN_PATTERN);
    expect(main).toContain('b".localhost"');
    expect(main).toContain("Vary: Origin");
    expect(main).not.toContain("Access-Control-Allow-Origin: *");
  });

  it("writes Rattle string escapes, not template-literal ones", () => {
    const main = mainSource("orders");
    expect(main).toContain("b'\\r'");
    expect(main).toContain('"\\r\\nVary: Origin');
    expect(main).not.toContain("${");
  });
});
