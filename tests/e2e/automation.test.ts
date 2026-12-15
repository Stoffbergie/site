import { strict as assert } from "node:assert";
import { randomBytes } from "node:crypto";
import { test } from "vite-plus/test";
import { baseUrl, folder, newHome, runCli, uniqueName, visit } from "../helpers/site";

const PNG_1X1_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

async function mcp<T = Record<string, unknown>>(body: unknown, headers: Record<string, string> = {}) {
  const response = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body)
  });
  const text = await response.text();
  const parsed = JSON.parse(text) as { result?: T; error?: { code: number; message: string } };
  assert.ok(parsed.result !== undefined, text);
  return { status: response.status, headers: response.headers, result: parsed.result };
}

test("inline JSON multi-file deploy supports binary base64, rules, warnings, skipped dotfiles and hides config files on SPA", async () => {
  const response = await fetch(baseUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      spa: true,
      files: {
        "index.html": "<!doctype html><h1>Inline App</h1>",
        "404.html": "<!doctype html><h1>Missing</h1>",
        "logo.png": { base64: PNG_1X1_BASE64 },
        ".env": "SECRET=nope\n",
        ".well-known/security.txt": "Contact: https://example.com/security\n",
        _redirects: "/old /new 301\n/old%20page /new 301\n/loop /loop 301\n/a /b 301\n/b /a 301\n/proxy/* https://example.com/:splat 200\n/*/* /broken 301\n",
        _headers: "/*\nX-Unindented: ok\n  X-Inline-Test: ok\n  Set-Cookie: nope=1\n"
      }
    })
  });
  assert.equal(response.status, 201);
  const deployed = (await response.json()) as { id: string; url: string; link: string; skipped: string[]; warnings: string[] };
  assert.equal(deployed.link, deployed.url);
  assert.deepEqual(deployed.skipped, [".env"]);
  assert.ok(deployed.warnings.some((warning) => warning.includes("redirects to itself")));
  assert.ok(deployed.warnings.some((warning) => warning.includes("redirects in a loop")));
  assert.ok(deployed.warnings.some((warning) => warning.includes("proxy")));
  assert.ok(deployed.warnings.some((warning) => warning.includes("Set-Cookie")));
  assert.ok(deployed.warnings.some((warning) => warning.includes("only one *")));

  const redirect = await visit(deployed.url, "/old");
  assert.equal(redirect.status, 301);
  assert.equal(redirect.headers.location, "/new");

  const decodedRedirect = await visit(deployed.url, "/old%20page");
  assert.equal(decodedRedirect.status, 301);
  assert.equal(decodedRedirect.headers.location, "/new");

  for (const dropped of ["/loop", "/a", "/b"]) {
    const reply = await visit(deployed.url, dropped);
    assert.equal(reply.status, 200, `${dropped} self/loop redirect must be dropped`);
    assert.equal(reply.headers.location, undefined);
  }

  const png = await visit(deployed.url, "/logo.png");
  assert.equal(png.status, 200);
  assert.equal(png.headers["content-type"], "image/png");
  assert.equal(png.body.subarray(0, 4).toString("hex"), "89504e47");

  const spa = await visit(deployed.url, "/app/settings");
  assert.equal(spa.status, 200);
  assert.equal(spa.text, "<!doctype html><h1>Inline App</h1>");
  assert.equal(spa.headers["x-inline-test"], "ok");
  assert.equal(spa.headers["x-unindented"], "ok");
  assert.equal(spa.headers["set-cookie"], undefined);

  const wellKnown = await visit(deployed.url, "/.well-known/security.txt");
  assert.equal(wellKnown.status, 200);

  for (const hidden of ["/_redirects", "/_headers"]) {
    const reply = await visit(deployed.url, hidden);
    assert.doesNotMatch(reply.text, /X-Inline-Test|\/old \/new/, `${hidden} must never serve raw rule file contents`);
  }
  for (const hidden of ["/.env", "/.git/config"]) {
    const reply = await visit(deployed.url, hidden);
    assert.equal(reply.status, 404, `${hidden} must return 404 even with spa: true`);
  }
});

test("inline multipart/form-data uploads multiple nested files without the CLI", async () => {
  const form = new FormData();
  form.append("index.html", new Blob(["<!doctype html><h1>Multipart</h1>"], { type: "text/html" }), "index.html");
  form.append("assets/app.js", new Blob(["console.log(1);"], { type: "text/javascript" }), "app.js");
  form.append("spa", "true");

  const response = await fetch(baseUrl, { method: "POST", headers: { Accept: "application/json" }, body: form });
  assert.equal(response.status, 201);
  const deployed = (await response.json()) as { url: string; files: number };
  assert.equal(deployed.files, 2);
  assert.equal((await visit(deployed.url, "/")).text, "<!doctype html><h1>Multipart</h1>");
  assert.match(String((await visit(deployed.url, "/assets/app.js")).headers["content-type"]), /^text\/javascript/);
  assert.equal((await visit(deployed.url, "/dashboard")).status, 200);
});

