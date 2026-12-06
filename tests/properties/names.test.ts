import fc from "fast-check";
import { describe, expect, test } from "vite-plus/test";
import { isDeployId, nameProblem, newNameProblem, randomId, siteLabel, unownedId } from "../../src/names";

const lookalike: Record<string, string[]> = { o: ["0"], l: ["1"], i: ["1"], e: ["3"], a: ["4"], s: ["5"], t: ["7"] };
const blockedWord = fc.constantFrom("paypal", "google", "apple", "github", "stripe", "login", "signin", "wallet", "password", "support");

describe("names", () => {
  test("owned deploy ids never start with the unowned prefix and unowned ones always do", () => {
    fc.assert(
      fc.property(fc.constant(null), () => {
        const owned = randomId();
        const unowned = unownedId();
        expect(isDeployId(owned)).toBe(true);
        expect(isDeployId(unowned)).toBe(true);
        expect(owned.startsWith("0")).toBe(false);
        expect(unowned.startsWith("0")).toBe(true);
        expect(nameProblem(owned)).not.toBeNull();
      }),
      { numRuns: 2000 }
    );
  });

  test("a new name that reads as a blocked word is refused however it is spelled", () => {
    fc.assert(
      fc.property(blockedWord, fc.array(fc.nat()), fc.array(fc.boolean()), fc.stringMatching(/^[a-z0-9]{0,6}$/), fc.stringMatching(/^[a-z0-9]{0,6}$/), (word, picks, hyphens, before, after) => {
        let spelled = "";
        for (const [position, letter] of word.split("").entries()) {
          const options = [letter, ...(lookalike[letter] ?? [])];
          spelled += options[(picks[position] ?? 0) % options.length];
          if (hyphens[position] && position < word.length - 1) spelled += "-";
        }
        const name = `${before}${spelled}${after}`;
        if (nameProblem(name) !== null) return;
        expect(newNameProblem(name)).not.toBeNull();
      })
    );
  });

  test("a new name is never a punycode label, which a browser may show as a lookalike in another script", () => {
    fc.assert(
      fc.property(fc.string({ unit: "grapheme", minLength: 1, maxLength: 8 }), (unicode) => {
        let label: string;
        try {
          label = new URL(`https://${unicode}.site.localhost`).hostname.split(".")[0];
        } catch {
          return;
        }
        if (!label.startsWith("xn--")) return;
        if (nameProblem(label) !== null) return;
        expect(newNameProblem(label)).not.toBeNull();
      })
    );
  });

  test("every host under the domain is a site host, however the host is written", () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[a-z0-9]{3,12}$/), fc.constantFrom("", "."), (label, trailing) => {
        const hostname = new URL(`https://${label}.site.localhost${trailing}/`).hostname;
        expect(siteLabel(hostname, "site.localhost")).toBe(label);
        expect(siteLabel(new URL(`https://site.localhost${trailing}/`).hostname, "site.localhost")).toBeNull();
      })
    );
  });
});
