import { request as httpRequest } from "node:http";
import { gzipSync } from "node:zlib";
import fc from "fast-check";
import { describe, expect, test } from "vite-plus/test";
import { baseUrl, deploy, folder, idUrl, siteDomain, upload, visit } from "../helpers/site";

const runs = { numRuns: 10 };
const word = fc.stringMatching(/^[a-z][a-z0-9]{0,8}$/);
const keyText = fc.stringMatching(/^[a-z0-9]{26,40}$/).map((tail) => `site_${tail}`);
const lookalikes: Record<string, string[]> = { o: ["0"], l: ["1"], i: ["1"], e: ["3"], a: ["4"], s: ["5"], t: ["7"] };

function pack(files: { path: string; type: string; bytes: Buffer }[]): Buffer {
  let offset = 0;
  const index = { spa: false, files: files.map(({ path, type, bytes }) => ({ path, offset: (offset += bytes.byteLength) - bytes.byteLength, length: bytes.byteLength, type, gzip: false })) };
  const json = Buffer.from(JSON.stringify(index));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(json.byteLength);
  return Buffer.concat([Buffer.from("SITEPACK1\n"), length, json, ...files.map(({ bytes }) => bytes)]);
}

function uploadChunked(path: string, body: Buffer): Promise<number> {
  return new Promise((resolve, reject) => {
    const port = new URL(baseUrl).port;
    const request = httpRequest({ host: "127.0.0.1", port, path, method: "PUT", headers: { "transfer-encoding": "chunked" } }, (response) => {
      response.resume();
      response.on("end", () => resolve(response.statusCode ?? 0));
    });
    request.on("error", reject);
    request.end(body);
  });
}

async function deployFile(name: string, bytes: Buffer, headers: Record<string, string> = {}, query = ""): Promise<{ status: number; id: string }> {
  const reply = await upload(`/${encodeURIComponent(name)}${query}`, bytes, headers, "PUT");
  return { status: reply.status, id: String(reply.headers["x-site-id"] ?? "") };
}

