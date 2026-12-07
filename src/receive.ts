/**
 * Registers the verified job-change webhook handler on the `webhookIngress` namespace. Split from src/background.ts, which
 * starts a server on import, so the handler can be driven in tests with a fake client.
 *
 * The gateway verifies the signature before it enqueues the delivery and never gives this code the webhook secret. Delivery is
 * at-least-once, so the handler is idempotent: `handleWebhookEvent` upserts on the event id (the payload's, else the delivery id).
 * A body that is not a JSON object is refused with a 4xx, which the gateway does not retry.
 */
import { HookRejectedError, type WebhookIngressNamespace } from "@k9o/extension-runtime";
import { handleWebhookEvent, type HandlerDeps } from "./handlers.ts";

export const WEBHOOK_PATH = "/zoominfo-enrichment";

export function registerReceiver(webhookIngress: WebhookIngressNamespace, clientFor: (ctx: { client: object }) => HandlerDeps["k9o"]): void {
  webhookIngress.handle(WEBHOOK_PATH, async (delivery, ctx) => {
    let body: unknown;
    try {
      body = delivery.json !== undefined ? delivery.json : JSON.parse(delivery.body);
    } catch {
      throw new HookRejectedError("zoominfo webhook refused: body is not JSON", 400);
    }
    if (body === null || typeof body !== "object" || Array.isArray(body)) throw new HookRejectedError("zoominfo webhook refused: body must be a JSON object", 400);
    const res = await handleWebhookEvent({ body, deliveryId: delivery.deliveryId }, { k9o: clientFor(ctx) });
    return res.body;
  });
}
