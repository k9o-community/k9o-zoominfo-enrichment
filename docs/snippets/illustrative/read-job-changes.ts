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
