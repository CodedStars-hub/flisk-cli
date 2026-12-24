// Build Me an App MCP: a remote, read-only, keyless MCP server at https://build.flisk.si/mcp for the Claude directory.
// Say what app you want, get a plain-words plan and the commands to run it on your own computer. No storage, no model.
import { APPLE_TOUCH_PNG_BASE64, FAVICON_ICO_BASE64, ICON_512_PNG_BASE64, ICON_SVG } from "./icons.js";
import { MAX_BODY_BYTES, overLimit } from "./limits.js";
import { appBuilderMcpRoute } from "./mcp.js";
import { withSecurityHeaders } from "./security-headers.js";

const bytesOf = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body, null, 2), { status, headers: { "content-type": "application/json; charset=utf-8", "access-control-allow-origin": "*", ...headers } });

const SOURCE = "https://github.com/flisk-sh/flisk-cli/tree/main/workers/app-builder-mcp";
const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Flisk Build: make an app from plain words</title>
<meta name="description" content="Tell your AI what app you want. It plans the parts and gives you the exact commands to build and run it on your own computer.">
<link rel="icon" href="/icon.svg" type="image/svg+xml">
<link rel="stylesheet" href="https://flisk.si/assets/fonts/flisk-sans.css?v=1">
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font:400 16px/1.25 "Flisk Sans",ui-sans-serif,system-ui,sans-serif;letter-spacing:normal;color:#1c1c1c;background:#fcfbf8;color-scheme:light}
a{color:inherit;text-decoration:none}
header{position:absolute;z-index:2;top:12px;left:53px;right:53px;height:32px;display:flex;align-items:center;justify-content:space-between}
.logo{display:flex;align-items:center;gap:5px;font-weight:600;font-size:22px;letter-spacing:-.016em}
nav{position:absolute;left:50%;transform:translateX(-50%);display:flex;font-size:14px;color:#2f2e2c;white-space:nowrap}
nav a{padding:0 12px;line-height:32px}
.acts{display:flex;gap:13px;font-size:14px}
.acts a{height:32px;line-height:32px;border-radius:99px;padding:0 16px;white-space:nowrap}
.login{background:#fff;box-shadow:0 0 0 1px #0000000f,0 1px 3px #00000014}
.start{background:#0b0b0b;color:#fafafa}
.hero{position:relative;isolation:isolate;overflow:hidden;height:calc(100vh - 8px);min-height:560px;margin:0 8px 8px;border-radius:16px;text-align:center}
.hero:before{content:"";position:absolute;inset:0;z-index:-1;background:
radial-gradient(18.9% 45.9% at 49.8% 48.6%,#fcf7f7ff 0%,#fcf7f7de 25%,#fcf7f79e 45%,#fcf7f74f 65%,#fcf7f71a 82%,#fcf7f700 100%),
radial-gradient(20.5% 25.7% at 49.7% 67.8%,#086ffff9 0%,#086fffd9 25%,#086fff9b 45%,#086fff4d 65%,#086fff19 82%,#086fff00 100%),
radial-gradient(18.7% 10% at 13.1% 65.8%,#fe86ef5a 0%,#fe86ef4e 25%,#fe86ef38 45%,#fe86ef1c 65%,#fe86ef09 82%,#fe86ef00 100%),
radial-gradient(22.1% 14.7% at 84.5% 70.1%,#ff82e1d2 0%,#ff82e1b7 25%,#ff82e182 45%,#ff82e141 65%,#ff82e115 82%,#ff82e100 100%),
radial-gradient(27.9% 21.4% at 23.3% 95.3%,#fe00267e 0%,#fe00266e 25%,#fe00264e 45%,#fe002627 65%,#fe00260d 82%,#fe002600 100%),
radial-gradient(27.8% 22.4% at 76.5% 95.6%,#fe00267f 0%,#fe00266e 25%,#fe00264f 45%,#fe002627 65%,#fe00260d 82%,#fe002600 100%),
radial-gradient(47% 11.9% at 2% 60.7%,#4d83ffbd 0%,#4d83ffa4 25%,#4d83ff75 45%,#4d83ff3b 65%,#4d83ff13 82%,#4d83ff00 100%),
radial-gradient(35.4% 10.8% at 88.4% 61.9%,#5382ffff 0%,#5382ffde 25%,#5382ff9e 45%,#5382ff4f 65%,#5382ff1a 82%,#5382ff00 100%),
radial-gradient(36.9% 37.3% at 49.8% 36.6%,#fdfef7ff 0%,#fdfef7de 25%,#fdfef79e 45%,#fdfef74f 65%,#fdfef71a 82%,#fdfef700 100%),
radial-gradient(13.5% 41.7% at 50% 78.5%,#f782e5c4 0%,#f782e5aa 25%,#f782e579 45%,#f782e53d 65%,#f782e514 82%,#f782e500 100%),
radial-gradient(20.2% 18.1% at 15% 71.6%,#ff81e0ff 0%,#ff81e0de 25%,#ff81e09e 45%,#ff81e04f 65%,#ff81e01a 82%,#ff81e000 100%),
radial-gradient(40.5% 26.2% at 50.1% 25.9%,#fcf6f9ff 0%,#fcf6f9de 25%,#fcf6f99e 45%,#fcf6f94f 65%,#fcf6f91a 82%,#fcf6f900 100%),
linear-gradient(180deg,#fcfbf8 22%,#f7f7f7 30%,#cedbf9 38%,#93b2fb 46%,#6093ff 54%,#5b7fec 62%,#be87f1 70%,#ff82e1 78%,#fd81e4 86%,#fd6fd0 93%,#ff4995 100%)}
h1{position:absolute;left:0;right:0;top:258px;font-size:52px;line-height:52px;font-weight:450;letter-spacing:-.016em;white-space:nowrap}
.sub{position:absolute;left:16px;right:16px;top:322px;line-height:20px;color:#63635f}
form{position:absolute;left:50%;transform:translateX(-50%);top:382px;width:659px;max-width:calc(100% - 24px);background:#fff;border-radius:28px;padding:12px;box-shadow:0 10px 30px #1c1c1c1a;text-align:left}
textarea{display:block;width:100%;height:40px;max-height:176px;overflow-y:auto;margin-bottom:4px;border:0;outline:0;resize:none;background:none;color:inherit;font:400 16px/24px "Flisk Sans",ui-sans-serif,system-ui,sans-serif;padding:8px 8px 0}
textarea::placeholder{color:#6f6f6b}
form:focus-within{box-shadow:0 10px 30px #1c1c1c33;outline:3px solid #086fff;outline-offset:3px}
.note{font-size:12px;color:#a33;padding:0 8px}
.row{display:flex;align-items:center;gap:8px;height:32px}
.ic{width:32px;height:32px;flex:none;display:grid;place-items:center;border:0;border-radius:50%;background:none;cursor:pointer;color:#77776f}
.plus{box-shadow:0 0 0 1px #0000000f;margin-right:auto}
.ic svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round}
select{border:0;background:none;color:#6f6f6b;font:14px "Flisk Sans",ui-sans-serif,sans-serif;height:32px;cursor:pointer;appearance:none;-webkit-appearance:none;padding-right:20px}
.chev{width:12px;height:12px;flex:none;margin:0 6px 0 -24px;pointer-events:none;fill:none;stroke:#6f6f6b;stroke-width:1.4;stroke-linecap:round}
.send{background:#0b0b0b;color:#fff}
textarea:placeholder-shown~.row .send{display:none}
textarea:not(:placeholder-shown)~.row .mic{display:none}
section{max-width:44rem;margin:0 auto;padding:3rem 1.25rem 4rem;color:#5f5f5d;font-size:.9rem;line-height:1.6}
section h2{color:#1c1c1c;font-size:1.25rem;font-weight:450;letter-spacing:-.016em}
section p{margin-top:.8rem}
section a{text-decoration:underline}
code{font:13px ui-monospace,Menlo,monospace;word-break:break-all}
@media(max-width:1000px){nav{display:none}header{left:20px;right:20px}}
@media(max-width:640px){.hero:before{inset:0 -45%}h1{top:200px;font-size:36px;line-height:40px;white-space:normal;padding:0 16px}.sub{top:292px}form{top:360px}}
</style>
<script defer data-domain="build.flisk.si" src="https://flisk.sh/a.js"></script>
<script src="https://flisk.si/assets/bar.js" defer></script><script src="https://flisk.si/assets/footer.js" defer></script></head>
<body>
<header>
<a class="logo" href="/"><img src="/icon.svg" alt="" width="22" height="22">Flisk</a>
<nav><a href="https://flisk.si">Products</a><a href="https://flisk.sh">Docs</a><a href="https://github.com/flisk-sh">Community</a><a href="#mcp">MCP</a><a href="${SOURCE}">Source</a></nav>
<div class="acts"><a class="login" href="https://chat.flisk.si/auth/start">Log in</a><a class="start" href="https://chat.flisk.si/">Get started</a></div>
</header>
<main>
<div class="hero">
<h1>Build something with Flisk</h1>
<p class="sub">Bring a new product, internal tool, or website to life.</p>
<form action="https://chat.flisk.si/" method="get">
<textarea name="q" required maxlength="2000" rows="1" aria-label="What do you want to build?" placeholder="Ask Flisk to create a landing page for my..."></textarea>
<input type="hidden" name="submit" value="1">
<div class="row">
<a class="ic plus" href="https://chat.flisk.si/" aria-label="Add files in chat"><svg viewBox="0 0 16 16"><path d="M8 3v10M3 8h10"/></svg></a>
<select aria-label="Mode"><option value="">Build</option><option value="Plan only, do not build yet: ">Plan</option></select><svg class="chev" viewBox="0 0 12 12" aria-hidden="true"><path d="m3 4.5 3 3 3-3"/></svg>
<a class="ic mic" href="https://chat.flisk.si/?voice=1" aria-label="Talk"><svg viewBox="0 0 16 16"><rect x="6" y="1.8" width="4" height="8" rx="2"/><path d="M3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v2.3"/></svg></a>
<button class="ic send" aria-label="Build it"><svg viewBox="0 0 16 16"><path d="M8 13V3M3.5 7.5 8 3l4.5 4.5"/></svg></button>
</div>
<p class="note" role="status"></p>
</form>
</div>
<section id="mcp">
<h2>Plan an app inside your own AI</h2>
<p>Build Me an App MCP (Streamable HTTP, no key, read-only): <code>https://build.flisk.si/mcp</code></p>
<p>Tools: plan_app, list_app_starters</p>
<p>Try it without an AI: <code>npx @flisk-sh/flisk demo</code></p>
<p><a href="${SOURCE}">See how to add it</a></p>
<p>Privacy: the MCP server stores and logs nothing, with no account and no key. What you type in the box above goes to chat.flisk.si. The typeface, Flisk Sans, loads from GitHub (raw.githubusercontent.com, with its stylesheet from flisk.si), so GitHub receives your IP address.</p>
</section>
</main>
<script>
const t=document.querySelector("textarea");
const s=document.querySelector("select"),n=document.querySelector(".note");
const fit=()=>{const max=2000-s.value.length;t.maxLength=max;t.setCustomValidity(t.value.length>max?"Shorten your request to "+max+" characters.":"");n.textContent=t.value.length>=max?"Limit: "+max+" characters":"";t.style.height="40px";t.style.height=Math.max(40,t.scrollHeight)+"px"};
t.addEventListener("input",fit);s.addEventListener("change",fit);addEventListener("pageshow",fit);
t.form.addEventListener("formdata",e=>{e.formData.set("q",s.value+t.value)});
t.addEventListener("keydown",e=>{if(e.key==="Enter"&&!e.shiftKey&&!e.isComposing){e.preventDefault();t.form.requestSubmit()}});
const w=["a landing page for my...","an online shop that sells...","a dashboard to track..."];let i=0;
setInterval(()=>{t.placeholder="Ask Flisk to create "+w[++i%w.length]},2800);
</script>
</body>
</html>
`;

const STATIC = {
  "/favicon.ico": ["image/x-icon", bytesOf(FAVICON_ICO_BASE64)],
  "/apple-touch-icon.png": ["image/png", bytesOf(APPLE_TOUCH_PNG_BASE64)],
  "/icon-512.png": ["image/png", bytesOf(ICON_512_PNG_BASE64)],
  "/icon.svg": ["image/svg+xml", ICON_SVG],
  "/robots.txt": ["text/plain; charset=utf-8", "User-agent: *\nAllow: /\n"],
  "/": ["text/html; charset=utf-8", PAGE],
  "/about": ["text/html; charset=utf-8", PAGE],
};

// MCP Server Card (modelcontextprotocol/ext-server-card), served at both discovery paths so a scanner finds it.
const MCP_URL = "https://mcp.flisk.sh/mcp";
const CARD = JSON.stringify(
  {
    $schema: "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json",
    name: "sh.flisk/app-builder",
    title: "Build Me an App MCP",
    description: "Say what app you want and get a plan in plain words and the commands to run it locally. No key.",
    version: "1.0.0",
    websiteUrl: "https://build.flisk.si/",
    repository: { url: "https://github.com/flisk-sh/flisk-cli", source: "github", subfolder: "workers/app-builder-mcp" },
    remotes: [{ type: "streamable-http", url: MCP_URL }],
  },
  null,
  2,
);
const CARD_PATHS = new Set(["/.well-known/mcp-server-card.json", "/.well-known/mcp/server-card.json"]);

const app = {
  async fetch(request, env = {}) {
    const { pathname } = new URL(request.url);
    if (CARD_PATHS.has(pathname) && (request.method === "GET" || request.method === "HEAD")) {
      return new Response(request.method === "HEAD" ? null : CARD, { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=3600", "access-control-allow-origin": "*" } });
    }
    if (pathname === "/mcp") {
      // Only POSTs do work: count them per caller, and refuse a body that is far larger than any real message.
      if (request.method === "POST") {
        const { limited, retryAfter } = await overLimit(request, env);
        if (limited) return json({ error: "rate_limited", hint: "Too many requests from this address. Try again later." }, 429, { "retry-after": String(retryAfter) });
        if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return json({ error: "too_large", hint: `Keep the request under ${MAX_BODY_BYTES} bytes.` }, 413);
      }
      return appBuilderMcpRoute(request, json);
    }
    if (pathname === "/health") return json({ ok: true });
    const hit = STATIC[pathname];
    if (hit && (request.method === "GET" || request.method === "HEAD")) {
      // The page changes with each deploy: never let a returning visitor keep yesterday's version. The icons do not change, so they keep their day.
      const cache = hit[0].startsWith("text/html") ? "no-cache" : "public, max-age=86400";
      return new Response(request.method === "HEAD" ? null : hit[1], { headers: { "content-type": hit[0], "cache-control": cache, "access-control-allow-origin": "*" } });
    }
    return json({ error: "not_found", hint: "The MCP server is at /mcp" }, 404);
  },
};

export default {
  async fetch(request, env = {}, ctx) {
    return withSecurityHeaders(await app.fetch(request, env, ctx));
  },
};
