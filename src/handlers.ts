/**
 * k9o-zoominfo-enrichment: BFF handler logic, free of module-level side
 * effects so it can be exercised with a fake client and a fake sender.
 *
 * No handler holds a ZoomInfo credential. Enrichment goes through the injected
 * AuthenticatedSender (src/outbound.ts); the retired install/configure hooks,
 * which used to accept and store credentials, refuse.
 */

import type { ExtensionClient } from "@k9o/extension-runtime";
import {
  validateContactInput,
  validateCompanyInput,
  validateDomain,
  contactCacheKey,
  companyCacheKey,
  type ContactEnrichInput,
  type CompanyEnrichInput,
} from "./validate.ts";
import { effectiveSettings, type ZoomInfoSettings } from "./settings.ts";
import { ZoomInfoExtensionError, ZOOMINFO_ERROR_CODE } from "./errors.ts";
import {
  enrichContact,
  enrichCompany,
  fetchIntentSignals,
  refusingSender,
  type AuthenticatedSender,
} from "./outbound.ts";

export type HandlerDeps = {
  k9o: Pick<ExtensionClient, "tables" | "audit">;
  sender?: AuthenticatedSender;
  /** Install settings. Unset: the spec defaults apply. Never read from a request or delivery body (see src/settings.ts). */
  settings?: Partial<ZoomInfoSettings>;
};

export type HandlerRequest = {
  body?: unknown;
  /** The gateway-set delivery id of a webhook; the event id when the payload carries none, so a redelivery upserts the same row. */
  deliveryId?: string;
};
export type HandlerResponse = { status: number; body: unknown };

/** Why every credential-handling entry point refuses. */
export const RETIRED_MESSAGE =
  "ZoomInfo install and configuration are retired until the platform's credential service is available. An extension may not hold a client_id/private key pair or a bearer token, so the token exchange and the authenticated send must run in the platform, which does not offer them yet (ruling 2026-10-10).";

export const CACHE_TABLE = "zoominfo_enrichment_cache";
export const JOB_CHANGES_TABLE = "zoominfo_job_changes";
export const CREDIT_TABLE = "zoominfo_credit_usage";

// ---------------------------------------------------------------------------
// Cache helpers
// ---------------------------------------------------------------------------

async function cacheGet(
  k9o: HandlerDeps["k9o"],
  cacheKey: string,
  ttlHours: number,
): Promise<Record<string, unknown> | null> {
  if (ttlHours === 0) return null;
  const { rows } = await k9o.tables.query(CACHE_TABLE, { cache_key: cacheKey }, { limit: 1 });
  const row = rows[0];
  if (!row) return null;
  const expiresAt = row["expires_at"] as string | undefined;
  if (expiresAt && new Date(expiresAt) < new Date()) return null;
  const result = row["result"];
  if (typeof result === "string") return JSON.parse(result) as Record<string, unknown>;
  return result as Record<string, unknown>;
}

async function cacheSet(
  k9o: HandlerDeps["k9o"],
  cacheKey: string,
  email: string | null,
  result: Record<string, unknown>,
  ttlHours: number,
): Promise<void> {
  const expiresAt = new Date(Date.now() + ttlHours * 3_600_000).toISOString();
  await k9o.tables.upsert(
    CACHE_TABLE,
    {
      cache_key: cacheKey,
      // Trimmed and lower-cased at the write point so per-subject erasure matches by exact email.
      email: email === null ? null : email.trim().toLowerCase(),
      result: JSON.stringify(result),
      cached_at: new Date().toISOString(),
      expires_at: expiresAt,
    },
    { conflictTarget: ["cache_key"] },
  );
}

// ---------------------------------------------------------------------------
// Credit tracking
// ---------------------------------------------------------------------------

async function recordCreditUsage(k9o: HandlerDeps["k9o"], endpoint: string, creditsUsed: number): Promise<void> {
  const today = new Date().toISOString().slice(0, 10);
  const existingRows = await k9o.tables.query(CREDIT_TABLE, { date: today }, { limit: 1 });
  const existing = existingRows.rows[0];
  const prev = typeof existing?.["credits_used"] === "number" ? (existing["credits_used"] as number) : 0;
  await k9o.tables.upsert(
    CREDIT_TABLE,
    { date: today, credits_used: prev + creditsUsed, last_endpoint: endpoint },
    { conflictTarget: ["date"] },
  );
}

