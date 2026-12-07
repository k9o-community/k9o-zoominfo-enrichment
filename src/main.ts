/**
 * k9o-zoominfo-enrichment: main entry point.
 *
 * Credential handling RETIRED. No extension holds
 * a ZoomInfo client_id/private key pair or bearer token. The token exchange
 * and the attaching of the token to calls belong to the platform; until its
 * authenticated-send verb is extension-callable, the install/configure hooks
 * refuse and the enrichment operations (src/outbound.ts) refuse with
 * ZOOMINFO_ENRICHMENT_CREDENTIAL_BROKER_UNAVAILABLE. Cached enrichment results
 * are still served; they involve no credential.
 *
 * BFF handlers:
 *   POST /enrich/contact    ZoomInfo person enrichment (name+company or email)
 *   POST /enrich/company    ZoomInfo company enrichment (domain or name)
 *   POST /intent            ZoomInfo buyer-intent signals for a domain
 *   POST /hooks/enable      retired: refuses
 *   POST /hooks/configure   retired: refuses
 *   POST /hooks/purge
 */

import type { BffNamespace, DispatchContext, ExtensionClient } from "@k9o/extension-runtime";
import {
  handleEnable,
  handleConfigure,
  handlePurge,
  handleEnrichContact,
  handleEnrichCompany,
  handleIntent,
} from "./handlers.ts";

// Outbound operations and seam (refuse by default).
export {
  enrichContact,
  enrichCompany,
  fetchIntentSignals,
  refusingSender,
  ZOOMINFO_API_ROLE,
  type AuthenticatedSender,
  type SenderRequest,
  type SenderResponse,
} from "./outbound.ts";



/** The routes this package serves. */
export const ROUTE_PATHS = ["/hooks/enable", "/hooks/configure", "/hooks/purge", "/enrich/contact", "/enrich/company", "/intent"] as const;

/**
 * Register the BFF routes on a `bff` namespace. Importing this module creates no client and registers nothing; the callback
 * client is built from each request's dispatch context, because the plugin token rides each frame and a load-time client goes
 * stale in a warm sandbox.
 */
export function registerRoutes(bff: BffNamespace, clientFor: (ctx: DispatchContext) => Pick<ExtensionClient, "tables" | "audit">): void {
  const depsFor = (ctx: DispatchContext) => {
    return { k9o: clientFor(ctx) };
  };

  bff.handle("/hooks/enable", async () => handleEnable());
  bff.handle("/hooks/configure", async () => handleConfigure());
  bff.handle("/hooks/purge", async (_req, ctx) => handlePurge(depsFor(ctx)));
  bff.handle("/enrich/contact", async (req, ctx) => handleEnrichContact(req, depsFor(ctx)));
  bff.handle("/enrich/company", async (req, ctx) => handleEnrichCompany(req, depsFor(ctx)));
  bff.handle("/intent", async (req, ctx) => handleIntent(req, depsFor(ctx)));
}
