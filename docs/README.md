# ZoomInfo Enrichment

ZoomInfo Enrichment stores the job-change events that ZoomInfo posts to your project, and exposes three routes that enrich a contact, a company or a domain through the ZoomInfo API with a per-key result cache and a daily credit counter. It connects to ZoomInfo in two directions: ZoomInfo posts signed job-change webhooks to the extension, and the extension hands enrichment requests to the platform's authenticated sender.

## Contents

1. [Quick start](#1-quick-start)
2. [What it does and does not do](#2-what-it-does-and-does-not-do)
3. [Requirements](#3-requirements)
4. [Install and configure](#4-install-and-configure)
5. [Troubleshooting](#5-troubleshooting)
6. [What it stores and where it sends data](#6-what-it-stores-and-where-it-sends-data)
7. [Limits](#7-limits)
8. [Placeholders](#8-placeholders)
9. [Where to go next](#9-where-to-go-next)

## 1. Quick start

The extension's working path is the job-change webhook; there is no SDK method for it.

1. Install the extension.
2. Enter a webhook signing secret for the path `/zoominfo-enrichment`.
3. Point a ZoomInfo job-change webhook at the ingress URL the gateway gives that path, signed with the same secret in `x-zoominfo-signature`.
4. Read the delivery in the table `zoominfo_job_changes` ([read-job-changes.ts](snippets/illustrative/read-job-changes.ts)).

To send a signed test delivery yourself:

Illustrative: shows the shape of the call. Replace the placeholders for your project.

`snippets/illustrative/job-change-delivery.sh`

```sh
# Send one signed job-change delivery to the webhook path /zoominfo-enrichment, as ZoomInfo does.
# Reads the signing secret from WEBHOOK_SIGNING_SECRET, the value set for the path.
: "${WEBHOOK_SIGNING_SECRET:?Set WEBHOOK_SIGNING_SECRET.}"

body='{"id":"<event-id>","eventType":"job_change","email":"<contact-email>","newJobTitle":"<new-job-title>","newCompanyName":"<new-company-name>"}'

# The gateway checks generic-hmac-sha256: the hex HMAC-SHA256 of the raw body, in x-zoominfo-signature.
signature="$(printf '%s' "$body" | openssl dgst -sha256 -hmac "$WEBHOOK_SIGNING_SECRET" | awk '{print $NF}')"

curl -i -X POST "<webhook-url>" \
  -H "Content-Type: application/json" \
  -H "x-zoominfo-signature: $signature" \
  --data-binary "$body"

# Status 200: { "ok": true }, whether or not a row was written.
```

## 2. What it does and does not do

ZoomInfo Enrichment:

- Receives ZoomInfo job-change webhooks on the path `/zoominfo-enrichment`. The gateway checks an HMAC-SHA256 signature in the `x-zoominfo-signature` header before the extension sees the delivery.
- Writes each delivery that carries an email address (`email` or `contactEmail`) to the table `zoominfo_job_changes`, keyed by event id. A redelivery of the same event id replaces the row; it adds none. A delivery without an email is answered `ok` and not stored.
- Serves `POST /enrich/contact` and `POST /enrich/company`. Each validates and normalises its input, looks in the result cache, and on a miss builds a request for ZoomInfo and hands it to the platform's authenticated sender under the role `zoominfo-api`.
- Caches a successful enrichment result per key in `zoominfo_enrichment_cache` (for 24 hours).
- Adds 1 to the day's counter in `zoominfo_credit_usage` for every enrichment call that returns.
- Serves `POST /hooks/purge`, which writes one audit event and returns `{ "ok": true }`.

ZoomInfo Enrichment does not:

- Complete an enrichment that is not in the cache. The packaged function wires no authenticated sender, so every uncached call to `/enrich/contact` or `/enrich/company` returns `503 ZOOMINFO_ENRICHMENT_CREDENTIAL_BROKER_UNAVAILABLE` and makes no network request. A call answered from the cache returns 200.
- Return intent signals. `POST /intent` always returns `403 ZOOMINFO_ENRICHMENT_INTENT_DISABLED`: intent signals are off, and no request value turns them on.
- Hold a ZoomInfo `client_id`, private key, JWT or any other credential, and has no install setting for one. `POST /hooks/enable` and `POST /hooks/configure` always return `503 ZOOMINFO_ENRICHMENT_CREDENTIAL_BROKER_UNAVAILABLE`.
- Read settings from the install or from a request. The platform offers an extension no install-settings reader, so the defaults in section 4 always apply. A `cache_ttl_hours`, `audit_api_calls_enabled` or `enable_intent_signals` in a request body is ignored.
- Write the `extension.zoominfo-enrichment.webhook.received` or `extension.zoominfo-enrichment.enrichment.completed` audit event. Both are off by default and nothing turns them on.
- Have a route for webhooks. The only receiver is the gateway's webhook ingress path `/zoominfo-enrichment`. A `POST /webhook` route does not exist.
- Choose which contacts to watch, filter by event type, or start a workflow when a job change arrives.
- Verify the webhook signature itself. The gateway verifies it, and the extension never holds the signing secret.
- Show a Console page or a settings dashboard. It declares no Console surface.
- Write to a CRM, score a lead or call another extension.

### Routes

The routes are served at `<gateway-url>/@<project-slug>/extensions/zoominfo-enrichment/api/zoominfo-enrichment<path>`. Every route is a `POST`.

| Route | What it does | Result |
|---|---|---|
| `/enrich/contact` | Enriches a person | 200 from the cache; otherwise 503 |
| `/enrich/company` | Enriches a company | 200 from the cache; otherwise 503 |
| `/intent` | Buyer-intent signals for a domain | Always 403 |
| `/hooks/purge` | Writes the removal audit event | 200 |
| `/hooks/enable` | Always refuses | 503 |
| `/hooks/configure` | Always refuses | 503 |

The webhook is not a route under this prefix. It is the ingress path `/zoominfo-enrichment`, delivered to the function `receive_webhook`. The extension declares the path; the URL that ZoomInfo posts to is the one the gateway gives that path for the install. The full request, response and error of each route is in the [API reference](api-reference.md).

## 3. Requirements

- A project with the extension installed and consent given for the permissions in section 4.
- To receive job-change events: a webhook signing secret for the path `/zoominfo-enrichment`, entered by the operator for the install. The extension never reads it.
- A ZoomInfo webhook subscription that posts job-change events to your project's ingress for that path, signed with the same secret in the header `x-zoominfo-signature`.
- To call the enrichment routes: a token the gateway accepts for the extension's runtime API in the project.

The extension declares no scope, credential role, Vault secret or plan feature of its own. The code does not state which role a route needs; the gateway applies its own rule for the runtime API.

## 4. Install and configure

Permissions the install asks you to consent to:

| Permission | Why |
|---|---|
| Subscribe to webhooks (`webhooks.subscribe`) for `zoominfo-job-change` | Declared by the manifest. |
| Read and write its own tables (`tables.read`, `tables.write`) | The extension uses the three tables in section 6. |

Webhook ingress, declared in the manifest:

| Field | Value |
|---|---|
| Path | `/zoominfo-enrichment` |
| Signature scheme | `generic-hmac-sha256` |
| Signature header | `x-zoominfo-signature` |
| Enabled | yes |
| Secret | set by the operator for this path; not named in the manifest and not readable by the extension |

The signature encoding (hex or base64) and the status the gateway returns for a bad signature are the gateway's. The extension does not state them.

Settings. The manifest declares three feature flags. The extension reads no install setting, so the default below is the value in force. Setting a flag on the install, or sending a value in a request, changes nothing.

| Name | Type | Default | Effect of the default |
|---|---|---|---|
| `audit_events_enabled` | boolean | `false` | No `extension.zoominfo-enrichment.webhook.received` event is written. |
| `audit_api_calls_enabled` | boolean | `false` | No `extension.zoominfo-enrichment.enrichment.completed` event is written. |
| `enable_intent_signals` | boolean | `false` | `POST /intent` returns `403 ZOOMINFO_ENRICHMENT_INTENT_DISABLED`. |

The cache lifetime is 24 hours. The manifest has no setting for it, and a `cache_ttl_hours` value in a request body is ignored.

## 5. Troubleshooting

| You see | Cause | Fix |
|---|---|---|
| `503 ZOOMINFO_ENRICHMENT_CREDENTIAL_BROKER_UNAVAILABLE` from `/enrich/contact` or `/enrich/company` | The key is not in the cache and the packaged function wires no authenticated sender. No request was made. | A retry returns the same error. Read the data from your own source; a call returns 200 only for a key that has a cached row. |
| `503 ZOOMINFO_ENRICHMENT_CREDENTIAL_BROKER_UNAVAILABLE` from `/hooks/enable` or `/hooks/configure` | The routes always refuse. | Do not call them. The install needs no call to start receiving webhooks. |
| `403 ZOOMINFO_ENRICHMENT_INTENT_DISABLED` | `POST /intent` always refuses: intent signals are off and no request value turns them on. | None. |
| `400 ZOOMINFO_ENRICHMENT_MISSING_REQUIRED_FIELD` | Contact: neither an email nor a name with a company. Company: neither domain nor name, or the domain is not a valid host name. | Send `email`, or `firstName` or `lastName` with `company`; send `domain` or `name`. |
| No row appears in `zoominfo_job_changes` | The gateway refused the delivery (signature), the body was not a JSON object, or it carried no email address. | Check the secret set for the path, the header `x-zoominfo-signature` and the `email` field. A non-object body returns `400`. |
| A job-change event overwrote an earlier row | The payload `id` or the delivery id matched an existing `event_id`. | Expected: a redelivery replaces the row, and `received_at` changes. |
| Rows have `contact_id` null | The payload's `contactId` is not a number. The extension stores only numeric ids. | Match the row by `email`. |
| `enrichment.completed` events are missing | The event is off and nothing turns it on. | None. |
| `webhook.received` events are missing | The event is off and nothing turns it on. | None. |
| A ZoomInfo error status other than 401, 403, 404 or 429 came back as 200 | The extension returns any parsed JSON body of another status as a success and caches it. | Check the body for ZoomInfo's own error fields before you use it. |

## 6. What it stores and where it sends data

Tables, in the schema `k9o_<proj_id>_ext_zoominfo_enrichment`:

**`zoominfo_job_changes`**: one row per event id. It holds the event id, the event type, the lower-case email, the ZoomInfo contact id and company id (only when the payload carries them as numbers), the new and previous title and company name, and the time of receipt. The rest of the payload is not stored. There is no retention job; rows stay until the tables are dropped.

**`zoominfo_enrichment_cache`**: one row per cache key. It holds the full ZoomInfo response object for that key, the time it was cached and the time it expires. Keys contain the lower-case email or the domain; a contact lookup by name and company is not cached. An expired row is not served and is not deleted; the next successful call for the same key replaces it.

**`zoominfo_credit_usage`**: one row per UTC date with a count and the last endpoint. It holds no personal data.

The extension's down migration drops the three tables.

Where it sends data: the extension makes no network request. It builds enrichment requests as `POST /enrich/contact` or `POST /enrich/company` under the role name `zoominfo-api`, and the packaged function has no sender for them, so it sends no data to ZoomInfo or any other host. No host needs allow-listing for the extension.

Audit events the extension writes are listed in the [API reference](api-reference.md#6-events-the-extension-writes). A `/hooks/purge` call does not delete any table row.

## 7. Limits

| Limit | Value |
|---|---|
| Cache lifetime | 24 hours |
| First name, last name | 100 characters each, longer values are cut |
| Company name (contact), company name (company enrichment) | 200 characters, longer values are cut |
| Email | 254 characters, cut; stored lower case |
| Domain | the pattern in the API reference; a leading `www.` is removed |
| Credits counted | 1 per call that returns, whatever ZoomInfo charges |
| Webhook body | a JSON object; anything else is refused with 400 |

The extension sets no rate limit, payload cap or page size of its own. A read of its tables returns what the platform's table API returns.

## 8. Placeholders

| Placeholder | Meaning |
|---|---|
| `<gateway-url>` | The base URL of the project's gateway. |
| `<project-slug>` | The project's slug. |
| `<operator-token>` | A token the gateway accepts for the extension's routes, read from the environment (`K9O_OPERATOR_TOKEN`). |
| `<contact-email>` | An email address of the person to enrich. |
| `<company-domain>` | A company domain such as a host name with no scheme. |
| `<project-id>` | The project's id. |
| `<zoominfo-contact-id>` | A ZoomInfo contact id, as it appears in `contact_id`. |
| `<path>` | A route path from section 2. |
| `<webhook-url>` | The address your gateway serves for the webhook path `/zoominfo-enrichment` |
| `WEBHOOK_SIGNING_SECRET` | Environment variable holding the signing secret of the path |
| `<event-id>` | The id of the test delivery |
| `<new-job-title>` | The job title in the test delivery |
| `<new-company-name>` | The company name in the test delivery |

## 9. Where to go next

- [Usage guide](usage-guide.md): receive a job change, read it back, enrich with a cache, handle the refusals, remove the extension.
- [API reference](api-reference.md): every route, webhook, table, setting, event and error.
