import { describe, expect, test } from "bun:test";
import { manifest } from "../manifest.ts";

describe("zoominfo-enrichment permissions", () => {
  test("no permission has the qualifier `*` (a grant the code does not use is cut)", () => {
    const wildcard = manifest.permissions.filter((p) => p.qualifier === "*" || (Array.isArray(p.qualifier) && p.qualifier.includes("*")));
    expect(wildcard).toEqual([]);
  });
});

describe("zoominfo-enrichment tables grants", () => {
  test("no tables create or schema grant: nothing reads them, so they are not declared", () => {
    const tables = manifest.permissions.filter((p) => p.domain === "tables").map((p) => p.action).sort();
    expect(tables).toEqual(["read", "write"].map((a) => a));
  });
});
