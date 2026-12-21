import { describe, expect, it } from "bun:test";
import { normalizeProfileData, parseProfileField } from "../../web/src/lib/profile-utils";

describe("profile JSON", () => {
  const item = { description: "Uses Bun" };

  it("accepts structured profiles and nested JSON from older stores", () => {
    const profile = { preferences: [item], patterns: [], workflows: [] };
    expect(normalizeProfileData(profile)).toEqual(profile);
    expect(normalizeProfileData(JSON.stringify(profile))).toEqual(profile);
    expect(parseProfileField(JSON.stringify(JSON.stringify([[item]])))).toEqual([item]);
  });

  it("does not invent profile items from malformed data", () => {
    expect(normalizeProfileData("{broken")).toBeNull();
    expect(parseProfileField('[{"description":"incomplete"')).toEqual([]);
    expect(parseProfileField([null, false, item])).toEqual([item]);
  });
});
