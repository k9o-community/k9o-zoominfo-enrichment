import { describe, expect, test } from "bun:test";
import { makeWebhookIngress } from "@k9o/extension-runtime";
import { CACHE_TABLE, JOB_CHANGES_TABLE, handleEnrichContact, handleWebhookEvent } from "../src/handlers.ts";
import { registerReceiver, WEBHOOK_PATH } from "../src/receive.ts";
import type { AuthenticatedSender } from "../src/outbound.ts";

type Upsert = { table: string; values: Record<string, unknown> };

function fakeClient() {
  const upserts: Upsert[] = [];
  const k9o = {
    tables: {
      async query() { return { rows: [], rowCount: 0, cursor: null }; },
      async upsert(table: string, values: Record<string, unknown>) { upserts.push({ table, values }); return { rows: [], rowCount: 1 }; },
    },
    audit: { async emit() {} },
  };
  return { k9o: k9o as never, upserts };
}

const sender: AuthenticatedSender = { async send() { return { status: 200, headers: {}, body: JSON.stringify({ data: { result: [] } }) }; } };

describe("zoominfo email columns are stored trimmed and lower-cased", () => {
  test("cache.email (contact enrichment by email)", async () => {
    const f = fakeClient();
    await handleEnrichContact({ body: { email: "  Mixed.Case@Acme.COM \t" } }, { k9o: f.k9o, sender, settings: { cacheTtlHours: 24 } });
    const rows = f.upserts.filter((u) => u.table === CACHE_TABLE);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.values["email"]).toBe("mixed.case@acme.com");
  });

  test("job_changes.email via handleWebhookEvent (email and contactEmail payload fields)", async () => {
    for (const payload of [{ id: "e1", email: "  Jo@Example.COM " }, { id: "e2", contactEmail: "\tJO@Example.com\n" }]) {
      const f = fakeClient();
      await handleWebhookEvent({ body: payload }, { k9o: f.k9o });
      const rows = f.upserts.filter((u) => u.table === JOB_CHANGES_TABLE);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.values["email"]).toBe("jo@example.com");
    }
  });

  test("job_changes.email via the webhook receiver", async () => {
    const f = fakeClient();
    const ingress = makeWebhookIngress();
    registerReceiver(ingress, () => f.k9o);
    const json = { id: "evt-9", eventType: "job_change", email: "  Padded.Name@Example.COM  " };
    await ingress.dispatch(WEBHOOK_PATH, { path: WEBHOOK_PATH, deliveryId: "d-1", scheme: "generic-hmac-sha256", body: JSON.stringify(json), json } as never, { kind: "webhook", client: { pluginToken: "t" } } as never, "d-1");
    expect(f.upserts[0]!.values["email"]).toBe("padded.name@example.com");
  });
});
