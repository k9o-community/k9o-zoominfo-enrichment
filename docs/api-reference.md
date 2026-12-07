# ZoomInfo Enrichment API reference

Every function, route, webhook, table, setting, event and error of ZoomInfo Enrichment. For orientation, see the [README](README.md).

URL of every route: `<gateway-url>/@<project-slug>/extensions/zoominfo-enrichment/api/zoominfo-enrichment<path>`. Every route is a `POST` that takes a JSON body and `Authorization: Bearer <operator-token>`.

## Contents

1. [Functions](#1-functions)
2. [Routes and webhooks](#2-routes-and-webhooks)
3. [Tables](#3-tables)
4. [Schedules](#4-schedules)
5. [Settings](#5-settings)
6. [Events the extension writes](#6-events-the-extension-writes)
7. [Errors](#7-errors)

## 1. Functions

The extension runs one sandbox function, `receive_webhook` (runtime `bun`, tier `sandbox`, entry point `src/background.ts`). The same function receives the job-change webhook and every route request below. It has no schedule and no event subscription.

## 2. Routes and webhooks

### Webhook `/zoominfo-enrichment`

Receives a ZoomInfo job-change delivery and writes it to `zoominfo_job_changes`.

| | |
|---|---|
| Called by | ZoomInfo, through the gateway's webhook ingress |
| Needs | the signing secret for this path, set by the operator; the gateway checks `generic-hmac-sha256` in the header `x-zoominfo-signature` before it hands the delivery over |
| Idempotent | yes (key: the payload `id` when it is a string, otherwise the gateway's delivery id; the row is replaced on a repeat, with no expiry) |
| Limits | the body must be a JSON object |

**Input** (the JSON body)

| Field | Type | Required | Default | Notes |
|---|---|---|---|---|
| `email` or `contactEmail` | string | for storage | | Trimmed, lower-cased, stored as `email`. A delivery without one is answered `ok` and not stored. |
| `id` | string | no | the delivery id | Stored as `event_id`. A number or other type is ignored. |
| `eventType` | string | no | `job_change` | Stored as `event_type`. |
| `contactId` | number | no | null | Stored as the string in `contact_id`. A string value is stored as null. |
| `companyId` | number | no | null | Stored as the string in `company_id`. A string value is stored as null. |
| `newJobTitle` | string | no | null | Stored as `new_title`. |
| `newCompanyName` | string | no | null | Stored as `new_company`. |
| `previousJobTitle` | string | no | null | Stored as `prev_title`. |
| `previousCompanyName` | string | no | null | Stored as `prev_company`. |

No other field is stored. When the payload has no string `id` and the delivery has no id, the event id is `jc-<milliseconds since the epoch>`.

**Output**

| Field | Type | Notes |
|---|---|---|
| `ok` | boolean | `true`, whether or not a row was written. |

**Errors**

| Code | Status | When | What to do |
|---|---|---|---|
| none (message `zoominfo webhook refused: body is not JSON`) | 400 | The body does not parse as JSON. The gateway does not retry a 4xx. | Fix the sender. |
| none (message `zoominfo webhook refused: body must be a JSON object`) | 400 | The body is JSON that is `null`, an array or a scalar. | Send an object. |

A delivery whose signature fails is refused by the gateway before the extension runs. The extension does not state that status.

**Example**: `snippets/illustrative/job-change-delivery.sh` (a signed test delivery); read the stored row with `snippets/illustrative/read-job-changes.ts`.

### `POST /enrich/contact`

Enriches one person: from the cache when a row is live, otherwise through the authenticated sender.

| | |
|---|---|
| Called by | any caller the gateway admits to the runtime API |
| Needs | a token the gateway accepts for the project of the URL; the extension names no role |
| Idempotent | no: a miss adds 1 to `zoominfo_credit_usage` and replaces the cache row |
| Limits | field lengths below; cache lifetime 24 hours; no rate limit in the extension |

**Input**

| Field | Type | Required | Default | Notes |
|---|---|---|---|---|
| `email` | string | one of `email` or (`firstName` or `lastName`, with `company`) | | Trimmed, lower-cased, cut at 254 characters. |
| `firstName` | string | see above | | Trimmed, cut at 100 characters. |
| `lastName` | string | see above | | Trimmed, cut at 100 characters. |
| `company` | string | with a name | | Trimmed, cut at 200 characters. |

Fields of another type are ignored. Cache key: `contact:e:<email>` when an email is present, otherwise `contact:n:<first>|<last>|<company>`, lower case. The cache is read and written only for a lookup by email.

The request the extension builds for the sender: `POST /enrich/contact`, header `Content-Type: application/json`, body `{ "matchPersonInput": { "firstName", "lastName", "companyName", "emailAddress" } }` with only the fields present.

**Output**

| Field | Type | Notes |
|---|---|---|
| (the object) | object | The ZoomInfo response object, parsed and returned unchanged. A cache hit returns the stored object. |

**Errors**

| Code | Status | When | What to do |
|---|---|---|---|
| `ZOOMINFO_ENRICHMENT_MISSING_REQUIRED_FIELD` | 400 | Neither an email nor a name with a company. | Send the missing fields. |
| `ZOOMINFO_ENRICHMENT_CREDENTIAL_BROKER_UNAVAILABLE` | 503 | No live cache row, and the sender refuses. No request was made. | A retry returns the same error. |
| `ZOOMINFO_ENRICHMENT_OAUTH_INVALID` | 403 | The sender returned 401 or 403. | Check the credential the platform holds for `zoominfo-api`. |
| `ZOOMINFO_ENRICHMENT_RECORD_NOT_FOUND` | 404 | The sender returned 404. | None; the person has no match. |
| `ZOOMINFO_ENRICHMENT_CREDIT_EXHAUSTED` | 429 | The sender returned 429 with a body whose `message` contains `credit`, in any case. | Raise the ZoomInfo allocation. |
| `ZOOMINFO_ENRICHMENT_API_RATE_LIMITED` | 429 | The sender returned any other 429. | Retry after a pause. |
| `ZOOMINFO_ENRICHMENT_API_ERROR` | 502 | The sender returned a body that is not JSON. | Retry. |

**Example**: `snippets/illustrative/enrich-contact.sh`

### `POST /enrich/company`

Enriches one company by domain or name, with the same cache and sender path as `/enrich/contact`.

| | |
|---|---|
| Called by | any caller the gateway admits to the runtime API |
| Needs | a token the gateway accepts for the project of the URL; the extension names no role |
| Idempotent | no: a miss adds 1 to `zoominfo_credit_usage` and replaces the cache row |
| Limits | field lengths below |

**Input**

| Field | Type | Required | Default | Notes |
|---|---|---|---|---|
| `domain` | string | one of `domain` or `name` | | Trimmed, lower-cased, a leading `www.` removed, then matched against `^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$` (case-insensitive). |
| `name` | string | see above | | Trimmed, cut at 200 characters. |

Cache key: `company:d:<domain>` when a domain is present, otherwise `company:n:<name>` in lower case. A request with both uses the domain.

Request to the sender: `POST /enrich/company`, body `{ "matchCompanyInput": { "companyWebsite": <domain>, "companyName": <name> } }` with only the fields present.

**Output**: as for `/enrich/contact`.

**Errors**: as for `/enrich/contact`, with `ZOOMINFO_ENRICHMENT_MISSING_REQUIRED_FIELD` (400) when neither field is sent, and with the same code when `domain` is not a valid host name.

**Example**: `snippets/illustrative/enrich-company.sh`

### `POST /intent`

Refuses every request: intent signals are off.

| | |
|---|---|
| Called by | any caller the gateway admits to the runtime API |
| Needs | a token the gateway accepts for the project of the URL; the extension names no role |
| Idempotent | yes |
| Limits | none |

**Input**: the body is not read. The setting `enable_intent_signals` is `false` and no request value changes it.

**Output**: none. The route returns the error below for every request, before it validates the domain or reads the cache. It writes no row and makes no request.

**Errors**

| Code | Status | When | What to do |
|---|---|---|---|
| `ZOOMINFO_ENRICHMENT_INTENT_DISABLED` | 403 | Every request. | None; a retry returns the same error. |

**Example**: `snippets/illustrative/get-intent-signals.sh`

### `POST /hooks/purge`

Writes the removal audit event.

| | |
|---|---|
| Called by | the platform on removal, or a caller the gateway admits |
| Needs | a token the gateway accepts for the project of the URL |
| Idempotent | no: each call writes one event |
| Limits | none |

**Input**: none read.

**Output**

| Field | Type | Notes |
|---|---|---|
| `ok` | boolean | `true`. |

The route writes `extension.zoominfo-enrichment.install.removed` with an empty payload, regardless of any flag. It deletes no table row and holds no credential to remove.

**Errors**: none from the extension.

**Example**: `snippets/illustrative/purge-install.sh`

### `POST /hooks/enable` and `POST /hooks/configure`

Each route ignores its input and always returns `503 ZOOMINFO_ENRICHMENT_CREDENTIAL_BROKER_UNAVAILABLE`. The message says that ZoomInfo install and configuration need the platform's credential service, because an extension may not hold a client id and private key pair or a bearer token.

## 3. Tables

All three are created by migration `001_init` in the schema `k9o_<proj_id>_ext_zoominfo_enrichment`. The extension's function reads and writes them; an operator with table access can read them. No table has a retention job. The down migration `001_init.down` drops all three. The extension sets no read page size; the platform's table API sets it.

### `zoominfo_enrichment_cache`

One row per cache key.

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `cache_key` | text | no | | Primary key; the key forms above. |
| `email` | text | yes | | The lower-case email of a contact lookup; `NULL` for a company row. |
| `result` | jsonb | no | | The ZoomInfo response object, stored as a JSON string. |
| `cached_at` | timestamptz | no | `now()` | Time of the write. |
| `expires_at` | timestamptz | no | | `cached_at` plus 24 hours. A row past it is not served. |

Index: `idx_zi_cache_expires` on `expires_at`.

### `zoominfo_job_changes`

One row per event id.

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `event_id` | text | no | | Primary key; the idempotency key. |
| `event_type` | text | no | `job_change` | From `eventType`. |
| `email` | text | no | | From `email` or `contactEmail`, lower-cased. |
| `contact_id` | text | yes | | From a numeric `contactId`. |
| `company_id` | text | yes | | From a numeric `companyId`. |
| `new_title` | text | yes | | From `newJobTitle`. |
| `new_company` | text | yes | | From `newCompanyName`. |
| `prev_title` | text | yes | | From `previousJobTitle`. |
| `prev_company` | text | yes | | From `previousCompanyName`. |
| `received_at` | timestamptz | no | `now()` | Set on every write, so a redelivery moves it. |

Indexes: `idx_zi_job_changes_received` on `received_at` descending, `idx_zi_job_changes_email` on `email`, `idx_zi_job_changes_contact` on `contact_id`, `idx_zi_job_changes_company` on `company_id`.

### `zoominfo_credit_usage`

One row per UTC date.

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `date` | date | no | | Primary key; the UTC date of the call. |
| `credits_used` | bigint | no | `0` | The count after adding 1 per returned enrichment call. The extension reads the row, then writes the sum, so two calls at the same moment can count once. |
| `last_endpoint` | text | yes | | `/enrich/contact`, `/enrich/company` or `/enrich/intent`. |

A cache hit and a refused call add nothing.

## 4. Schedules

None.

## 5. Settings

The manifest declares three feature flags, scope `project`. The platform offers an extension no install-settings reader, so the extension applies the defaults below, and a value in a request body or a delivery body changes nothing.

| Name | Type | Default | Range | Takes effect | Who changes it |
|---|---|---|---|---|---|
| `audit_events_enabled` | boolean | `false` | `true`, `false` | The default is in force; no value is read. | nobody |
| `audit_api_calls_enabled` | boolean | `false` | `true`, `false` | The default is in force; no value is read. | nobody |
| `enable_intent_signals` | boolean | `false` | `true`, `false` | The default is in force; no value is read. | nobody |

The cache lifetime is 24 hours. It is not a manifest flag, and a `cache_ttl_hours` value in a request body is ignored.

## 6. Events the extension writes

| Event | When | Payload |
|---|---|---|
| `extension.zoominfo-enrichment.enrichment.completed` | `audit_api_calls_enabled` is `false`, so the event is not written. | `{ "type": "contact" }`, `"company"` or `"intent"` |
| `extension.zoominfo-enrichment.webhook.received` | `audit_events_enabled` is `false`, so the event is not written. | `{ "event_type": string, "has_contact": boolean }` |
| `extension.zoominfo-enrichment.install.removed` | `POST /hooks/purge`, every call. | `{}` |

## 7. Errors

The extension raises the codes below with the status shown. The platform raises its own errors (for example `K9O_VALIDATION_ERROR`, `K9O_UNAUTHORIZED`, `K9O_FORBIDDEN`, `K9O_BFF_INTERNAL_ERROR`); the extension does not redeclare them.

| Code | Status | Where | Retry can succeed |
|---|---|---|---|
| `ZOOMINFO_ENRICHMENT_MISSING_REQUIRED_FIELD` | 400 | `/enrich/contact`, `/enrich/company`: missing fields, or an invalid domain | after correction |
| `ZOOMINFO_ENRICHMENT_OAUTH_INVALID` | 403 | enrichment: the sender returned 401 or 403 | after the credential is fixed |
| `ZOOMINFO_ENRICHMENT_INTENT_DISABLED` | 403 | `/intent`, every request | no |
| `ZOOMINFO_ENRICHMENT_RECORD_NOT_FOUND` | 404 | enrichment: the sender returned 404 | no |
| `ZOOMINFO_ENRICHMENT_CREDIT_EXHAUSTED` | 429 | enrichment: 429 whose `message` contains `credit` | after the allocation is raised |
| `ZOOMINFO_ENRICHMENT_API_RATE_LIMITED` | 429 | enrichment: any other 429 | yes |
| `ZOOMINFO_ENRICHMENT_API_ERROR` | 502 | enrichment: a non-JSON response body | yes |
| `ZOOMINFO_ENRICHMENT_CREDENTIAL_BROKER_UNAVAILABLE` | 503 | uncached enrichment; `/hooks/enable`; `/hooks/configure` | no |

The code defines two more codes that no route or webhook path of the extension returns: `ZOOMINFO_ENRICHMENT_WEBHOOK_SIGNATURE_INVALID` (401) and `ZOOMINFO_ENRICHMENT_CREDENTIALS_NOT_CONFIGURED` (403). An error carries no `reason` field. Webhook refusals (400) carry a message and no code.

The error body shape on the wire is the gateway's; the snippets read `code` and `message` from it.
