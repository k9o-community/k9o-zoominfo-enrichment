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
