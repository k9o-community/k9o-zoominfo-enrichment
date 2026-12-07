/**
 * k9o-zoominfo-enrichment: B2B GTM enrichment Circuit connector.
 *
 * RETIRED credential handling: an extension holds
 * no ZoomInfo client_id/private key pair, JWT or other bearer token. The token
 * mint, the JWT cache and all credential storage are removed. The install and
 * configure hooks refuse; the enrichment operations (person, company, intent:
 * src/outbound.ts) build a path-relative request and hand it to an injected
 * AuthenticatedSender, which refuses with
 * ZOOMINFO_ENRICHMENT_CREDENTIAL_BROKER_UNAVAILABLE until the platform's
 * authenticated-send verb is extension-callable.
 *
 * PENDING platform support: no `requires` entry is declared because the shape
 * is not expressible. Role and need:
 *   - role:      zoominfo-api (the role src/outbound.ts sends under)
 *   - shape:     PENDING. The vendor credential is a client_id + private_key
 *                pair POSTed as a JSON body ({ "client_id", "private_key" })
 *                to https://api.zoominfo.com/authenticate, which returns a
 *                JWT (field `jwt`, or `access_token`; optional `expiresIn`
 *                seconds, nominal lifetime ~60 minutes, the old code refreshed
 *                5 minutes early and assumed 55 minutes when absent). That is
 *                NOT `oauth2_client_creds`. Candidates: `jws_private_key_jwt`
 *                (private-key based) or a new registry provider `zoominfo`.
 *                The OAuth provider registry holds only `salesforce`.
 *   - token use: `Authorization: Bearer <JWT>` on https://api.zoominfo.com
 *                (fixed vendor host, bound by the install; the extension sends
 *                path-relative requests only)
 *   - scopes/audience: none used by the code
 *   - on 401/403 the old code retried the token mint once; that retry is the
 *                platform's job now
 *   - operations that need it: enrichContact (POST /enrich/contact),
 *                enrichCompany (POST /enrich/company), fetchIntentSignals
 *                (POST /enrich/intent)
 *   - inbound:   job-change webhook HMAC-SHA256 (x-zoominfo-signature) is
 *                verified by the gateway (webhook_ingress); nothing in src/
 *                holds the webhook secret.
 *
 * KNOWN ISSUE (not changed, outside the allowed manifest edits): the
 * permissions list still declares `{ resource: "secrets", action: "read",
 * qualifier: "zoominfo_oauth_credential" }`. The official validator REFUSES it
 * (/permissions/6/domain), and it names a credential this package no longer
 * reads. It should be removed by whoever owns the permissions decision.
 *
 * No `hooks` are declared. The webhook is received by the sandbox function `receive_webhook` (src/background.ts), which the
 * manifest names as `runtime_api.function` (the gateway requires a host function whenever `webhook_ingress` is declared).
 *
 * Pricing: flat-rate $299/mo (15% platform cut).
 * Primary composition: Sales Lead Qualification Agent.
 *
 * Schema (k9o_<proj_id>_ext_zoominfo_enrichment):
 *   - zoominfo_enrichment_cache: cached enrichment results + TTL (contact lookups only when made by email; company and intent rows carry email NULL)
 *   - zoominfo_job_changes:      job-change events from webhooks, stored only when the payload names the contact's email
 *   - zoominfo_credit_usage:     per-day credit consumption counters
 */

import type { Manifest, Permission, FeatureFlagDeclaration } from "@k9o/extension-manifest";
import { MANIFEST_VERSION_V2_LAUNCH } from "@k9o/extension-manifest";

type SecretsPermission = {
  readonly resource: "secrets";
  readonly action: "read";
  readonly qualifier: string;
};

type ExtendedPermission = Permission | SecretsPermission;

type NumericFeatureFlag = {
  readonly key: string;
  readonly default: number | string[];
  readonly description: string;
  readonly scope: "project" | "extension" | "runtime";
};

type AnyFeatureFlag = FeatureFlagDeclaration | NumericFeatureFlag;

type ZoomInfoManifest = Omit<Manifest, "permissions" | "feature_flags"> & {
  readonly permissions: readonly ExtendedPermission[];
  readonly feature_flags?: readonly AnyFeatureFlag[];
  readonly webhook_ingress?: readonly {
    path: string;
    signature_scheme: string;
    signature_header: string;
    enabled: boolean;
  }[];
};

