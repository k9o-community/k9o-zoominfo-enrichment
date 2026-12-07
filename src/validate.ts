/**
 * Input validation and sanitisation — anti-injection.
 * All user-supplied strings validated before interpolation into API request bodies.
 * PII (name, email, phone) normalised but never logged.
 */

import { ZoomInfoExtensionError, ZOOMINFO_ERROR_CODE } from "./errors.ts";

const DOMAIN_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/i;

export type ContactEnrichInput = {
  firstName?: string | undefined;
  lastName?: string | undefined;
  company?: string | undefined;
  email?: string | undefined;
};

export type CompanyEnrichInput = {
  domain?: string | undefined;
  name?: string | undefined;
};

export function validateContactInput(input: ContactEnrichInput): ContactEnrichInput {
  const { firstName, lastName, company, email } = input;
  const hasName = (firstName || lastName) && company;
  const hasEmail = Boolean(email);

  if (!hasName && !hasEmail) {
    throw new ZoomInfoExtensionError(
      ZOOMINFO_ERROR_CODE.MISSING_REQUIRED_FIELD,
      "Contact enrichment requires either email, or (firstName/lastName + company).",
    );
  }

  const out: ContactEnrichInput = {};
  if (firstName) out.firstName = firstName.trim().slice(0, 100);
  if (lastName) out.lastName = lastName.trim().slice(0, 100);
  if (company) out.company = company.trim().slice(0, 200);
  if (email) out.email = email.trim().toLowerCase().slice(0, 254);
  return out;
}

export function validateCompanyInput(input: CompanyEnrichInput): CompanyEnrichInput {
  const { domain, name } = input;
  if (!domain && !name) {
    throw new ZoomInfoExtensionError(
      ZOOMINFO_ERROR_CODE.MISSING_REQUIRED_FIELD,
      "Company enrichment requires domain or name.",
    );
  }
  const normDomain = domain ? domain.trim().toLowerCase().replace(/^www\./, "") : undefined;
  if (normDomain && !DOMAIN_RE.test(normDomain)) {
    throw new ZoomInfoExtensionError(ZOOMINFO_ERROR_CODE.MISSING_REQUIRED_FIELD, `Invalid domain format: "${normDomain}"`);
  }
  const out: CompanyEnrichInput = {};
  if (normDomain) out.domain = normDomain;
  if (name) out.name = name.trim().slice(0, 200);
  return out;
}

export function validateDomain(domain: string): string {
  const norm = domain.trim().toLowerCase().replace(/^www\./, "");
  if (!DOMAIN_RE.test(norm)) {
    throw new ZoomInfoExtensionError(ZOOMINFO_ERROR_CODE.MISSING_REQUIRED_FIELD, `Invalid domain format: "${norm}"`);
  }
  return norm;
}

export function contactCacheKey(input: ContactEnrichInput): string {
  if (input.email) return `contact:e:${input.email}`;
  return `contact:n:${(input.firstName ?? "").toLowerCase()}|${(input.lastName ?? "").toLowerCase()}|${(input.company ?? "").toLowerCase()}`;
}

export function companyCacheKey(input: CompanyEnrichInput): string {
  if (input.domain) return `company:d:${input.domain}`;
  return `company:n:${(input.name ?? "").toLowerCase()}`;
}

/**
 * Retired: refuses. Webhook signature verification needs the webhook secret,
 * which an extension may not hold; the gateway verifies the HMAC-SHA256
 * signature at runtime (webhookIngress) before routing to the handler.
 */
export async function verifyWebhookSignature(..._args: unknown[]): Promise<never> {
  throw new ZoomInfoExtensionError(
    ZOOMINFO_ERROR_CODE.CREDENTIAL_BROKER_UNAVAILABLE,
    "Webhook signature verification is performed by the gateway; an extension may not hold the webhook secret.",
  );
}
