// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createTempDir, createTempProject } from "../../test-support/index.js";
import { selectNativeRun } from "../up.js";

class Refused extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
const fail = (code: string, message: string): never => {
  throw new Refused(code, message);
};

const native = (name: string, extra: Record<string, unknown> = {}) => ({
  appName: name,
  appType: "backend",
  command: "node server.js",
  schemaVersion: 1,
  ...extra,
});

describe("choosing the native runtime for flisk up", () => {
  it("leaves a project without command services to Docker + Tilt", () => {
    const root = createTempProject({
      stacks: { shop: { api: { appType: "backend", schemaVersion: 1, port: 4400 } } },
    });
    expect(selectNativeRun(undefined, undefined, fail, root)).toBeNull();
  });

  it("adopts a directory of command services that has no .flisk/project.json yet", () => {
    const dir = createTempDir();
    mkdirSync(join(dir, "api"));
    writeFileSync(join(dir, "api", "service.json"), JSON.stringify(native("api")));
    expect(selectNativeRun(undefined, undefined, fail, dir)).toMatchObject({
      projectRoot: dir,
      isNewProject: true,
      selected: [expect.objectContaining({ name: "api" })],
    });
  });

  it("ignores a directory without any service.json nearby", () => {
    expect(selectNativeRun(undefined, undefined, fail, createTempDir())).toBeNull();
  });

  it("applies service.local.json only on the native path and reports the fields", () => {
    const root = createTempProject({
      files: {
        "api/service.json": JSON.stringify(
          native("api", { port: 8080, env: { KEEP: "committed" } }),
        ),
        "api/service.local.json": JSON.stringify({
          port: 9100,
          command: "node local-server.js",
          env: { KEEP: "local", ADDED: "yes" },
        }),
      },
    });

    const selection = selectNativeRun(undefined, undefined, fail, root);
    expect(selection?.overrides).toEqual([
      { service: "api", field: "port" },
      { service: "api", field: "command" },
      { service: "api", field: "env" },
    ]);
    expect(selection?.selected[0]).toMatchObject({
      port: 9100,
      config: {
        port: 9100,
        command: "node local-server.js",
        env: { KEEP: "local", ADDED: "yes" },
      },
    });
  });

  it("does not apply local overrides to image-based container dependencies", () => {
    const root = createTempProject({
      projectJson: {
        version: "1.0",
        project: { name: "native-with-db", version: "1.0.0" },
        discovery: { paths: ["services/*/*"] },
      },
      files: {
        "services/app/api/service.json": JSON.stringify(
          native("api", { stack: "app", port: 8080 }),
        ),
        "services/app/api/service.local.json": JSON.stringify({ port: 9100 }),
        "services/app/postgres/service.json": JSON.stringify({
          appName: "postgres",
          appType: "backend",
          stack: "app",
          schemaVersion: 1,
          image: "postgres:16",
          port: 5432,
          env: { KEEP: "committed" },
        }),
        "services/app/postgres/service.local.json": JSON.stringify({
          port: 6000,
          env: { KEEP: "local", ADDED: "yes" },
        }),
      },
    });

    const selection = selectNativeRun(undefined, undefined, fail, root);
    expect(selection?.all.find((resource) => resource.name === "postgres")).toMatchObject({
      port: 5432,
      config: { port: 5432, env: { KEEP: "committed" } },
    });
    expect(selection?.overrides).toEqual([{ service: "api", field: "port" }]);
  });

  it("brings the dependsOn closure of a stack or --only selection", () => {
    const root = createTempProject({
      files: {
        "api/service.json": JSON.stringify(native("api", { stack: "back" })),
        "web/service.json": JSON.stringify(native("web", { stack: "front", dependsOn: ["api"] })),
        "admin/service.json": JSON.stringify(native("admin", { stack: "front" })),
      },
    });
    const names = (selection: ReturnType<typeof selectNativeRun>) =>
      selection?.selected.map((service) => service.name).sort();
    expect(names(selectNativeRun("front", undefined, fail, root))).toEqual(["admin", "api", "web"]);
    const only = selectNativeRun(undefined, ["web"], fail, root);
    expect(names(only)).toEqual(["api", "web"]);
    expect(only?.dependencies).toEqual(["api"]);
  });

  it("refuses an unknown stack or service by name", () => {
    const root = createTempProject({
      files: { "api/service.json": JSON.stringify(native("api")) },
    });
    expect(() => selectNativeRun("nope", undefined, fail, root)).toThrow(
      expect.objectContaining({ code: "STACK_NOT_FOUND" }),
    );
    expect(() => selectNativeRun(undefined, ["nope"], fail, root)).toThrow(
      expect.objectContaining({ code: "UNKNOWN_SERVICE" }),
    );
  });

  it("refuses an invalid service.json instead of skipping it", () => {
    const root = createTempProject({
      files: {
        "api/service.json": JSON.stringify(native("api")),
        "web/service.json": JSON.stringify(native("web", { image: "nginx" })),
      },
    });
    expect(() => selectNativeRun(undefined, undefined, fail, root)).toThrow(
      /service "web": declares both command and image/,
    );
  });

  it("does not let a local command override move a container project onto the native path", () => {
    const root = createTempProject({
      stacks: {
        shop: {
          api: { appType: "backend", schemaVersion: 1, port: 4400 },
          web: { appType: "frontend", schemaVersion: 1, port: 4401 },
        },
      },
      files: {
        "services/shop/api/service.local.json": JSON.stringify({ command: "node local.js" }),
      },
    });
    // Runtime is chosen from committed manifests: both services are Dockerfile-built, so Docker/Tilt stays.
    expect(selectNativeRun(undefined, undefined, fail, root)).toBeNull();
  });

  it("refuses to mix command services with container services", () => {
    const root = createTempProject({
      files: { "web/service.json": JSON.stringify(native("web")) },
      stacks: { shop: { api: { appType: "backend", schemaVersion: 1, port: 4400 } } },
    });
    expect(() => selectNativeRun(undefined, undefined, fail, root)).toThrow(
      expect.objectContaining({ code: "MIXED_RUNTIME" }),
    );
    // A container-only selection is refused too: Tilt would discover the command service as well.
    expect(() => selectNativeRun("shop", undefined, fail, root)).toThrow(
      expect.objectContaining({ code: "MIXED_RUNTIME" }),
    );
  });

  it("names the misspelled key that made a service read as a container one", () => {
    const root = createTempProject({
      files: {
        "web/service.json": JSON.stringify(native("web")),
        "api/service.json": JSON.stringify({
          appName: "api",
          appType: "backend",
          comand: "node server.js",
          schemaVersion: 1,
        }),
      },
    });
    expect(() => selectNativeRun(undefined, undefined, fail, root)).toThrow(
      expect.objectContaining({ code: "MIXED_RUNTIME" }),
    );
    expect(() => selectNativeRun(undefined, undefined, fail, root)).toThrow(
      /api's service\.json has "comand"; did you mean "command"\?/,
    );
  });

  it("says an image-only --only selection cannot start alone instead of blaming a mix", () => {
    const root = createTempProject({
      files: {
        "web/service.json": JSON.stringify(native("web")),
        "api/service.json": JSON.stringify(native("api")),
      },
      stacks: {
        shop: {
          "jobs-q": {
            appType: "bring-your-own",
            schemaVersion: 1,
            image: "nats:2.11.8-alpine",
          },
        },
      },
    });
    let refusal: Refused | undefined;
    try {
      selectNativeRun(undefined, ["jobs-q"], fail, root);
    } catch (error) {
      refusal = error as Refused;
    }
    expect(refusal?.code).toBe("MIXED_RUNTIME");
    expect(refusal?.message).toContain('"jobs-q" is a ready-made image');
    expect(refusal?.message).toContain("flisk up --only jobs-q api");
    expect(refusal?.message).not.toContain("mixes services");
    // A stack whose services are all images gets the same honest refusal.
    expect(() => selectNativeRun("shop", undefined, fail, root)).toThrow(
      expect.objectContaining({
        code: "MIXED_RUNTIME",
        message: expect.stringContaining('"jobs-q" is a ready-made image'),
      }),
    );
  });

  it("keeps the mixed-runtime message for a built service next to local processes", () => {
    const root = createTempProject({
      files: {
        "api/service.json": JSON.stringify(native("api")),
        "worker/service.json": JSON.stringify({
          appName: "worker",
          appType: "worker",
          stack: "shop",
          schemaVersion: 1,
          dockerfile: "Dockerfile",
        }),
      },
    });
    expect(() => selectNativeRun(undefined, ["worker"], fail, root)).toThrow(
      expect.objectContaining({
        code: "MIXED_RUNTIME",
        message: expect.stringContaining("This run mixes services that run as local processes"),
      }),
    );
  });
  it("leaves a registered SDK out of the native run and the mixed-runtime refusal", () => {
    const root = createTempProject({
      files: {
        "api/service.json": JSON.stringify(native("api")),
        "shared/service.json": JSON.stringify({
          appName: "shared",
          appType: "sdk",
          schemaVersion: 1,
        }),
      },
    });
    expect(selectNativeRun(undefined, undefined, fail, root)).toMatchObject({
      selected: [expect.objectContaining({ name: "api" })],
    });
    // `--only api shared` runs api alone: the SDK is neither started nor counted.
    expect(selectNativeRun(undefined, ["api", "shared"], fail, root)).toMatchObject({
      selected: [expect.objectContaining({ name: "api" })],
    });
  });

  it("does not list a registered SDK among the dependencies of an --only native run", () => {
    const root = createTempProject({
      files: {
        "api/service.json": JSON.stringify(native("api", { dependsOn: ["shared"] })),
        "shared/service.json": JSON.stringify({
          appName: "shared",
          appType: "sdk",
          schemaVersion: 1,
        }),
      },
    });
    expect(selectNativeRun(undefined, ["api"], fail, root)).toMatchObject({
      selected: [expect.objectContaining({ name: "api" })],
      dependencies: [],
    });
  });

  it("refuses an --only selection of only an SDK as nothing to start, not as a mixed run", () => {
    const root = createTempProject({
      files: {
        "api/service.json": JSON.stringify(native("api")),
        "shared/service.json": JSON.stringify({
          appName: "shared",
          appType: "sdk",
          schemaVersion: 1,
        }),
      },
    });
    expect(() => selectNativeRun(undefined, ["shared"], fail, root)).toThrow(
      expect.objectContaining({
        code: "NOTHING_TO_START",
        message: expect.stringContaining("shared is an SDK"),
      }),
    );
  });

  it("does not blame a registered SDK in a mixed refusal", () => {
    const root = createTempProject({
      files: {
        "api/service.json": JSON.stringify(native("api")),
        "shared/service.json": JSON.stringify({
          appName: "shared",
          appType: "sdk",
          schemaVersion: 1,
        }),
        "worker/service.json": JSON.stringify({
          appName: "worker",
          appType: "worker",
          stack: "shop",
          schemaVersion: 1,
          dockerfile: "Dockerfile",
        }),
      },
    });
    let refusal: Refused | undefined;
    try {
      selectNativeRun(undefined, ["worker"], fail, root);
    } catch (error) {
      refusal = error as Refused;
    }
    expect(refusal?.code).toBe("MIXED_RUNTIME");
    expect(refusal?.message).toContain("worker");
    expect(refusal?.message).not.toContain("shared");
  });

  describe("a project that wraps its own Tiltfile", () => {
    // What `flisk import tiltfile` (flisk-import) writes to .flisk/project.json.
    const wrapsTiltfile = {
      version: "1.0",
      project: { name: "own-tiltfile", version: "1.0.0" },
      phases: {
        pre_alpha: { name: "Pre-Alpha", description: "", enabledStacks: [] },
        alpha: { name: "Alpha", description: "", enabledStacks: [] },
        beta: { name: "Beta", description: "", enabledStacks: [] },
        out_of_scope: { name: "Out of Scope", description: "", enabledStacks: [] },
      },
      optional_infra: {
        monitoring: false,
        elk: false,
        debezium: false,
        golden_image: false,
        verdaccio: false,
      },
      discovery: { paths: ["*"] },
      orchestration: { source: "tiltfile", path: "Tiltfile" },
    };

    it("runs Tilt with the wrapper even when every service declares command", () => {
      const root = createTempProject({
        projectJson: wrapsTiltfile,
        files: {
          Tiltfile: "local_resource('api', serve_cmd='node server.js')\n",
          "api/service.json": JSON.stringify(native("api")),
        },
      });
      expect(selectNativeRun(undefined, undefined, fail, root)).toBeNull();
      expect(selectNativeRun(undefined, ["api"], fail, root)).toBeNull();
    });

    it("does not refuse command services next to container ones, which the wrapper never reads", () => {
      const root = createTempProject({
        projectJson: wrapsTiltfile,
        files: { "web/service.json": JSON.stringify(native("web")) },
        stacks: { shop: { api: { appType: "backend", schemaVersion: 1, port: 4400 } } },
      });
      expect(selectNativeRun(undefined, undefined, fail, root)).toBeNull();
    });

    it("keeps the native path when the orchestration source is not a Tiltfile", () => {
      const root = createTempProject({
        projectJson: { ...wrapsTiltfile, orchestration: { source: "docker-compose" } },
        files: { "api/service.json": JSON.stringify(native("api")) },
      });
      expect(selectNativeRun(undefined, undefined, fail, root)).toMatchObject({
        isNewProject: false,
        selected: [expect.objectContaining({ name: "api" })],
      });
    });

    it("skips unreferenced shared database resources when database is false (--no-database) (#1256)", () => {
      const root = createTempProject({
        stacks: {
          main: {
            api: native("api"),
            db: { appType: "database", type: "database", framework: "postgres", schemaVersion: 1 },
          },
        },
      });
      expect(() => selectNativeRun(undefined, undefined, fail, root)).toThrow(
        /shared database resource/,
      );
      const selection = selectNativeRun(undefined, undefined, fail, root, { database: false });
      expect(selection?.selected.map((s) => s.name)).toEqual(["api"]);
    });
  });
});
