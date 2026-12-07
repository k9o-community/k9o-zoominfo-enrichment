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
