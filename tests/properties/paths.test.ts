import fc from "fast-check";
import { describe, expect, test } from "vite-plus/test";
import { checkIndex, validPath } from "../../src/pack";
import { byPathOf, parseRange, resolve, type ListedFile } from "../../src/resolve";
import { route } from "../../src/rules";

const encoder = new TextEncoder();
const segment = fc.oneof(
  fc.constantFrom(".", "..", "", "index.html", "index.htm", "a", "A", "é", "é", "__site", "_headers", "200.html", "404.html", "x.js", "%2e", "\\"),
  fc.string({ minLength: 1, maxLength: 6 }),
  fc.string({ unit: "grapheme", minLength: 1, maxLength: 4 })
);
const path = fc.array(segment, { minLength: 1, maxLength: 5 }).map((segments) => segments.join("/"));
const types = fc.constantFrom("text/html; charset=utf-8", "text/javascript; charset=utf-8", "image/png", "text/plain; charset=utf-8");

function listingOf(paths: string[], fileTypes: string[], spa: boolean) {
  const files: ListedFile[] = paths.map((path, position) => ({ path, type: fileTypes[position % fileTypes.length], length: 1 }));
  return { spa, files, byPath: byPathOf(files) };
}

describe("paths", () => {
  test("a pack index the Worker accepts only holds paths without empty, dot or dot-dot segments", () => {
    fc.assert(
      fc.property(fc.array(path, { minLength: 1, maxLength: 5 }), (paths) => {
        let offset = 0;
        const files = paths.map((path) => ({ path, offset: offset++, length: 1, type: "text/plain", gzip: false }));
        const check = checkIndex(encoder.encode(JSON.stringify({ spa: false, files })), files.length);
        if ("problem" in check) return;
        for (const file of check.index.files) {
          expect(validPath(file.path)).toBe(true);
          for (const part of file.path.split("/")) expect(["", ".", ".."]).not.toContain(part);
        }
      })
    );
  });

  test("resolving any request path names a file of the deploy, a same-site redirect, the listing, an icon or nothing", () => {
    fc.assert(
      fc.property(fc.uniqueArray(path, { minLength: 1, maxLength: 8 }), fc.array(types, { minLength: 1 }), fc.boolean(), path, (paths, fileTypes, spa, request) => {
        const listing = listingOf(paths.filter(validPath).length > 0 ? paths.filter(validPath) : ["a"], fileTypes, spa);
        const target = resolve(listing, `/${request}`);
        if (target.kind === "file") expect(target.number).toBeLessThan(listing.files.length);
        if (target.kind === "redirect") expect(target.path.startsWith("/")).toBe(true);
      })
    );
  });

  test("a folder asked for without its slash redirects to the folder", () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[a-z]{1,8}(\/[a-z]{1,8}){0,2}$/), (folder) => {
        const listing = listingOf([`${folder}/index.html`, "other.html"], ["text/html; charset=utf-8"], false);
        expect(resolve(listing, `/${folder}`)).toEqual({ kind: "redirect", path: `/${folder}/` });
      })
    );
  });

  test("a file is found under any letter case or Unicode form of its name, unless that spelling names another file", () => {
    fc.assert(
      fc.property(fc.uniqueArray(fc.stringMatching(/^[a-zA-Zé]{1,6}(\/[a-zA-Zé]{1,6}){0,2}\.txt$/), { minLength: 1, maxLength: 6 }), fc.nat(), fc.boolean(), (paths, pick, decompose) => {
        const listing = listingOf(paths, ["text/plain; charset=utf-8"], false);
        const wanted = paths[pick % paths.length];
        let asked = wanted.toUpperCase();
        if (decompose) asked = asked.normalize("NFD");
        const clashes = paths.filter((other) => other.normalize("NFC").toLowerCase() === wanted.normalize("NFC").toLowerCase());
        const target = resolve(listing, `/${asked}`);
        if (listing.byPath.has(asked)) return;
        if (clashes.length > 1) return;
        expect(target).toEqual({ kind: "file", number: paths.indexOf(wanted), status: 200 });
      })
    );
  });

  test("a byte range is always inside the file", () => {
    fc.assert(
      fc.property(fc.oneof(fc.nat(), fc.constant(Number.MAX_SAFE_INTEGER)), fc.option(fc.nat({ max: 1e12 })), fc.option(fc.nat({ max: 1e12 })), fc.constantFrom("", " "), (size, start, end, pad) => {
        const range = parseRange(`${pad}bytes=${start ?? ""}-${end ?? ""}${pad}`, size);
        if (range === null) return;
        expect(range.offset).toBeGreaterThanOrEqual(0);
        expect(range.length).toBeGreaterThan(0);
        expect(range.offset + range.length).toBeLessThanOrEqual(size);
      })
    );
  });

  test("redirect rules with a path destination never send a visitor to another origin", () => {
    fc.assert(
      fc.property(path, path, fc.constantFrom(301, 302, 307, 308), fc.boolean(), fc.boolean(), (from, request, status, force, privateSite) => {
        const rules = { redirects: [{ from: `/${from.replace(/^\/+/, "")}/*`, to: "/:splat", status: status as 301, force }], headers: [] };
        const url = new URL(`https://abc.site.localhost/${encodeURI(from)}/${encodeURI(request)}`);
        const listing = listingOf(["index.html"], ["text/html; charset=utf-8"], false);
        const routed = route(listing, rules, decodeURIComponent(url.pathname), url, { privateSite });
        if (routed.kind !== "redirect") return;
        expect(new URL(routed.location, url).origin).toBe(url.origin);
      })
    );
  });
});
