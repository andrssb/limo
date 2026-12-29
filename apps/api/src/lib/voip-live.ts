// Ponte universal do coach, parte 2 (lado do servidor): avisos de ligação em
// tempo real para a extensão do SDR.
//
// O VoIP / softphone instalado / CRM do cliente manda "começou" e "terminou" para
// POST /v1/voip/events. Aqui repassamos na hora para a extensão daquele SDR, que
// fica conectada em GET /v1/voip/live (Server-Sent Events). Uma instância de API
// só (VPS), então a lista de conexões vive em memória.

import type { FastifyReply } from "fastify";

export interface LiveCallEvent {
  event:         "call_started" | "call_answered" | "call_ended";
  externalId?:   string;
  contactPhone?: string;
  direction?:    "inbound" | "outbound";
  provider?:     string;
  at:            string;
}

const subscribers = new Map<string, Set<FastifyReply>>();

export function subscribe(userId: string, reply: FastifyReply): () => void {
  let set = subscribers.get(userId);
  if (!set) { set = new Set(); subscribers.set(userId, set); }
  set.add(reply);
  return () => {
    set!.delete(reply);
    if (set!.size === 0) subscribers.delete(userId);
  };
}

/** Manda o evento para todas as extensões abertas do SDR. Devolve quantas receberam. */
export function publish(userId: string, ev: LiveCallEvent): number {
  const set = subscribers.get(userId);
  if (!set) return 0;
  const line = `event: call\ndata: ${JSON.stringify(ev)}\n\n`;
  let n = 0;
  for (const r of set) {
    try { r.raw.write(line); n++; } catch { /* conexão caiu; o close limpa */ }
  }
  return n;
}

export function isOnline(userId: string): boolean {
  return (subscribers.get(userId)?.size ?? 0) > 0;
}
