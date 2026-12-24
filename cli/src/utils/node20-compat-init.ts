// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT

// Ink 8 calls Promise.withResolvers, which Node 20 does not have. Imported by cli.ts before any screen loads.
// Remove this file when Node 20 support ends (docs/design/adr-node-20.md).
export type Resolvers = {
  promise: Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (reason?: unknown) => void;
};
const promiseClass = Promise as unknown as { withResolvers?: () => Resolvers };

promiseClass.withResolvers ??= function withResolvers(): Resolvers {
  let resolve!: Resolvers["resolve"];
  let reject!: Resolvers["reject"];
  const promise = new Promise<unknown>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};
