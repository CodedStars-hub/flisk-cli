import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

globalThis.caches ??= { default: { async match() {}, async put() {}, async delete() {} } };

const LINK = '<link rel="stylesheet" href="https://flisk.si/assets/fonts/flisk-sans.css?v=1">';
const get = (path) => worker.fetch(new Request(`https://build.flisk.si${path}`), {}, { waitUntil() {} });

// The only HTML the Worker serves is the home page, at / and /about. Everything else is JSON, text or an image.
for (const path of ["/", "/about"]) {
  test(`${path} loads Flisk Sans before its styles and no Google font`, async () => {
    const res = await get(path);
    assert.match(res.headers.get("content-type"), /text\/html/);
    const html = await res.text();
    assert.ok(html.indexOf(LINK) > -1 && html.indexOf(LINK) < html.indexOf("<style>"), "stylesheet link before the inline styles");
    assert.match(html, /body\{font:400 16px\/1\.25 "Flisk Sans"/);
    assert.match(html, /h1\{[^}]*font-weight:450;letter-spacing:-\.016em/);
    assert.doesNotMatch(html, /Figtree|fonts\.googleapis|fonts\.gstatic/);
    assert.match(html, /Flisk Sans, loads from GitHub \(raw\.githubusercontent\.com[^)]*flisk\.si\)[^<]*IP address/);
  });
}

test("the CSP allows the stylesheet from flisk.si and the font files from GitHub", async () => {
  const csp = (await get("/")).headers.get("content-security-policy");
  assert.match(csp, /style-src [^;]*https:\/\/flisk\.si/);
  assert.match(csp, /font-src [^;]*https:\/\/raw\.githubusercontent\.com/);
  assert.doesNotMatch(csp, /font-src [^;]*'self'/);
});
