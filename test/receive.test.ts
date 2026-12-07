import { describe, expect, test } from "bun:test";
import { makeWebhookIngress, HookRejectedError } from "@k9o/extension-runtime";
import { registerReceiver, WEBHOOK_PATH } from "../src/receive.ts";
import { manifest } from "../manifest.ts";

type Upsert = { table: string; values: Record<string, unknown>; opts: { conflictTarget: string[] } };

function fakeClient() {
  const upserts: Upsert[] = [];
  const k9o = {
    tables: { async upsert(table: string, values: Record<string, unknown>, opts: { conflictTarget: string[] }) { upserts.push({ table, values, opts }); return { rows: [], rowCount: 1 }; } },
    audit: { async emit() {} },
  };
  return { k9o: k9o as never, upserts };
}

const CTX = { kind: "webhook", client: { pluginToken: "t" } };
const delivery = (over: Record<string, unknown> = {}) => ({ path: WEBHOOK_PATH, deliveryId: "d-1", scheme: "generic-hmac-sha256", body: "{}", ...over });

describe("zoominfo webhook receiver", () => {
  test("materialises a job change under the payload's event id", async () => {
    const f = fakeClient();
    const ingress = makeWebhookIngress();
    registerReceiver(ingress, () => f.k9o);
    const json = { id: "evt-7", eventType: "job_change", email: "Jo@Example.com", contactId: 42, companyId: 9, newJobTitle: "CTO", newCompanyName: "Acme", previousJobTitle: "VP", previousCompanyName: "Beta" };
    await ingress.dispatch(WEBHOOK_PATH, delivery({ json, body: JSON.stringify(json) }), CTX as never, "d-1");
    expect(f.upserts).toHaveLength(1);
    expect(f.upserts[0]!.table).toBe("zoominfo_job_changes");
    expect(f.upserts[0]!.opts).toEqual({ conflictTarget: ["event_id"] });
    expect(f.upserts[0]!.values).toMatchObject({ event_id: "evt-7", email: "jo@example.com", contact_id: "42", company_id: "9", new_title: "CTO", prev_company: "Beta" });
  });

  test("a payload with no id is keyed by the delivery id, so a redelivery hits the same row", async () => {
    const f = fakeClient();
    const ingress = makeWebhookIngress();
    registerReceiver(ingress, () => f.k9o);
    const json = { eventType: "job_change", contactId: 1, email: "a@b.co" };
    await ingress.dispatch(WEBHOOK_PATH, delivery({ json }), CTX as never, "d-1");
    await ingress.dispatch(WEBHOOK_PATH, delivery({ json }), CTX as never, "d-1");
    expect(f.upserts.map((u) => u.values.event_id)).toEqual(["d-1", "d-1"]);
  });

  test("a payload that names no contact email is not stored (no subject), and the webhook is still acknowledged", async () => {
    const f = fakeClient();
    const ingress = makeWebhookIngress();
    registerReceiver(ingress, () => f.k9o);
    const json = { id: "evt-8", eventType: "job_change", contactId: 42, newJobTitle: "CTO" };
    await ingress.dispatch(WEBHOOK_PATH, delivery({ json, body: JSON.stringify(json) }), CTX as never, "d-1");
    expect(f.upserts).toHaveLength(0);
  });

  test("parses the raw body when the gateway sent no parsed json", async () => {
    const f = fakeClient();
    const ingress = makeWebhookIngress();
    registerReceiver(ingress, () => f.k9o);
    await ingress.dispatch(WEBHOOK_PATH, delivery({ body: JSON.stringify({ id: "evt-9", email: "a@b.co" }) }), CTX as never, "d-1");
    expect(f.upserts[0]!.values.event_id).toBe("evt-9");
  });

  test("a body that is not a JSON object is refused with a 4xx the gateway does not retry, and writes nothing", async () => {
    const f = fakeClient();
    const ingress = makeWebhookIngress();
    registerReceiver(ingress, () => f.k9o);
    for (const d of [delivery({ json: [1, 2], body: "[1,2]" }), delivery({ body: "not json" }), delivery({ json: null, body: "null" })]) {
      const err = await ingress.dispatch(WEBHOOK_PATH, d, CTX as never, "d-1").catch((e) => e);
      expect(err).toBeInstanceOf(HookRejectedError);
      expect((err as HookRejectedError).status).toBe(400);
    }
    expect(f.upserts).toHaveLength(0);
  });

  test("the manifest declares exactly this path, names the host function, and grants tables write", () => {
    const m = manifest as unknown as Record<string, any>;
    expect(m.webhook_ingress.map((e: { path: string }) => e.path)).toEqual([WEBHOOK_PATH]);
    expect(m.surfaces.runtime_api.function).toBe("receive_webhook");
    expect(m.surfaces.background_logic.functions.map((f: { name: string; tier: string }) => [f.name, f.tier])).toEqual([["receive_webhook", "sandbox"]]);
    expect(m.permissions).toContainEqual({ domain: "tables", action: "write", qualifier: "_self" });
  });
});