// ---------------------------------------------------------------------------
// Retired hooks
// ---------------------------------------------------------------------------

function retired(): ZoomInfoExtensionError {
  return new ZoomInfoExtensionError(ZOOMINFO_ERROR_CODE.CREDENTIAL_BROKER_UNAVAILABLE, RETIRED_MESSAGE);
}

/** Retired: refuses. Used to store the client_id/private key pair. */
export async function handleEnable(..._args: unknown[]): Promise<never> {
  throw retired();
}

/** Retired: refuses. Used to store a replacement client_id/private key pair. */
export async function handleConfigure(..._args: unknown[]): Promise<never> {
  throw retired();
}

/** Purge: nothing credential-related is held; only emits the audit event. */
export async function handlePurge(deps: HandlerDeps): Promise<HandlerResponse> {
  await deps.k9o.audit.emit("extension.zoominfo-enrichment.install.removed", {});
  return { status: 200, body: { ok: true } };
}

// ---------------------------------------------------------------------------
// Enrichment handlers
// ---------------------------------------------------------------------------


export async function handleEnrichContact(req: HandlerRequest, deps: HandlerDeps): Promise<HandlerResponse> {
  const { k9o } = deps;
  const sender = deps.sender ?? refusingSender;
  const body = req.body as Record<string, unknown> | null;
  const settings = effectiveSettings(deps.settings);
  const ttlHours = settings.cacheTtlHours;
  const auditEnabled = settings.auditApiCallsEnabled;

  const rawContact: ContactEnrichInput = {};
  if (typeof body?.["firstName"] === "string") rawContact.firstName = body["firstName"];
  if (typeof body?.["lastName"] === "string") rawContact.lastName = body["lastName"];
  if (typeof body?.["company"] === "string") rawContact.company = body["company"];
  if (typeof body?.["email"] === "string") rawContact.email = body["email"];
  const input = validateContactInput(rawContact);

  // Cached only when the lookup was by email: the row's subject is that email, which erasure matches on.
  // Name + company lookups run per call, uncached.
  const cacheKey = contactCacheKey(input);
  const cacheEmail = input.email ? input.email.trim().toLowerCase() : null;
  if (cacheEmail) {
    const cached = await cacheGet(k9o, cacheKey, ttlHours);
    if (cached) return { status: 200, body: cached };
  }

  const result = await enrichContact(input, sender);
  await recordCreditUsage(k9o, "/enrich/contact", 1);

  if (cacheEmail && ttlHours > 0) await cacheSet(k9o, cacheKey, cacheEmail, result, ttlHours);

  if (auditEnabled) {
    await k9o.audit.emit("extension.zoominfo-enrichment.enrichment.completed", { type: "contact" });
  }

  return { status: 200, body: result };
}

export async function handleEnrichCompany(req: HandlerRequest, deps: HandlerDeps): Promise<HandlerResponse> {
  const { k9o } = deps;
  const sender = deps.sender ?? refusingSender;
  const body = req.body as Record<string, unknown> | null;
  const settings = effectiveSettings(deps.settings);
  const ttlHours = settings.cacheTtlHours;
  const auditEnabled = settings.auditApiCallsEnabled;

  const rawCo: CompanyEnrichInput = {};
  if (typeof body?.["domain"] === "string") rawCo.domain = body["domain"];
  if (typeof body?.["name"] === "string") rawCo.name = body["name"];
  const input = validateCompanyInput(rawCo);

  const cacheKey = companyCacheKey(input);
  const cached = await cacheGet(k9o, cacheKey, ttlHours);
  if (cached) return { status: 200, body: cached };

  const result = await enrichCompany(input, sender);
  await recordCreditUsage(k9o, "/enrich/company", 1);

  if (ttlHours > 0) await cacheSet(k9o, cacheKey, null, result, ttlHours);

  if (auditEnabled) {
    await k9o.audit.emit("extension.zoominfo-enrichment.enrichment.completed", { type: "company" });
  }

  return { status: 200, body: result };
}

