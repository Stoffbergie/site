import fc from "fast-check";
import { describe, expect, test } from "vite-plus/test";
import { clientKey } from "../../src/app";

const group = fc.integer({ min: 0, max: 0xffff });

function written(groups: number[], zerosFrom: number, zerosTo: number, padded: boolean, upper: boolean): string {
  const texts = groups.map((value) => {
    let text = value.toString(16);
    if (padded) text = text.padStart(4, "0");
    if (upper) text = text.toUpperCase();
    return text;
  });
  const canCompress = zerosTo > zerosFrom && groups.slice(zerosFrom, zerosTo).every((value) => value === 0);
  if (!canCompress) return texts.join(":");
  return `${texts.slice(0, zerosFrom).join(":")}::${texts.slice(zerosTo).join(":")}`;
}

describe("rate limits", () => {
  test("every address in one IPv6 /64 shares a rate limit, however it is written, and other networks never do", () => {
    fc.assert(
      fc.property(
        fc.array(group, { minLength: 8, maxLength: 8 }),
        fc.array(group, { minLength: 4, maxLength: 4 }),
        fc.nat({ max: 8 }),
        fc.nat({ max: 8 }),
        fc.boolean(),
        fc.boolean(),
        (address, otherHost, from, length, padded, upper) => {
          const zeroed = address.map((value, position) => (position >= from && position < from + length ? 0 : value));
          const neighbour = [...zeroed.slice(0, 4), ...otherHost];
          const key = clientKey(written(zeroed, from, Math.min(8, from + length), padded, upper));
          expect(clientKey(written(neighbour, 0, 0, false, false))).toBe(key);
          const elsewhere = [...zeroed];
          elsewhere[3] = (elsewhere[3] + 1) % 0x10000;
          expect(clientKey(written(elsewhere, 0, 0, true, false))).not.toBe(key);
        }
      )
    );
  });

  test("IPv4 addresses are limited one by one", () => {
    fc.assert(
      fc.property(fc.ipV4(), fc.ipV4(), (left, right) => {
        expect(clientKey(left) === clientKey(right)).toBe(left === right);
      })
    );
  });
});
