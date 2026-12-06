import { brotliCompressSync } from "node:zlib";
import fc from "fast-check";
import { describe, expect, test } from "vite-plus/test";
import { idUrl, upload, visit } from "../helpers/site";

const sitePath = fc.oneof(fc.constantFrom("/", "/index.html", "/page", "/page/", "/missing.png", "/favicon.ico", "/__site/meta", "/a/b/c"), fc.webPath());

function indexUpload(magic: string, index: object, data: Buffer = Buffer.alloc(0)): Buffer {
  let json = Buffer.from(JSON.stringify(index));
  if (magic === "SITEPACK2\n") json = brotliCompressSync(json);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(json.byteLength);
  return Buffer.concat([Buffer.from(magic), length, json, data]);
}

describe("served responses and limits", () => {
  test("every GET or HEAD answer from a site keeps nosniff when it has a type and sets no cookie, whatever its header rules ask for", async () => {
    const lines = [
      { name: "X-Content-Type-Options" },
      { name: "Set-Cookie", value: "session=stolen; Domain=site.localhost" },
      { name: "Clear-Site-Data", value: "*" },
      { name: "X-Rule-Applied", value: "yes" }
    ];
    const home = Buffer.from("<p>home</p>");
    const page = Buffer.from("<p>page</p>");
    const files = [
      { path: "index.html", offset: 0, length: home.byteLength, type: "text/html; charset=utf-8", gzip: false },
      { path: "page.html", offset: home.byteLength, length: page.byteLength, type: "text/html; charset=utf-8", gzip: false }
    ];
    const rules = { redirects: [], headers: [{ path: "/*", headers: lines }] };
    const deployed = await upload("/", indexUpload("SITEPACK1\n", { spa: false, files, rules }, Buffer.concat([home, page])), {}, "POST");
    expect(deployed.status).toBe(201);
    const url = idUrl(String(deployed.headers["x-site-id"]));
    expect((await visit(url, "/index.html")).headers["x-rule-applied"]).toBe("yes");
    await fc.assert(
      fc.asyncProperty(sitePath, fc.constantFrom("GET", "HEAD"), async (path, method) => {
        const reply = await visit(url, path === "" ? "/" : path, { method });
        expect(reply.headers["set-cookie"]).toBeUndefined();
        expect(reply.headers["clear-site-data"]).toBeUndefined();
        if (reply.headers["content-type"] !== undefined) expect(reply.headers["x-content-type-options"]).toBe("nosniff");
      }),
      { numRuns: 40 }
    );
  });

  test("a pack listing more than 5000 files is refused in both formats", async () => {
    await fc.assert(
      fc.asyncProperty(fc.oneof(fc.constant(5001), fc.integer({ min: 5001, max: 5200 })), async (count) => {
        for (const magic of ["SITEPACK1\n", "SITEPACK2\n"]) {
          const files = Array.from({ length: count }, (_, number) => {
            if (magic === "SITEPACK2\n") return { path: `${number}.txt`, length: 0 };
            return { path: `${number}.txt`, offset: 0, length: 0, type: "text/plain", gzip: false };
          });
          const reply = await upload("/", indexUpload(magic, { spa: false, files }), {}, "POST");
          expect(reply.status).toBe(400);
          expect(reply.text).toMatch(/at most 5000 files/);
        }
      }),
      { numRuns: 4, examples: [[5001]] }
    );
  });
});
