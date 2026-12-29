import type { FastifyInstance } from "fastify";
import { timingSafeEqual } from "crypto";
import { config } from "../config.js";
import { savePhonesFromWebhook } from "../services/enrichment/engine/apollo_people.js";

// Webhook público do Apollo: entrega os celulares revelados (reveal_phone_number).
// Sem login; protegido pelo segredo na URL (?t=APOLLO_WEBHOOK_SECRET).
export async function apolloWebhookRoutes(fastify: FastifyInstance) {
  fastify.post("/webhooks/apollo-phone", async (request, reply) => {
    const secret = config.APOLLO_WEBHOOK_SECRET;
    const t = String((request.query as any)?.t ?? "");
    if (!secret || t.length !== secret.length || !timingSafeEqual(Buffer.from(t), Buffer.from(secret))) {
      return reply.code(401).send({ message: "não autorizado" });
    }
    const saved = await savePhonesFromWebhook(request.body).catch((e) => {
      fastify.log.error({ err: e }, "[apollo] webhook de celular falhou");
      return 0;
    });
    return reply.send({ received: true, saved });
  });
}
