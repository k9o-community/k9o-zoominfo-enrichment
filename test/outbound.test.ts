import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { manifest } from "../manifest.ts";
import {
  enrichContact,
  enrichCompany,
  fetchIntentSignals,
  refusingSender,
  ZOOMINFO_API_ROLE,
  type AuthenticatedSender,
  type SenderRequest,
  type SenderResponse,
} from "../src/outbound.ts";
import {
  handleEnable,
  handleConfigure,
  handlePurge,
  handleEnrichContact,
  handleEnrichCompany,
  handleIntent,
  handleWebhookEvent,
  RETIRED_MESSAGE,
  CACHE_TABLE,
  CREDIT_TABLE,
  JOB_CHANGES_TABLE,
  type HandlerDeps,
} from "../src/handlers.ts";
import { verifyWebhookSignature } from "../src/validate.ts";
import { ZoomInfoExtensionError, ZOOMINFO_ERROR_CODE, ExtensionError } from "../src/errors.ts";

type Call = { role: string; request: SenderRequest };

function fakeSender(
  res: Partial<SenderResponse> | ((r: SenderRequest) => Partial<SenderResponse>),
): { sender: AuthenticatedSender; calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    sender: {
      async send(role, request) {
        calls.push({ role, request });
        const r = typeof res === "function" ? res(request) : res;
        return { status: 200, headers: {}, body: "{}", ...r };
      },
    },
  };
}

async function err(p: Promise<unknown>): Promise<ZoomInfoExtensionError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(ZoomInfoExtensionError);
    return e as ZoomInfoExtensionError;
  }
  throw new Error("expected rejection");
}

const json = (v: unknown) => JSON.stringify(v);
const SECRET_HEADERS = ["authorization", "x-api-key", "api-key", "x-zoominfo-signature", "cookie"];

import { SPEC_DEFAULT_SETTINGS } from "../src/settings.ts";

describe("enrichContact", () => {
  test("request shape (all fields)", async () => {
    const { sender, calls } = fakeSender({ body: json({ data: { id: 1 } }) });
    const out = await enrichContact(
      { firstName: "Alex", lastName: "Chen", company: "Acme", email: "a@acme.com" },
      sender,
    );
    expect(out).toEqual({ data: { id: 1 } });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.role).toBe(ZOOMINFO_API_ROLE);
    expect(ZOOMINFO_API_ROLE).toBe("zoominfo-api");
    const r = calls[0]!.request;
    expect(r.method).toBe("POST");
    expect(r.url).toBe("/enrich/contact");
    expect(r.headers).toEqual({ "Content-Type": "application/json" });
    expect(JSON.parse(r.body!)).toEqual({
      matchPersonInput: { firstName: "Alex", lastName: "Chen", companyName: "Acme", emailAddress: "a@acme.com" },
    });
    const names = Object.keys(r.headers!).map((h) => h.toLowerCase());
    for (const n of SECRET_HEADERS) expect(names).not.toContain(n);
    expect(r.url).not.toMatch(/^[a-z]+:\/\//i);
    expect(r.body).not.toContain("private_key");
  });

  test("omits absent fields", async () => {
    const { sender, calls } = fakeSender({});
    await enrichContact({ email: "a@acme.com" }, sender);
    expect(JSON.parse(calls[0]!.request.body!)).toEqual({ matchPersonInput: { emailAddress: "a@acme.com" } });
  });
});

describe("enrichCompany / fetchIntentSignals", () => {
  test("enrichCompany request shape", async () => {
    const { sender, calls } = fakeSender({});
    await enrichCompany({ domain: "acme.com", name: "Acme" }, sender);
    const r = calls[0]!.request;
    expect(calls[0]!.role).toBe("zoominfo-api");
    expect(r.method).toBe("POST");
    expect(r.url).toBe("/enrich/company");
    expect(JSON.parse(r.body!)).toEqual({ matchCompanyInput: { companyWebsite: "acme.com", companyName: "Acme" } });
    expect(r.headers).toEqual({ "Content-Type": "application/json" });
  });

  test("fetchIntentSignals request shape", async () => {
    const { sender, calls } = fakeSender({});
    await fetchIntentSignals("acme.com", sender);
    const r = calls[0]!.request;
    expect(calls[0]!.role).toBe("zoominfo-api");
    expect(r.method).toBe("POST");
    expect(r.url).toBe("/enrich/intent");
    expect(JSON.parse(r.body!)).toEqual({ companyWebsite: "acme.com" });
  });
});

