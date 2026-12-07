# ZoomInfo Enrichment usage guide

Tasks in the order you do them. For orientation, see the [README](README.md); for every field and error, see the [API reference](api-reference.md). Placeholders are listed in the README.

For: integrators and operators.

## Contents

1. [Receive a job change](#1-receive-a-job-change)
2. [Read the stored job changes](#2-read-the-stored-job-changes)
3. [Enrich a contact or a company](#3-enrich-a-contact-or-a-company)
4. [Ask for buyer-intent signals](#4-ask-for-buyer-intent-signals)
5. [Check the audit events](#5-check-the-audit-events)
6. [Rotate the webhook signing secret](#6-rotate-the-webhook-signing-secret)
7. [Stop it and remove its data](#7-stop-it-and-remove-its-data)
8. [Follow the data end to end](#8-follow-the-data-end-to-end)

## 1. Receive a job change

**Goal**: Get a ZoomInfo job-change event into the table `zoominfo_job_changes`.

**Before you start**: The extension is installed in the project. You have a webhook signing secret and a ZoomInfo webhook subscription of your own. No snippet belongs to this task: the delivery comes from ZoomInfo.

1. Enter the signing secret for the webhook path `/zoominfo-enrichment` on the install. The gateway holds it; the extension never reads it.
2. In ZoomInfo, point the job-change webhook at the install's ingress URL for the path `/zoominfo-enrichment`, signed with that secret. The gateway checks an HMAC-SHA256 signature in the header `x-zoominfo-signature`.
3. Let ZoomInfo deliver an event. The gateway hands the verified delivery to the function `receive_webhook`, which answers `200` with `{ "ok": true }`. Only a delivery that carries an email address (`email` or `contactEmail`) is stored.

**Check**: A row exists in `zoominfo_job_changes` whose `event_id` is the payload's `id`, or the delivery id when the payload has no string `id`.

**When it goes wrong**:

- No row and ZoomInfo reports a refusal: the secret on the install differs from the one ZoomInfo signs with. Set them equal.
- `400` from the receiver: the body is not a JSON object. Fix the sender.
- `contact_id` is null: the payload's `contactId` is not a number. Match the row by `email`.

**Next**: read the rows (task 2).

## 2. Read the stored job changes

**Goal**: Read the job changes for one ZoomInfo contact.

**Before you start**: Task 1 stored at least one row. You have a plugin token for the project with the extension's own tables granted.

1. Fill the placeholders and run the snippet. It queries `zoominfo_job_changes` by `contact_id` and prints each row's event id, new title, new company and receipt time.

`snippets/illustrative/read-job-changes.ts`

Illustrative: shows the shape of the call. Replace the placeholders for your project.

```ts
// Read recent job-change rows with the extension client. Run it inside a function or script that holds a plugin token
// for the project, with the extension's own tables granted to it.

import { createExtensionClient } from "@k9o/extension-runtime";

const k9o = createExtensionClient({
  context: {
    pluginToken: process.env["K9O_PLUGIN_TOKEN"] ?? "",
    baseUrl: "<gateway-url>",
    projectId: "<project-id>",
    projectSlug: "<project-slug>",
  },
});

const { rows } = await k9o.tables.query("zoominfo_job_changes", { contact_id: "<zoominfo-contact-id>" }, { limit: 50 });
for (const row of rows) {
  console.log(row["event_id"], row["new_title"], row["new_company"], row["received_at"]);
}
```

**Check**: The output lists the rows whose `contact_id` equals `<zoominfo-contact-id>`. A redelivered event appears once, with the later `received_at`.

**When it goes wrong**:

- No rows: the stored `contact_id` is null for that event (see task 1), or the id differs.
- A table access error: the token does not hold read access to the extension's tables.

**Next**: enrich a contact (task 3).

## 3. Enrich a contact or a company

**Goal**: Request the ZoomInfo record of a person or a company and see what the extension returns.

**Before you start**: The extension is installed and you hold a token the gateway accepts for its routes. A call returns 200 only when the key has a live row in `zoominfo_enrichment_cache`. An uncached call returns `503 ZOOMINFO_ENRICHMENT_CREDENTIAL_BROKER_UNAVAILABLE` and makes no request: the packaged function wires no authenticated sender.

1. Send the contact request. It needs an email, or a first or last name with a company. The extension trims and lower-cases the input, builds the cache key `contact:e:<email>`, and reads the cache. A lookup by name and company does not use the cache.

`snippets/illustrative/enrich-contact.sh`

Illustrative: shows the shape of the call. Replace the placeholders for your project.

```sh
# Illustrative: shows the shape of the call. Replace the placeholders for your project.
# Enrich one contact by email. Reads the access token from K9O_OPERATOR_TOKEN.
curl -i -X POST "<gateway-url>/@<project-slug>/extensions/zoominfo-enrichment/api/zoominfo-enrichment/enrich/contact" \
  -H "Authorization: Bearer $K9O_OPERATOR_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
  "email": "<contact-email>"
}'

# Status 200: The body is the ZoomInfo response object, unchanged.
# Code ZOOMINFO_ENRICHMENT_CREDENTIAL_BROKER_UNAVAILABLE: The extension cannot send to ZoomInfo from this project; a retry returns the same error.
# Code ZOOMINFO_ENRICHMENT_RECORD_NOT_FOUND: No ZoomInfo match for this contact.
```

2. Send the company request. It needs a domain or a name. A leading `www.` is removed from the domain, and an invalid host name returns `400 ZOOMINFO_ENRICHMENT_MISSING_REQUIRED_FIELD`.

`snippets/illustrative/enrich-company.sh`

Illustrative: shows the shape of the call. Replace the placeholders for your project.

```sh
# Illustrative: shows the shape of the call. Replace the placeholders for your project.
# Enrich one company by domain. Reads the access token from K9O_OPERATOR_TOKEN.
curl -i -X POST "<gateway-url>/@<project-slug>/extensions/zoominfo-enrichment/api/zoominfo-enrichment/enrich/company" \
  -H "Authorization: Bearer $K9O_OPERATOR_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
  "domain": "<company-domain>"
}'

# Code ZOOMINFO_ENRICHMENT_MISSING_REQUIRED_FIELD: Neither domain nor name was sent, or the domain is not a valid host name.
```

**Check**: A cache hit returns the stored ZoomInfo object with status 200 and adds nothing to `zoominfo_credit_usage`. A refusal returns the code and status in the API reference and writes no row.

**When it goes wrong**:

- `503 ZOOMINFO_ENRICHMENT_CREDENTIAL_BROKER_UNAVAILABLE`: the key is not cached. A retry returns the same error.
- `400 ZOOMINFO_ENRICHMENT_MISSING_REQUIRED_FIELD`: send the fields named in the API reference.
- A 200 whose body carries a ZoomInfo error: the extension returns the parsed body of any status other than 401, 403, 404 and 429 as a success.

**Next**: ask for intent signals (task 4).

## 4. Ask for buyer-intent signals

**Goal**: Send an intent request and handle the answer.

**Before you start**: As for task 3.

1. Send the request with a domain. Intent signals are off: the route returns `403 ZOOMINFO_ENRICHMENT_INTENT_DISABLED` for every request, before it validates the domain or reads the cache. No request value turns them on, and nothing is sent to ZoomInfo.

`snippets/illustrative/get-intent-signals.sh`

Illustrative: shows the shape of the call. Replace the placeholders for your project.

```sh
# Illustrative: shows the shape of the call. Replace the placeholders for your project.
# Ask for buyer-intent signals for a domain. Reads the access token from K9O_OPERATOR_TOKEN.
# The route returns 403 ZOOMINFO_ENRICHMENT_INTENT_DISABLED for every request: intent signals are off and no request value turns them on.
curl -i -X POST "<gateway-url>/@<project-slug>/extensions/zoominfo-enrichment/api/zoominfo-enrichment/intent" \
  -H "Authorization: Bearer $K9O_OPERATOR_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
  "domain": "<company-domain>"
}'

# Code ZOOMINFO_ENRICHMENT_INTENT_DISABLED: Intent signals are off for the install; a retry returns the same error.
```

**Check**: The status is 403 and the body's `code` is `ZOOMINFO_ENRICHMENT_INTENT_DISABLED`. No table changes.

**When it goes wrong**: A body field such as `enable_intent_signals` does not change the answer. The route ignores the body.

**Next**: check the audit events (task 5).

## 5. Check the audit events

**Goal**: Know which audit events the extension writes.

**Before you start**: The extension is installed.

1. Call `POST /hooks/purge` only when you remove the extension (task 7). It writes `extension.zoominfo-enrichment.install.removed`.
2. The events `extension.zoominfo-enrichment.enrichment.completed` and `extension.zoominfo-enrichment.webhook.received` are not written: `audit_api_calls_enabled` and `audit_events_enabled` are `false`, and no install or request value changes them.

**Check**: The audit record shows no `enrichment.completed` or `webhook.received` event after a delivery or an enrichment call.

**When it goes wrong**: You expect an event after a call: the extension writes none. Read the stored rows instead (tasks 1 and 2).

**Next**: rotate the webhook secret (task 6).

## 6. Rotate the webhook signing secret

**Goal**: Replace the secret that signs ZoomInfo deliveries without storing a delivery signed with the old one.

**Before you start**: Task 1 works.

1. Set the new secret for the path `/zoominfo-enrichment` on the install.
2. Set the same secret on the ZoomInfo webhook.
3. Let ZoomInfo deliver an event.

**Check**: A new row, or an updated `received_at`, appears in `zoominfo_job_changes`.

**When it goes wrong**: Deliveries between the two changes fail the signature check at the gateway and write nothing. ZoomInfo's redelivery behaviour is its own; a redelivered event with the same `id` replaces the row.

**Next**: stop it (task 7).

## 7. Stop it and remove its data

**Goal**: Stop receiving job changes and remove the stored data.

**Before you start**: You know whether you need the rows: removal drops them.

1. Remove the ZoomInfo webhook subscription, or the secret for the path, so no further delivery is accepted.
2. Call `POST /hooks/purge`. It writes `extension.zoominfo-enrichment.install.removed` and returns `{ "ok": true }`. It deletes no row.
3. Uninstall the extension. The extension's down migration drops `zoominfo_enrichment_cache`, `zoominfo_job_changes` and `zoominfo_credit_usage`.

**Check**: The audit record shows the removal event, and the three tables are absent after uninstall.

**When it goes wrong**: Rows remain after `POST /hooks/purge`: the route does not delete rows; the down migration does.

**Next**: none.

## 8. Follow the data end to end

**Goal**: Know what arrives, where it is stored and what leaves.

**Arrives**:

- A ZoomInfo job-change delivery on the ingress path `/zoominfo-enrichment`, after the gateway verifies the signature. For a delivery with an email address, the extension writes one row to `zoominfo_job_changes`; it returns `{ "ok": true }`.
- An enrichment request on `/enrich/contact` or `/enrich/company`. A request on `/intent` is refused with 403.

**Stored**:

- `zoominfo_job_changes`: the email address and the mapped fields. The rest of the payload is not stored.
- `zoominfo_enrichment_cache`: a ZoomInfo response object per key, written only after a call returns.
- `zoominfo_credit_usage`: a per-day count, written only after a call returns.

**Leaves**:

- Nothing. The extension hands a path-relative request (`POST /enrich/contact` or `POST /enrich/company`) to the platform's authenticated sender under the role `zoominfo-api`. The packaged function has no sender, so no request is made, and the call ends in `503 ZOOMINFO_ENRICHMENT_CREDENTIAL_BROKER_UNAVAILABLE`.
- Audit events, as listed in the API reference.

**Check**: After a webhook delivery, the only new data is a row in `zoominfo_job_changes`. After an uncached enrichment call, no table changes.
