/**
 * k9o-zoominfo-enrichment: outbound ZoomInfo operations behind the credential
 * seam.
 *
 * No code in this file reads, stores, mints, caches or forwards a vendor
 * credential. Every request is handed to an injected `AuthenticatedSender`
 * which mirrors the platform oracle verb `authenticated_send(role, request)`:
 * the extension builds the canonical request (method, path, headers, body);
 * the platform obtains the ZoomInfo token, attaches it inside its own
 * boundary, sends the request to the destination the install binds (never one
 * the extension names), and returns only the downstream response.
 *
 * That verb is not extension-callable yet, so the production default
 * (`refusingSender`) refuses every call with
 * ZOOMINFO_ENRICHMENT_CREDENTIAL_BROKER_UNAVAILABLE. It performs no network I/O.
 *
 * Operations: enrichContact, enrichCompany, fetchIntentSignals.
 */

import { ZoomInfoExtensionError, ZOOMINFO_ERROR_CODE } from "./errors.ts";
import type { ContactEnrichInput, CompanyEnrichInput } from "./validate.ts";

// ---------------------------------------------------------------------------
// Seam
// ---------------------------------------------------------------------------

/** Credential role name the install binds for ZoomInfo API calls. */
export const ZOOMINFO_API_ROLE = "zoominfo-api";

export type SenderRequest = {
  method: string;
  /** Path-relative request target (e.g. `/enrich/contact`). */
  url: string;
  headers?: Record<string, string>;
  body?: string;
};

export type SenderResponse = {
  status: number;
  headers: Record<string, string>;
  body: string;
};

/** Mirrors the oracle verb `authenticated_send(role, request)`. */
export interface AuthenticatedSender {
  send(role: string, request: SenderRequest): Promise<SenderResponse>;
}

/** Production default: refuses until the platform verb exists. */
export const refusingSender: AuthenticatedSender = {
  async send(): Promise<SenderResponse> {
    throw new ZoomInfoExtensionError(
      ZOOMINFO_ERROR_CODE.CREDENTIAL_BROKER_UNAVAILABLE,
      "ZoomInfo calls require the platform's authenticated-send verb, which is not available yet. " +
        "No request was made.",
    );
  },
};

// ---------------------------------------------------------------------------
// Request helper with centralised error mapping
// ---------------------------------------------------------------------------

function parseObject(text: string, path: string): Record<string, unknown> {
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new ZoomInfoExtensionError(
      ZOOMINFO_ERROR_CODE.API_ERROR,
      `ZoomInfo returned a non-JSON response at POST ${path}.`,
    );
  }
}

async function ziPost(
  sender: AuthenticatedSender,
  path: string,
  payload: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const res = await sender.send(ZOOMINFO_API_ROLE, {
    method: "POST",
    url: path,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

  if (res.status === 401 || res.status === 403) {
    throw new ZoomInfoExtensionError(ZOOMINFO_ERROR_CODE.OAUTH_INVALID, "ZoomInfo OAuth credential invalid or expired.");
  }
  if (res.status === 404) {
    throw new ZoomInfoExtensionError(ZOOMINFO_ERROR_CODE.RECORD_NOT_FOUND, "No ZoomInfo match found.");
  }
  if (res.status === 429) {
    let msg = "";
    try {
      const body = JSON.parse(res.body) as Record<string, unknown>;
      msg = String(body["message"] ?? "");
    } catch {
      // unparseable 429 body: treated as a plain rate limit
    }
    if (msg.toLowerCase().includes("credit")) {
      throw new ZoomInfoExtensionError(ZOOMINFO_ERROR_CODE.CREDIT_EXHAUSTED, "ZoomInfo credit allocation exhausted.");
    }
    throw new ZoomInfoExtensionError(ZOOMINFO_ERROR_CODE.API_RATE_LIMITED, "ZoomInfo API rate limit hit.");
  }

  return parseObject(res.body, path);
}

// ---------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------

/** POST /enrich/contact */
export async function enrichContact(
  input: ContactEnrichInput,
  sender: AuthenticatedSender = refusingSender,
): Promise<Record<string, unknown>> {
  const matchPersonInput: Record<string, unknown> = {};
  if (input.firstName) matchPersonInput["firstName"] = input.firstName;
  if (input.lastName) matchPersonInput["lastName"] = input.lastName;
  if (input.company) matchPersonInput["companyName"] = input.company;
  if (input.email) matchPersonInput["emailAddress"] = input.email;

  return ziPost(sender, "/enrich/contact", { matchPersonInput });
}

/** POST /enrich/company */
export async function enrichCompany(
  input: CompanyEnrichInput,
  sender: AuthenticatedSender = refusingSender,
): Promise<Record<string, unknown>> {
  const matchCompanyInput: Record<string, unknown> = {};
  if (input.domain) matchCompanyInput["companyWebsite"] = input.domain;
  if (input.name) matchCompanyInput["companyName"] = input.name;

  return ziPost(sender, "/enrich/company", { matchCompanyInput });
}

/** POST /enrich/intent */
export async function fetchIntentSignals(
  domain: string,
  sender: AuthenticatedSender = refusingSender,
): Promise<Record<string, unknown>> {
  return ziPost(sender, "/enrich/intent", { companyWebsite: domain });
}
