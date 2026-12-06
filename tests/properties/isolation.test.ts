import { randomBytes } from "node:crypto";
import { brotliCompressSync } from "node:zlib";
import fc from "fast-check";
import { describe, expect, test } from "vite-plus/test";
import { adminToken, idUrl, siteDomain, upload, visit } from "../helpers/site";

const runs = { numRuns: 15 };
let claimed = 0;
const claimableName = fc.stringMatching(/^[0-9]{4,8}$/).map((digits) => {
  claimed += 1;
  return `qz-${digits}-${claimed}-${process.pid}`;
});
const keyText = fc.stringMatching(/^[a-z0-9]{26,40}$/).map((tail) => `site_${tail}`);
const fileName = fc.stringMatching(/^[a-z][a-z0-9]{0,10}\.(html|txt|css|js)$/);
const contents = fc.uint8Array({ minLength: 1, maxLength: 2000 });

function bearer(key: string): Record<string, string> {
  return { authorization: `Bearer ${key}` };
}

async function deployFile(key: string | null, name: string, bytes: Uint8Array, query = ""): Promise<{ status: number; id: string; text: string }> {
  const headers = key === null ? {} : bearer(key);
  const reply = await upload(`/${encodeURIComponent(name)}${query}`, Buffer.from(bytes), headers, "PUT");
  let id = "";
  if (reply.status === 201) id = String(reply.headers["x-site-id"]);
  return { status: reply.status, id, text: reply.text };
}

function compactUpload(files: object[]): Buffer {
  const index = brotliCompressSync(Buffer.from(JSON.stringify({ spa: false, files })));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(index.byteLength);
  return Buffer.concat([Buffer.from("SITEPACK2\n"), length, index]);
}

describe("isolation", () => {
  test("one key can never remove, rename onto, release, claim or copy another key's site", async () => {
    await fc.assert(
      fc.asyncProperty(fc.uniqueArray(keyText, { minLength: 2, maxLength: 2 }), fileName, contents, claimableName, async ([owner, other], name, bytes, siteName) => {
        const original = await deployFile(owner, name, bytes, `?name=${siteName}`);
        expect(original.status).toBe(201);
        const mine = await deployFile(other, "mine.txt", new Uint8Array([1]));
        expect(mine.status).toBe(201);

        expect((await upload(`/deploys/${original.id}`, "", bearer(other), "DELETE")).status).toBe(403);
        expect((await upload(`/names/${siteName}`, "", bearer(other), "DELETE")).status).toBe(403);
        expect((await upload(`/names/${siteName}`, JSON.stringify({ id: mine.id }), bearer(other), "PUT")).status).toBe(409);
        expect((await upload(`/names/other-${siteName}`, JSON.stringify({ id: original.id }), bearer(other), "PUT")).status).toBe(404);
        expect((await deployFile(other, "x.txt", new Uint8Array([2]), `?name=${siteName}`)).status).toBe(409);
        const copy = await upload("/", compactUpload([{ path: name, length: bytes.byteLength, reuse: { id: original.id, file: 0 } }]), bearer(other), "POST");
        expect(copy.status).toBe(412);

        for (const label of [original.id, siteName]) {
          const served = await visit(idUrl(label), `/${name}`);
          expect(served.status).toBe(200);
          expect(Buffer.compare(served.body, Buffer.from(bytes))).toBe(0);
        }
      }),
      runs
    );
  });

  test("a deploy without a key gets an unowned id, cannot take a name and cannot copy earlier files", async () => {
    await fc.assert(
      fc.asyncProperty(fileName, contents, keyText, async (name, bytes, owner) => {
        const anonymous = await deployFile(null, name, bytes);
        expect(anonymous.status).toBe(201);
        expect(anonymous.id.startsWith("0")).toBe(true);
        const owned = await deployFile(owner, name, bytes);
        expect(owned.id.startsWith("0")).toBe(false);
        expect((await deployFile(null, name, bytes, "?name=some-name")).status).toBe(401);
        expect((await upload(`/deploys/${anonymous.id}`, "", bearer(owner), "DELETE")).status).toBe(403);
        const copy = await upload("/", compactUpload([{ path: name, length: bytes.byteLength, reuse: { id: owned.id, file: 0 } }]), {}, "POST");
        expect(copy.status).toBe(400);
      }),
      runs
    );
  });

  test("the takedown endpoints answer as unknown routes to anything but the token", async () => {
    const owner = randomBytes(32).toString("hex");
    const siteName = `qz-takedown-${process.pid}`;
    const named = await deployFile(`site_${randomBytes(16).toString("hex")}`, "index.html", new Uint8Array([1]), `?name=${siteName}`);
    expect(named.status).toBe(201);
    const token = { authorization: `Bearer ${adminToken}` };
    expect((await upload(`/deploys/${named.id}`, "", token, "GET")).status).toBe(200);
    expect((await upload(`/names/${siteName}`, "", token, "GET")).status).toBe(200);
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(
          fc.constant(""),
          fc.constant(`Bearer ${adminToken}x`),
          fc.constant(`Bearer ${adminToken.slice(1)}`),
          fc.constant(adminToken),
          keyText.map((key) => `Bearer ${key}`),
          fc.string()
        ),
        async (authorization) => {
          const headers: Record<string, string> = {};
          if (/^[\x20-\x7e]*$/.test(authorization) && authorization !== "") headers.authorization = authorization;
          for (const [method, path] of [
            ["PUT", `/blocked/${owner}`],
            ["DELETE", `/blocked/${owner}`],
            ["DELETE", `/owners/${owner}`],
            ["GET", `/deploys/${named.id}`],
            ["GET", `/names/${siteName}`]
          ]) {
            const reply = await upload(path, "", headers, method);
            expect(reply.status).toBe(404);
          }
        }
      ),
      runs
    );
  });
});

describe("served responses", () => {
  test("a site host never answers with the API, whatever the path or method", async () => {
    const site = await deployFile(null, "index.html", Buffer.from("<p>site</p>"));
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(site.id, "abcd2345", "no-such-name"),
        fc.constantFrom("GET", "POST", "PUT", "DELETE"),
        fc.constantFrom("/", "/list", "/names/x", "/deploys/abcd2345", "/robots.txt", "/index.html"),
        fc.constantFrom("", "."),
        async (label, method, path, trailing) => {
          const reply = await visit(`https://${label}.${siteDomain}${trailing}`, path, { method, headers: { authorization: "Bearer site_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" } });
          expect(reply.headers["x-frame-options"]).toBeUndefined();
          expect(reply.headers["content-security-policy"]).toBeUndefined();
          expect([200, 404, 405]).toContain(reply.status);
        }
      ),
      { numRuns: 60 }
    );
  });
});