describe("every bug fixed so far stays fixed for generated inputs", () => {
  test("revalidating with a weakened ETag answers 304 (#1)", async () => {
    await fc.assert(
      fc.asyncProperty(word, fc.uint8Array({ minLength: 1, maxLength: 3000 }), async (name, bytes) => {
        const site = await deployFile(`${name}.bin`, Buffer.from(bytes));
        const etag = String((await visit(idUrl(site.id), `/${name}.bin`)).headers.etag);
        expect((await visit(idUrl(site.id), `/${name}.bin`, { headers: { "if-none-match": `W/${etag}` } })).status).toBe(304);
      }),
      runs
    );
  });

  test("a folder asked for without its trailing slash redirects to the folder", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(word, { minLength: 1, maxLength: 3 }), async (segments) => {
        const path = segments.join("/");
        const { url } = await deploy(["--no-copy", folder({ [`${path}/index.html`]: "<p>folder</p>", "elsewhere.html": "<p>else</p>" })]);
        const reply = await visit(url, `/${path}?q=1`);
        expect(reply.status).toBe(308);
        expect(reply.headers.location).toBe(`/${path}/?q=1`);
      }),
      { numRuns: 5 }
    );
  });

  test("a pack whose content type could break the header is refused", async () => {
    await fc.assert(
      fc.asyncProperty(fc.stringMatching(/^[a-z]{1,8}$/), fc.oneof(fc.integer({ min: 0, max: 0x1f }), fc.constant(0x7f), fc.integer({ min: 0x80, max: 0x2fff })), async (base, code) => {
        const type = `text/${base}${String.fromCharCode(code)}x`;
        const reply = await upload("/", pack([{ path: "index.html", type, bytes: Buffer.from("hi") }]), {}, "POST");
        expect(reply.status).toBe(400);
      }),
      { numRuns: 20 }
    );
  });

  test("an upload without a Content-Length is refused before anything is stored", async () => {
    await fc.assert(
      fc.asyncProperty(fc.uint8Array({ minLength: 1, maxLength: 2000 }), async (bytes) => {
        expect(await uploadChunked("/page.html", Buffer.from(bytes))).toBe(411);
      }),
      runs
    );
  });

  test("every answer from the API host carries the security headers and asks not to be transformed", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("GET", "HEAD", "POST", "PUT", "DELETE", "PATCH"),
        fc.oneof(fc.constantFrom("/", "/robots.txt", "/sitemap.xml"), fc.webPath()),
        fc.boolean(),
        async (method, path, html) => {
          const headers: Record<string, string> = {};
          if (html) headers.accept = "text/html";
          const reply = await visit(`https://${siteDomain}`, path === "" ? "/" : path, { method, headers });
          expect(reply.headers["x-content-type-options"]).toBe("nosniff");
          expect(reply.headers["x-frame-options"]).toBe("DENY");
          expect(reply.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
          expect(reply.headers["cache-control"]).toContain("no-transform");
        }
      ),
      { numRuns: 40 }
    );
  });

  test("a new name that reads as an official word is refused however it is spelled", async () => {
    await fc.assert(
      fc.asyncProperty(
        keyText,
        fc.constantFrom("paypal", "google", "github", "stripe", "wallet", "login"),
        fc.array(fc.nat()),
        fc.stringMatching(/^[a-z]{0,4}$/),
        async (key, official, picks, tail) => {
          let spelled = "";
          for (const [position, letter] of official.split("").entries()) {
            const options = [letter, ...(lookalikes[letter] ?? [])];
            spelled += options[(picks[position] ?? 1) % options.length];
          }
          const reply = await deployFile("index.html", Buffer.from("x"), { authorization: `Bearer ${key}` }, `?name=${spelled}${tail}`);
          expect(reply.status).toBe(400);
        }
      ),
      { numRuns: 20 }
    );
  });

  test("any other origin can read a site with credentials, and a preflight is answered", async () => {
    const site = await deployFile("data.json", Buffer.from("{}"));
    await fc.assert(
      fc.asyncProperty(
        fc.webUrl().map((url) => new URL(url).origin),
        async (origin) => {
          const read = await visit(idUrl(site.id), "/data.json", { headers: { origin } });
          expect(read.headers["access-control-allow-origin"]).toBe(origin);
          expect(read.headers["access-control-allow-credentials"]).toBe("true");
          const preflight = await visit(idUrl(site.id), "/data.json", { method: "OPTIONS", headers: { origin, "access-control-request-method": "GET" } });
          expect(preflight.status).toBe(204);
          expect(preflight.headers["access-control-allow-origin"]).toBe(origin);
        }
      ),
      { numRuns: 20 }
    );
  });

  test("text that is not UTF-8 is never labelled UTF-8, and UTF-8 text always is", async () => {
    await fc.assert(
      fc.asyncProperty(fc.string({ minLength: 1, maxLength: 200 }), fc.uint8Array({ minLength: 1, maxLength: 50 }), async (text, latin) => {
        const legacy = Buffer.concat([Buffer.from(text.replace(/[^\x20-\x7e]/g, "")), Buffer.from([0xff]), Buffer.from(latin.map((byte) => 0xa0 + (byte % 0x5f))), Buffer.from(".")]);
        const legacySite = await deployFile("notes.txt", legacy);
        expect((await visit(idUrl(legacySite.id), "/notes.txt")).headers["content-type"]).toBe("text/plain");
        const utf8Site = await deployFile("notes.txt", Buffer.from(`${text.replace(/[^\x20-\x7e]/g, "")}é`));
        expect((await visit(idUrl(utf8Site.id), "/notes.txt")).headers["content-type"]).toBe("text/plain; charset=utf-8");
      }),
      runs
    );
  });

  test("every common kind of file is served with its standard content type", async () => {
    const standard: [string, string][] = [
      ["mjs", "text/javascript; charset=utf-8"],
      ["wasm", "application/wasm"],
      ["vtt", "text/vtt; charset=utf-8"],
      ["apng", "image/apng"],
      ["flac", "audio/flac"],
      ["m4a", "audio/mp4"],
      ["mov", "video/quicktime"],
      ["ics", "text/calendar; charset=utf-8"],
      ["rss", "application/rss+xml; charset=utf-8"],
      ["jsonld", "application/ld+json; charset=utf-8"],
      ["yaml", "text/yaml; charset=utf-8"],
      ["glb", "model/gltf-binary"],
      ["epub", "application/epub+zip"]
    ];
    await fc.assert(
      fc.asyncProperty(word, fc.constantFrom(...standard), fc.boolean(), async (name, [extension, type], upper) => {
        let file = `${name}.${extension}`;
        if (upper) file = `${name}.${extension.toUpperCase()}`;
        const site = await deployFile(file, Buffer.from("x"));
        expect((await visit(idUrl(site.id), `/${encodeURIComponent(file)}`)).headers["content-type"]).toBe(type);
      }),
      { numRuns: 20 }
    );
  });

  test(".well-known deploys at any depth while other dot-names stay behind", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(word, { maxLength: 2 }), word, word, async (depth, file, secret) => {
        const prefix = depth.map((segment) => `${segment}/`).join("");
        const { url } = await deploy([
          "--no-copy",
          folder({ "index.html": "x", [`${prefix}.well-known/${file}.txt`]: "public", [`${prefix}.${secret}/${file}.txt`]: "secret", [`.${secret}.env`]: "secret" })
        ]);
        expect((await visit(url, `/${prefix}.well-known/${file}.txt`)).text).toBe("public");
        expect((await visit(url, `/${prefix}.${secret}/${file}.txt`)).status).toBe(404);
        expect((await visit(url, `/.${secret}.env`)).status).toBe(404);
      }),
      { numRuns: 5 }
    );
  });

  test("a precompressed copy beside its file is left out and the file reaches every client intact", async () => {
    await fc.assert(
      fc.asyncProperty(word, fc.string({ minLength: 1, maxLength: 400 }), async (name, source) => {
        const script = `window.x = ${JSON.stringify(source)};`;
        const { url } = await deploy(["--no-copy", folder({ "about.html": "x", [`${name}.js`]: script, [`${name}.js.gz`]: gzipSync(script) })]);
        expect((await visit(url, `/${name}.js`, { headers: { "accept-encoding": "identity" } })).text).toBe(script);
        expect((await visit(url, `/${name}.js.gz`)).status).toBe(404);
      }),
      { numRuns: 5 }
    );
  });
});
