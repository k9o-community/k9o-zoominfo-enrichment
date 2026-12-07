import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { manifest } from "../manifest.ts";

type Entry = {
  table: string;
  no_personal_data?: true;
  subject_kind?: string;
  subject_column?: string;
  columns?: { name: string; class: string }[];
  reviewed_columns?: { name: string; reason: string }[];
};
const PKG = join(import.meta.dir, "..");
const pd = ((manifest as unknown as { personal_data?: Entry[] }).personal_data ?? []);
const sql = readdirSync(join(PKG, "migrations"))
  .filter((f) => f.endsWith(".up.sql"))
  .sort()
  .map((f) => readFileSync(join(PKG, "migrations", f), "utf8"))
  .join("\n");

/** table -> column name -> declared type, parsed from each CREATE TABLE body. */
function parseTables(text: string): Map<string, Map<string, string>> {
  const out = new Map<string, Map<string, string>>();
  const re = /CREATE TABLE(?: IF NOT EXISTS)?\s+(\w+)\s*\(([\s\S]*?)\n\);/g;
  for (const m of text.matchAll(re)) {
    const cols = new Map<string, string>();
    for (const line of m[2]!.split("\n")) {
      const c = /^\s*(\w+)\s+([A-Za-z]+)/.exec(line);
      if (c && !/^(PRIMARY|UNIQUE|CHECK|FOREIGN|CONSTRAINT)$/i.test(c[1]!)) cols.set(c[1]!, c[2]!.toUpperCase());
    }
    out.set(m[1]!, cols);
  }
  return out;
}
const tables = parseTables(sql);
const COVERED = new Set(["JSON", "JSONB", "NUMERIC", "DECIMAL", "INET", "CIDR", "MONEY"]);

describe("personal_data covers the schema", () => {
  test("the migration parse found every manifest table", () => {
    expect([...tables.keys()].sort()).toEqual([...manifest.schema!.tables].sort());
  });

  test("exactly one entry per manifest table, and no other", () => {
    expect(pd.map((e) => e.table).sort()).toEqual([...manifest.schema!.tables].sort());
  });

  test("subject_column and every declared column exist in that table", () => {
    for (const e of pd) {
      const cols = tables.get(e.table)!;
      expect(cols).toBeDefined();
      if (e.subject_column) expect(cols.has(e.subject_column)).toBe(true);
      for (const c of e.columns ?? []) expect(cols.has(c.name)).toBe(true);
      for (const c of e.reviewed_columns ?? []) {
        expect(cols.has(c.name)).toBe(true);
        expect(c.reason.length).toBeGreaterThanOrEqual(1);
        expect(c.reason.length).toBeLessThanOrEqual(200);
      }
    }
  });

  test("every covered-type or email/phone column is in columns or reviewed_columns", () => {
    for (const e of pd) {
      const declared = new Set([...(e.columns ?? []).map((c) => c.name), ...(e.reviewed_columns ?? []).map((c) => c.name)]);
      for (const [name, type] of tables.get(e.table)!) {
        if (COVERED.has(type) || name === "email" || name === "phone") {
          expect({ table: e.table, column: name, declared: declared.has(name) }).toEqual({ table: e.table, column: name, declared: true });
        }
      }
    }
  });

  test("every entry is either no_personal_data or a contact table with a subject_column; none is external", () => {
    for (const e of pd) {
      if (e.no_personal_data) expect(e.subject_kind).toBeUndefined();
      else {
        expect(e.subject_kind).toBe("contact");
        expect(typeof e.subject_column).toBe("string");
      }
    }
  });

  test("a cache table's subject_column is the email column, never the composite cache_key", () => {
    for (const e of pd) expect(e.subject_column).not.toBe("cache_key");
    for (const e of pd) if (e.table.endsWith("cache") || e.table.endsWith("enrichments")) expect(e.subject_column).toBe("email");
  });

  test("tables create is not granted", () => {
    expect(manifest.permissions.some((p) => p.domain === "tables" && p.action === "create")).toBe(false);
  });

  test("runtime_api carries no prefix", () => {
    expect((manifest.surfaces as { runtime_api?: Record<string, unknown> }).runtime_api?.["prefix"]).toBeUndefined();
  });
});
