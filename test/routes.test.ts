import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { manifest } from "../manifest.ts";
import * as main from "../src/main.ts";

describe("no module-load client, and per-request wiring", () => {
  test("main.ts never builds a client at import (it needs no K9O_PLUGIN_TOKEN)", () => {
    const src = readFileSync(join(import.meta.dir, "..", "src", "main.ts"), "utf8");
    expect(src).not.toMatch(/createExtensionClient\s*\(/);
  });

  test("registerRoutes registers every route and builds a client from each request's dispatch context", async () => {
    const registered = new Map<string, (req: { body?: unknown }, ctx: { client: { tag: string } }) => Promise<unknown>>();
    const bff = { handle: (p: string, h: never) => void registered.set(p, h) };
    const built: string[] = [];
    main.registerRoutes(bff as never, (ctx) => {
      built.push((ctx as unknown as { client: { tag: string } }).client.tag);
      const rows = async () => ({ rows: [] });
      return { tables: { query: rows, insert: rows, upsert: rows, update: rows, delete: rows }, audit: { emit: async () => {} } } as never;
    });
    expect([...registered.keys()]).toEqual([...main.ROUTE_PATHS]);
    for (const tag of ["frame-1", "frame-2"]) {
      for (const h of registered.values()) await h({ body: {} }, { client: { tag } }).catch(() => undefined);
    }
    expect(built).toContain("frame-1");
    expect(built).toContain("frame-2");
  });

  test("no BFF route accepts a webhook body: the only receiver is the gateway-verified webhookIngress path", () => {
    expect(main.ROUTE_PATHS as readonly string[]).not.toContain("/webhook");
    expect(main.ROUTE_PATHS as readonly string[]).not.toContain("/zoominfo-enrichment");
  });

  test("the manifest names the host function and grants table read and write on its own tables", () => {
    const m = manifest as unknown as Record<string, any>;
    expect(m.surfaces.runtime_api.function).toBe("receive_webhook");
    expect(m.surfaces.background_logic.functions.map((f: { name: string; tier: string }) => [f.name, f.tier])).toEqual([["receive_webhook", "sandbox"]]);
    expect(m.permissions).toContainEqual({ domain: "tables", action: "read", qualifier: "_self" });
    expect(m.permissions).toContainEqual({ domain: "tables", action: "write", qualifier: "_self" });
  });
});