describe("response / error mapping", () => {
  test("401 and 403 -> OAUTH_INVALID", async () => {
    for (const status of [401, 403]) {
      const e = await err(enrichContact({ email: "a@b.co" }, fakeSender({ status }).sender));
      expect(e.code).toBe(ZOOMINFO_ERROR_CODE.OAUTH_INVALID);
      expect(e.httpStatus).toBe(403);
    }
  });

  test("404 -> RECORD_NOT_FOUND", async () => {
    const e = await err(enrichCompany({ name: "x" }, fakeSender({ status: 404 }).sender));
    expect(e.code).toBe(ZOOMINFO_ERROR_CODE.RECORD_NOT_FOUND);
  });

  test("429 with a credit message -> CREDIT_EXHAUSTED; otherwise API_RATE_LIMITED", async () => {
    const a = await err(
      fetchIntentSignals("acme.com", fakeSender({ status: 429, body: json({ message: "Out of CREDITS" }) }).sender),
    );
    expect(a.code).toBe(ZOOMINFO_ERROR_CODE.CREDIT_EXHAUSTED);
    const b = await err(
      fetchIntentSignals("acme.com", fakeSender({ status: 429, body: json({ message: "slow down" }) }).sender),
    );
    expect(b.code).toBe(ZOOMINFO_ERROR_CODE.API_RATE_LIMITED);
    const c = await err(fetchIntentSignals("acme.com", fakeSender({ status: 429, body: "not json" }).sender));
    expect(c.code).toBe(ZOOMINFO_ERROR_CODE.API_RATE_LIMITED);
  });

  test("non-JSON body -> API_ERROR", async () => {
    const e = await err(enrichContact({ email: "a@b.co" }, fakeSender({ body: "<html>" }).sender));
    expect(e.code).toBe(ZOOMINFO_ERROR_CODE.API_ERROR);
  });

  test("other statuses return the parsed body (unchanged behaviour)", async () => {
    const out = await enrichContact({ email: "a@b.co" }, fakeSender({ status: 500, body: json({ e: 1 }) }).sender);
    expect(out).toEqual({ e: 1 });
  });
});

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

function fakeK9o(opts: { cached?: Record<string, unknown> | null } = {}) {
  const upserts: { table: string; row: Record<string, unknown> }[] = [];
  const audits: { event: string; data: unknown }[] = [];
  const k9o = {
    tables: {
      async query(table: string) {
        if (table === CACHE_TABLE && opts.cached) return { rows: [{ result: JSON.stringify(opts.cached) }] };
        return { rows: [] };
      },
      async upsert(table: string, row: Record<string, unknown>) {
        upserts.push({ table, row });
      },
    },
    audit: {
      async emit(event: string, data: unknown) {
        audits.push({ event, data });
      },
    },
  } as unknown as HandlerDeps["k9o"];
  return { k9o, upserts, audits };
}

