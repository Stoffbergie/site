import fc from "fast-check";
import { describe, expect, test } from "vite-plus/test";
import { openToOtherOrigins, keepSiteDecisions, preflight } from "../../src/cors";
import { applyHeaderRules, checkRules, FIXED_HEADERS } from "../../src/rules";

const headerName = fc.oneof(
  fc.constantFrom(...FIXED_HEADERS, "Set-Cookie", "SET-COOKIE", "Cache-Control", "Access-Control-Allow-Origin", "Access-Control-Allow-Credentials", "X-Frame-Options", "Content-Type"),
  fc.stringMatching(/^[A-Za-z-]{1,12}$/)
);
const headerValue = fc.oneof(fc.constantFrom("*", "true", "no-store", "public, max-age=60", ":splat", "a=b; Domain=stoff.dev", ""), fc.stringMatching(/^[\x20-\x7e]{0,40}$/));
const pattern = fc.constantFrom("/*", "/", "/a/*", "/:page", "/a/:page/*", "/*.html");
const line = fc.record({ name: headerName, value: fc.option(headerValue, { nil: undefined }) }).map(({ name, value }) => (value === undefined ? { name } : { name, value }));
const headerRules = fc.array(fc.record({ path: pattern, headers: fc.array(line, { maxLength: 6 }) }), { maxLength: 6 });
const requestPath = fc.oneof(
  fc.constantFrom("/", "/a/b", "/a/x/y.html", "/index.html"),
  fc.string().map((text) => `/${text}`)
);

describe("headers", () => {
  test("no header rule sets or removes a fixed header", () => {
    fc.assert(
      fc.property(headerRules, requestPath, fc.boolean(), (headers, pathname, named) => {
        const checked = checkRules({ redirects: [], headers });
        if ("problem" in checked) return;
        const response = new Headers({ "X-Content-Type-Options": "nosniff", ETag: '"x"', "Content-Length": "1", Vary: "Accept-Encoding" });
        const before = [...response.entries()].filter(([name]) => FIXED_HEADERS.has(name));
        applyHeaderRules(response, checked.rules, pathname, named);
        expect([...response.entries()].filter(([name]) => FIXED_HEADERS.has(name))).toEqual(before);
        expect(response.has("set-cookie")).toBe(false);
      })
    );
  });

  test("a named host keeps revalidating whatever cache policy a site asks for", () => {
    fc.assert(
      fc.property(headerRules, requestPath, (headers, pathname) => {
        const checked = checkRules({ redirects: [], headers });
        if ("problem" in checked) return;
        const response = new Headers({ "Cache-Control": "no-cache, no-transform" });
        applyHeaderRules(response, checked.rules, pathname, true);
        const sent = response.get("cache-control") ?? "";
        expect(/(^|,)\s*(no-cache|no-store)\s*(,|$)/i.test(sent)).toBe(true);
      })
    );
  });

  test("the host only ever allows credentials for an echoed origin", () => {
    fc.assert(
      fc.property(
        fc.option(
          fc.oneof(
            fc.webUrl().map((url) => new URL(url).origin),
            fc.constant("null")
          )
        ),
        headerRules,
        requestPath,
        (origin, headers, pathname) => {
          const checked = checkRules({ redirects: [], headers });
          if ("problem" in checked) return;
          const init: Record<string, string> = {};
          if (origin !== null) init.origin = origin;
          const request = new Request("https://abc.site.localhost/", { headers: init });
          const response = new Response("x", { headers: { "Access-Control-Allow-Origin": "*" } });
          const decidedBySite = applyHeaderRules(response.headers, checked.rules, pathname, false);
          keepSiteDecisions(response, decidedBySite);
          openToOtherOrigins(request, response);
          const answers = [preflight(request)];
          if (!decidedBySite.includes("access-control-allow-credentials")) answers.push(response);
          for (const answer of answers) {
            if (answer.headers.get("access-control-allow-credentials") !== "true") continue;
            expect(answer.headers.get("access-control-allow-origin")).toBe(origin);
          }
        }
      )
    );
  });
});