test("remote MCP endpoint discovers tools, reports blocked-word errors, deploys, rolls back and cleans up", async () => {
  const discovery = await fetch(`${baseUrl}/.well-known/mcp.json`);
  assert.equal(discovery.status, 200);
  const meta = (await discovery.json()) as { endpoint: string; tools: string[] };
  assert.equal(meta.endpoint, `${baseUrl}/mcp`);
  assert.deepEqual(meta.tools, ["deploy_files", "list_sites", "point_site", "remove_site"]);

  const cors = await fetch(`${baseUrl}/mcp`, { method: "OPTIONS" });
  assert.equal(cors.status, 204);
  assert.equal(cors.headers.get("access-control-allow-origin"), "*");

  const methodNotAllowed = await fetch(`${baseUrl}/mcp`);
  assert.equal(methodNotAllowed.status, 405);
  assert.equal(methodNotAllowed.headers.get("allow"), "POST, OPTIONS");

  const init = await mcp<{ serverInfo: { name: string } }>({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } });
  assert.equal(init.status, 200);
  assert.equal(init.result.serverInfo.name, "site");

  const key = `site_${randomBytes(16).toString("hex")}`;
  const auth = { Authorization: `Bearer ${key}` };
  const name = uniqueName("mcp");

  const blocked = await mcp<{ isError: boolean; content: Array<{ text: string }> }>(
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "deploy_files", arguments: { name: "my-paypal-app", files: { "index.html": "<h1>No</h1>" } } } },
    auth
  );
  assert.equal(blocked.result.isError, true);
  assert.match(blocked.result.content[0].text, /contains blocked word "paypal"/);

  const v1 = await mcp<{ structuredContent: { id: string; link: string } }>(
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "deploy_files", arguments: { name, files: { "index.html": "<h1>MCP V1</h1>" } } } },
    auth
  );
  const v1Data = v1.result.structuredContent;
  assert.equal((await visit(v1Data.link, "/")).text, "<h1>MCP V1</h1>");

  const v2 = await mcp<{ structuredContent: { id: string; link: string } }>(
    { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "deploy_files", arguments: { name, files: { "index.html": "<h1>MCP V2</h1>" } } } },
    auth
  );
  const v2Data = v2.result.structuredContent;
  assert.equal((await visit(v2Data.link, "/")).text, "<h1>MCP V2</h1>");

  const rollback = await mcp<{ isError: boolean }>({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "point_site", arguments: { name, id: v1Data.id } } }, auth);
  assert.equal(rollback.result.isError, false);
  assert.equal((await visit(v1Data.link, "/")).text, "<h1>MCP V1</h1>");

  const removed = await mcp<{ structuredContent: { action: string; cacheTtlSeconds: number } }>(
    { jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "remove_site", arguments: { target: v2Data.id } } },
    auth
  );
  const removedData = removed.result.structuredContent;
  assert.equal(removedData.action, "deleted");
  assert.equal(removedData.cacheTtlSeconds, 300);

  const listed = await mcp<{ structuredContent: { deploys: Array<{ id: string }> } }>({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "list_sites", arguments: {} } }, auth);
  const listedData = listed.result.structuredContent;
  assert.deepEqual(
    listedData.deploys.map((entry) => entry.id),
    [v1Data.id]
  );
});

test("CLI --json includes deployLink, skipped dotfiles, rule warnings and rm cache note", async () => {
  const home = newHome();
  const root = folder({
    "index.html": "<h1>Private</h1>",
    ".env": "SECRET=1\n",
    _redirects: "/proxy/* https://example.com/:splat 200\n",
    _headers: "/*\n  Set-Cookie: nope=1\n"
  });
  const name = uniqueName("json-meta");

  const first = await runCli(["--no-copy", "--json", "-e", "-n", name, root], { home });
  assert.equal(first.code, 0, first.stderr);
  const deployed = JSON.parse(first.stdout) as { id: string; link: string; deployLink: string; skipped: string[]; warnings: string[] };
  assert.ok(deployed.link.includes(`${name}.site.localhost`) && deployed.link.includes("#"), deployed.link);
  assert.ok(deployed.deployLink.includes(`${deployed.id}.site.localhost`) && deployed.deployLink.includes("#"), deployed.deployLink);
  assert.deepEqual(deployed.skipped, [".env"]);
  assert.ok(deployed.warnings.some((warning) => warning.includes("proxy")));
  assert.ok(deployed.warnings.some((warning) => warning.includes("Set-Cookie")));

  const released = await runCli(["rm", "--json", name], { home });
  assert.equal(released.code, 0, released.stderr);
  const removed = await runCli(["rm", "--json", deployed.id], { home });
  assert.equal(removed.code, 0, removed.stderr);
  const rmData = JSON.parse(removed.stdout) as { action: string; cacheTtlSeconds: number; note: string };
  assert.equal(rmData.action, "deleted");
  assert.equal(rmData.cacheTtlSeconds, 300);
  assert.match(rmData.note, /5 minutes/);
});