export async function handleIntent(req: HandlerRequest, deps: HandlerDeps): Promise<HandlerResponse> {
  const { k9o } = deps;
  const sender = deps.sender ?? refusingSender;
  const body = req.body as Record<string, unknown> | null;
  const settings = effectiveSettings(deps.settings);
  const intentEnabled = settings.enableIntentSignals;

  if (!intentEnabled) {
    throw new ZoomInfoExtensionError(
      ZOOMINFO_ERROR_CODE.INTENT_DISABLED,
      "Buyer-intent signals are disabled. Enable via the enable_intent_signals feature flag.",
    );
  }

  const rawDomain = typeof body?.["domain"] === "string" ? body["domain"] : "";
  const ttlHours = settings.cacheTtlHours;
  const auditEnabled = settings.auditApiCallsEnabled;

  const domain = validateDomain(rawDomain);
  const cacheKey = `intent:${domain}`;
  const cached = await cacheGet(k9o, cacheKey, ttlHours);
  if (cached) return { status: 200, body: cached };

  const result = await fetchIntentSignals(domain, sender);
  await recordCreditUsage(k9o, "/enrich/intent", 1);

  if (ttlHours > 0) await cacheSet(k9o, cacheKey, null, result, ttlHours);

  if (auditEnabled) {
    await k9o.audit.emit("extension.zoominfo-enrichment.enrichment.completed", { type: "intent" });
  }

  return { status: 200, body: result };
}

// ---------------------------------------------------------------------------
// Inbound webhook (the gateway verifies the HMAC-SHA256 signature first)
// ---------------------------------------------------------------------------

export async function handleWebhookEvent(req: HandlerRequest, deps: HandlerDeps): Promise<HandlerResponse> {
  const { k9o } = deps;
  const rawBody = typeof req.body === "string" ? req.body : JSON.stringify(req.body);
  const payload = (typeof req.body === "object" ? req.body : JSON.parse(rawBody)) as Record<string, unknown>;

  const eventType = typeof payload["eventType"] === "string" ? payload["eventType"] : "job_change";
  const auditEventsEnabled = effectiveSettings(deps.settings).auditEventsEnabled;

  const jobChangeId = typeof payload["id"] === "string" ? payload["id"] : (req.deliveryId ?? `jc-${Date.now()}`);
  const contactId = typeof payload["contactId"] === "number" ? String(payload["contactId"]) : null;
  const companyId = typeof payload["companyId"] === "number" ? String(payload["companyId"]) : null;
  const newTitle = typeof payload["newJobTitle"] === "string" ? payload["newJobTitle"] : null;
  const newCompany = typeof payload["newCompanyName"] === "string" ? payload["newCompanyName"] : null;
  const prevTitle = typeof payload["previousJobTitle"] === "string" ? payload["previousJobTitle"] : null;
  const prevCompany = typeof payload["previousCompanyName"] === "string" ? payload["previousCompanyName"] : null;

  // a person's record needs the person's email as its subject, and a row with no subject is not stored.
  const emailRaw = typeof payload["email"] === "string" ? payload["email"] : typeof payload["contactEmail"] === "string" ? payload["contactEmail"] : "";
  const email = /^[^@\s]+@[^@\s]+$/.test(emailRaw.trim()) ? emailRaw.trim().toLowerCase() : null;

  if (email !== null) await k9o.tables.upsert(
    JOB_CHANGES_TABLE,
    {
      event_id: jobChangeId,
      event_type: eventType,
      email,
      contact_id: contactId,
      company_id: companyId,
      new_title: newTitle,
      new_company: newCompany,
      prev_title: prevTitle,
      prev_company: prevCompany,
      received_at: new Date().toISOString(),
    },
    { conflictTarget: ["event_id"] },
  );

  if (auditEventsEnabled) {
    await k9o.audit.emit("extension.zoominfo-enrichment.webhook.received", {
      event_type: eventType,
      has_contact: Boolean(contactId),
    });
  }

  return { status: 200, body: { ok: true } };
}