export const manifest: ZoomInfoManifest = {
  manifest_version: MANIFEST_VERSION_V2_LAUNCH,
  slug: "zoominfo-enrichment",
  name: "ZoomInfo Enrichment",
  version: "1.1.2",

  publisher: {
    name: "Kilimanjaro",
    url: "https://kilimanjaro.dev"
  },

  description:
    "ZoomInfo Enrichment: recorded job changes.",

  permissions: [
    { domain: "webhooks", action: "subscribe", qualifier: ["zoominfo-job-change"] },
    { domain: "tables", action: "read", qualifier: "_self" },
    { domain: "tables", action: "write", qualifier: "_self" },
  ],

  surfaces: {
    console: null,
    runtime_api: { function: "receive_webhook" },
    background_logic: {
      runtime_tier: "wasm",
      functions: [
        {
          name: "receive_webhook",
          runtime: "bun",
          tier: "sandbox",
          entry_point: "src/background.ts",
          description: "Receives the gateway-verified ZoomInfo job-change webhook and materialises it in zoominfo_job_changes.",
        },
      ],
    },
  },

  // ZoomInfo job-change event webhook: HMAC-SHA256 in the x-zoominfo-signature header. The gateway verifies it against the
  // per-path secret the operator sets; no secret is named here.
  webhook_ingress: [
    {
      path: "/zoominfo-enrichment",
      signature_scheme: "generic-hmac-sha256",
      signature_header: "x-zoominfo-signature",
      enabled: true,
    },
  ],

  schema: {
    tables: ["zoominfo_enrichment_cache", "zoominfo_job_changes", "zoominfo_credit_usage"],
    migrations: "./migrations/",
  },

  // Non-boolean settings are install configuration, not feature flags.
  // They are read from the request body by the handlers, which carry the defaults:
  //   cache_ttl_hours = 24
  //   job_change_event_types = ["job_change"]
  feature_flags: [
    {
      key: "audit_events_enabled",
      default: false,
      description: "Emit extension.zoominfo-enrichment.webhook.received audit events per inbound job-change event.",
      scope: "project",
    },
    {
      key: "audit_api_calls_enabled",
      default: false,
      description: "Emit extension.zoominfo-enrichment.enrichment.completed audit events per outbound API call.",
      scope: "project",
    },
    {
      key: "enable_intent_signals",
      default: false,
      description: "Enable buyer-intent signal retrieval via ZoomInfo Intent API.",
      scope: "project",
    },
  ] satisfies readonly AnyFeatureFlag[],

  // caches keyed by email are contact on the email. Name-based contact lookups are never cached.
  // BLOCKED (zoominfo_job_changes): the webhook payload this code reads carries no email (contactId is a ZoomInfo id), so there is no email subject to key erasure on. raw_payload is no longer stored.
  personal_data: [
    {
      table: "zoominfo_enrichment_cache",
      subject_kind: "contact",
      subject_column: "email",
      columns: [
        { name: "email", class: "contact" },
        { name: "cache_key", class: "content" },
        { name: "result", class: "content" },
      ],
    },
    {
      table: "zoominfo_job_changes",
      subject_kind: "contact",
      subject_column: "email",
      columns: [
        { name: "email", class: "contact" },
        { name: "contact_id", class: "identifier" },
        { name: "new_title", class: "content" },
        { name: "prev_title", class: "content" },
        { name: "new_company", class: "content" },
        { name: "prev_company", class: "content" },
      ],
    },
    { table: "zoominfo_credit_usage", no_personal_data: true },
  ],
  attribution: {
    built_by: "kilimanjaro",
    function_category: "data-enrichment",
  },

  listing: {
    tagline: "Recorded job changes.",
    documentation_url: "https://github.com/k9o-community/k9o-zoominfo-enrichment/docs/",
    description: `Job-change webhooks fire when a contact at a watched target account changes roles. Each event is materialised into the \`zoominfo_job_changes\` table where your own workflow can read it.`,
    categories_secondary: ["data-enrichment", "sales-intelligence", "intent-data"],
    keywords: ["zoominfo", "enrichment", "b2b", "intent", "job-change", "leads"],
    // app_icon_url, banner_url and preview_urls are not declared: the validator requires an https:// URL and the
    // `/brand/extensions/zoominfo-enrichment/...` paths are not one. Declare them with the real asset host once it exists.
  },
};
