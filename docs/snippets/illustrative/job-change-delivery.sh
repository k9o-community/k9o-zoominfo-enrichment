# Illustrative: shows the shape of the call. Replace the placeholders for your project.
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