describe("handlers", () => {
  test("handleEnrichContact: sends via the sender, records credit, caches", async () => {
    const f = fakeK9o();
    const { sender, calls } = fakeSender({ body: json({ hit: true }) });
    const res = await handleEnrichContact({ body: { email: "A@B.co" } }, { k9o: f.k9o, sender });
    expect(res).toEqual({ status: 200, body: { hit: true } });
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0]!.request.body!)).toEqual({ matchPersonInput: { emailAddress: "a@b.co" } });
    const tables = f.upserts.map((u) => u.table);
    expect(tables).toEqual([CREDIT_TABLE, CACHE_TABLE]);
    expect(f.upserts[0]!.row["last_endpoint"]).toBe("/enrich/contact");
    expect(f.upserts[1]!.row["email"]).toBe("a@b.co");
    expect(f.upserts[1]!.row["cache_key"]).toBe("contact:e:a@b.co");
  });

  test("handleEnrichContact: a name+company lookup is never cached and never reads the cache", async () => {
    const f = fakeK9o({ cached: { cached: true } });
    const { sender, calls } = fakeSender({ body: json({ hit: true }) });
    const body = { firstName: "Alex", lastName: "Chen", company: "Acme" };
    const res = await handleEnrichContact({ body }, { k9o: f.k9o, sender });
    expect(res.body).toEqual({ hit: true });
    expect(calls).toHaveLength(1);
    expect(f.upserts.map((u) => u.table)).toEqual([CREDIT_TABLE]);
  });

  test("handleEnrichCompany and handleIntent cache with email NULL", async () => {
    const f = fakeK9o();
    await handleEnrichCompany({ body: { domain: "acme.com" } }, { k9o: f.k9o, sender: fakeSender({ body: json({ ok: 1 }) }).sender });
    await handleIntent({ body: { domain: "acme.com" } }, { k9o: f.k9o, sender: fakeSender({ body: json({ ok: 1 }) }).sender, settings: { enableIntentSignals: true } });
    const rows = f.upserts.filter((u) => u.table === CACHE_TABLE).map((u) => u.row);
    expect(rows.map((r) => r["cache_key"])).toEqual(["company:d:acme.com", "intent:acme.com"]);
    for (const r of rows) expect(r["email"]).toBeNull();
  });

  test("handleEnrichContact: cache hit makes no call; ttl 0 disables cache write", async () => {
    const f = fakeK9o({ cached: { cached: true } });
    const { sender, calls } = fakeSender({});
    const res = await handleEnrichContact({ body: { email: "a@b.co" } }, { k9o: f.k9o, sender });
    expect(res.body).toEqual({ cached: true });
    expect(calls).toHaveLength(0);

    const f2 = fakeK9o();
    const s2 = fakeSender({ body: json({ ok: 1 }) });
    await handleEnrichCompany({ body: { domain: "acme.com" } }, { k9o: f2.k9o, sender: s2.sender, settings: { cacheTtlHours: 0 } });
    expect(f2.upserts.map((u) => u.table)).toEqual([CREDIT_TABLE]);
    expect(s2.calls[0]!.request.url).toBe("/enrich/company");
  });

  test("an install cache TTL of 0 bypasses a cached row and calls the sender", async () => {
    const f = fakeK9o({ cached: { cached: true } });
    const { sender, calls } = fakeSender({ body: json({ fresh: true }) });
    const res = await handleEnrichContact({ body: { email: "a@b.co" } }, { k9o: f.k9o, sender, settings: { cacheTtlHours: 0 } });
    expect(res.body).toEqual({ fresh: true });
    expect(calls).toHaveLength(1);
  });

  test("handleIntent: disabled flag throws INTENT_DISABLED before any call", async () => {
    const f = fakeK9o();
    const { sender, calls } = fakeSender({});
    const e = await err(handleIntent({ body: { domain: "acme.com" } }, { k9o: f.k9o, sender }));
    expect(e.code).toBe(ZOOMINFO_ERROR_CODE.INTENT_DISABLED);
    expect(calls).toHaveLength(0);
    const ok = await handleIntent(
      { body: { domain: "WWW.Acme.com" } },
      { k9o: f.k9o, sender: fakeSender({ body: json({ s: 1 }) }).sender, settings: { enableIntentSignals: true } },
    );
    expect(ok.status).toBe(200);
  });

  test("handlers never read a setting from the request body: the spec defaults apply and a body value changes nothing (spec §14)", async () => {
    expect(SPEC_DEFAULT_SETTINGS).toEqual({ cacheTtlHours: 24, auditEventsEnabled: false, auditApiCallsEnabled: false, enableIntentSignals: false });
    const f = fakeK9o({ cached: { cached: true } });
    const { sender, calls } = fakeSender({ body: json({ fresh: true }) });
    const cached = await handleEnrichContact({ body: { email: "a@b.co", cache_ttl_hours: 0, audit_api_calls_enabled: true } }, { k9o: f.k9o, sender });
    expect(cached.body).toEqual({ cached: true });
    expect(calls).toHaveLength(0);
    expect(f.audits).toHaveLength(0);
    const e = await err(handleIntent({ body: { domain: "acme.com", enable_intent_signals: true } }, { k9o: f.k9o, sender }));
    expect(e.code).toBe(ZOOMINFO_ERROR_CODE.INTENT_DISABLED);
    expect(calls).toHaveLength(0);
  });

  test("uncached enrichment with the default sender refuses and does no I/O", async () => {
    const realFetch = globalThis.fetch;
    let fetched = 0;
    globalThis.fetch = (async () => {
      fetched++;
      return new Response("{}");
    }) as unknown as typeof globalThis.fetch;
    try {
      const f = fakeK9o();
      const e = await err(handleEnrichContact({ body: { email: "a@b.co" } }, { k9o: f.k9o }));
      expect(e.code).toBe("ZOOMINFO_ENRICHMENT_CREDENTIAL_BROKER_UNAVAILABLE");
      expect(f.upserts).toHaveLength(0);
      const e2 = await err(refusingSender.send(ZOOMINFO_API_ROLE, { method: "POST", url: "/enrich/contact" }));
      expect(e2.code).toBe("ZOOMINFO_ENRICHMENT_CREDENTIAL_BROKER_UNAVAILABLE");
      const e3 = await err(enrichContact({ email: "a@b.co" }));
      expect(e3.code).toBe("ZOOMINFO_ENRICHMENT_CREDENTIAL_BROKER_UNAVAILABLE");
      expect((await err(enrichCompany({ name: "x" }))).code).toBe(ZOOMINFO_ERROR_CODE.CREDENTIAL_BROKER_UNAVAILABLE);
      expect((await err(fetchIntentSignals("acme.com"))).code).toBe(ZOOMINFO_ERROR_CODE.CREDENTIAL_BROKER_UNAVAILABLE);
      expect(fetched).toBe(0);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test("handleWebhookEvent materialises the job change and calls no workflow", async () => {
    const f = fakeK9o();
    const res = await handleWebhookEvent({ body: { id: "e1", email: "x@y.co", contactId: 7, companyId: 9, newJobTitle: "VP" } }, { k9o: f.k9o, settings: { auditEventsEnabled: true } });
    expect(res.status).toBe(200);
    expect(f.upserts[0]!.table).toBe(JOB_CHANGES_TABLE);
    expect(f.upserts[0]!.row["event_id"]).toBe("e1");
    expect(f.upserts[0]!.row["contact_id"]).toBe("7");
    expect("raw_payload" in f.upserts[0]!.row).toBe(false);
    expect(f.audits.map((a) => a.event)).toEqual(["extension.zoominfo-enrichment.webhook.received"]);
  });

  test("handleWebhookEvent never reads the audit flag from the body: the default is off and a body value changes nothing", async () => {
    const f = fakeK9o();
    await handleWebhookEvent({ body: { id: "e2", email: "x@y.co", audit_events_enabled: true } }, { k9o: f.k9o });
    expect(f.upserts).toHaveLength(1);
    expect(f.audits).toHaveLength(0);
    const g = fakeK9o();
    await handleWebhookEvent({ body: { id: "e3", email: "x@y.co", audit_events_enabled: false } }, { k9o: g.k9o, settings: { auditEventsEnabled: true } });
    expect(g.audits.map((a) => a.event)).toEqual(["extension.zoominfo-enrichment.webhook.received"]);
  });

  test("handlePurge emits the audit event and holds nothing", async () => {
    const f = fakeK9o();
    const res = await handlePurge({ k9o: f.k9o });
    expect(res.status).toBe(200);
    expect(f.audits.map((a) => a.event)).toEqual(["extension.zoominfo-enrichment.install.removed"]);
  });
});

describe("retired credential handling", () => {
  test("enable and configure reject with the typed code and message", async () => {
    for (const fn of [handleEnable, handleConfigure]) {
      const e = await err(fn({ body: { client_id: "x", client_secret: "y" } }));
      expect(e.code).toBe("ZOOMINFO_ENRICHMENT_CREDENTIAL_BROKER_UNAVAILABLE");
      expect(e.message).toBe(RETIRED_MESSAGE);
      expect(e.httpStatus).toBe(503);
    }
  });

  test("verifyWebhookSignature rejects (gateway verifies; no secret in the extension)", async () => {
    const e = await err(verifyWebhookSignature("{}", "sig", "secret"));
    expect(e.code).toBe(ZOOMINFO_ERROR_CODE.CREDENTIAL_BROKER_UNAVAILABLE);
  });

  test("ExtensionError alias is the typed error", () => {
    expect(ExtensionError).toBe(ZoomInfoExtensionError);
    expect(ZOOMINFO_ERROR_CODE.CREDENTIAL_BROKER_UNAVAILABLE).toBe("ZOOMINFO_ENRICHMENT_CREDENTIAL_BROKER_UNAVAILABLE");
  });

  test("no file in src/ mentions the retired credential vocabulary", () => {
    const dir = join(import.meta.dir, "..", "src");
    const files = readdirSync(dir).filter((f) => f.endsWith(".ts"));
    expect(files).toContain("outbound.ts");
    expect(files).not.toContain("auth.ts");
    for (const f of files) {
      const text = readFileSync(join(dir, f), "utf8");
      for (const word of ["kibo", "client_secret", "refresh_token", "Authorization", "process.env", "private_key", "api.zoominfo.com"]) {
        expect(`${f}:${word}:${text.includes(word)}`).toBe(`${f}:${word}:false`);
      }
    }
  });
});

describe("manifest: credential seam", () => {
  test("declares no hooks, and one webhookIngress entry that names no secret", () => {
    const m = manifest as unknown as Record<string, unknown>;
    expect(m["hooks"]).toBeUndefined();
    expect(m["webhookIngress"]).toBeUndefined();
    expect(m["webhook_ingress"]).toEqual([
      { path: "/zoominfo-enrichment", signature_scheme: "generic-hmac-sha256", signature_header: "x-zoominfo-signature", enabled: true },
    ]);
  });

  test("declares no requires: PENDING (client_id + private_key to a token URL is not oauth2_client_creds)", () => {
    const m = manifest as unknown as Record<string, unknown>;
    expect(m["requires"]).toBeUndefined();
    const text = readFileSync(join(import.meta.dir, "..", "manifest.ts"), "utf8");
    expect(text).toContain("PENDING platform support");
    expect(text).toContain("zoominfo-api");
    expect(text).toContain("jws_private_key_jwt");
    expect(text).toContain("https://api.zoominfo.com/authenticate");
  });
});
