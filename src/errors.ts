/**
 * ZOOMINFO_ENRICHMENT_* extension-typed-binding error codes per spec §10.
 * Rule 1: extension-emitted errors in extension namespace.
 * Rule 2: ZOOMINFO_ENRICHMENT_* SCREAMING_SNAKE prefix.
 *
 * Platform errors (K9O_VALIDATION_ERROR, K9O_UNAUTHORIZED, K9O_FORBIDDEN,
 * K9O_BFF_INTERNAL_ERROR) are substrate-emitted and NOT redeclared here.
 */

export const ZOOMINFO_ERROR_CODE = {
  /** ZoomInfo rejected OAuth credential or refresh failed. */
  OAUTH_INVALID: "ZOOMINFO_ENRICHMENT_OAUTH_INVALID",

  /** ZoomInfo credit allocation exhausted. */
  CREDIT_EXHAUSTED: "ZOOMINFO_ENRICHMENT_CREDIT_EXHAUSTED",

  /** No ZoomInfo match for the given person or company. */
  RECORD_NOT_FOUND: "ZOOMINFO_ENRICHMENT_RECORD_NOT_FOUND",

  /** Inbound webhook HMAC-SHA256 mismatch. */
  WEBHOOK_SIGNATURE_INVALID: "ZOOMINFO_ENRICHMENT_WEBHOOK_SIGNATURE_INVALID",

  /** ZoomInfo API rate limit hit. */
  API_RATE_LIMITED: "ZOOMINFO_ENRICHMENT_API_RATE_LIMITED",

  /** OAuth credentials not configured at install. */
  CREDENTIALS_NOT_CONFIGURED: "ZOOMINFO_ENRICHMENT_CREDENTIALS_NOT_CONFIGURED",

  /** Required enrichment field missing (name+company or email). */
  MISSING_REQUIRED_FIELD: "ZOOMINFO_ENRICHMENT_MISSING_REQUIRED_FIELD",

  /** Intent signals disabled via feature flag. */
  INTENT_DISABLED: "ZOOMINFO_ENRICHMENT_INTENT_DISABLED",

  /** ZoomInfo returned a body that is not JSON. */
  API_ERROR: "ZOOMINFO_ENRICHMENT_API_ERROR",

  /** The platform's authenticated-send verb is not extension-callable yet. */
  CREDENTIAL_BROKER_UNAVAILABLE: "ZOOMINFO_ENRICHMENT_CREDENTIAL_BROKER_UNAVAILABLE",
} as const;

export type ZoomInfoErrorCode = (typeof ZOOMINFO_ERROR_CODE)[keyof typeof ZOOMINFO_ERROR_CODE];

export const ZOOMINFO_ERROR_HTTP_STATUS: Record<ZoomInfoErrorCode, number> = {
  ZOOMINFO_ENRICHMENT_OAUTH_INVALID: 403,
  ZOOMINFO_ENRICHMENT_CREDIT_EXHAUSTED: 429,
  ZOOMINFO_ENRICHMENT_RECORD_NOT_FOUND: 404,
  ZOOMINFO_ENRICHMENT_WEBHOOK_SIGNATURE_INVALID: 401,
  ZOOMINFO_ENRICHMENT_API_RATE_LIMITED: 429,
  ZOOMINFO_ENRICHMENT_CREDENTIALS_NOT_CONFIGURED: 403,
  ZOOMINFO_ENRICHMENT_MISSING_REQUIRED_FIELD: 400,
  ZOOMINFO_ENRICHMENT_INTENT_DISABLED: 403,
  ZOOMINFO_ENRICHMENT_API_ERROR: 502,
  ZOOMINFO_ENRICHMENT_CREDENTIAL_BROKER_UNAVAILABLE: 503,
};

export class ZoomInfoExtensionError extends Error {
  readonly code: ZoomInfoErrorCode;
  readonly httpStatus: number;

  constructor(code: ZoomInfoErrorCode, message: string) {
    super(message);
    this.name = "ZoomInfoExtensionError";
    this.code = code;
    this.httpStatus = ZOOMINFO_ERROR_HTTP_STATUS[code];
  }
}

/** Package-convention alias: the typed extension error. */
export const ExtensionError = ZoomInfoExtensionError;
export type ExtensionError = ZoomInfoExtensionError;
