# Illustrative: shows the shape of the call. Replace the placeholders for your project.
# Enrich one company by domain. Reads the access token from K9O_OPERATOR_TOKEN.
curl -i -X POST "<gateway-url>/@<project-slug>/extensions/zoominfo-enrichment/api/zoominfo-enrichment/enrich/company" \
  -H "Authorization: Bearer $K9O_OPERATOR_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
  "domain": "<company-domain>"
}'

# Code ZOOMINFO_ENRICHMENT_MISSING_REQUIRED_FIELD: Neither domain nor name was sent, or the domain is not a valid host name.
