// Copyright (c) 2026 Flisk Landscape contributors
// SPDX-License-Identifier: MIT
const promiseClass = Promise;
promiseClass.withResolvers ??= function withResolvers() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
};
export {};
