// Fonte EXTRA do Descobrir: acha o site oficial da empresa PELO NOME (a base RF
// não tem domínio). Sem isso o Descobrir devolve só CNPJ/telefone fixo da RF —
// qualidade péssima. Aqui resolvemos o domínio e é isso que qualifica a lista:
// empresa com site é de onde o crawler tira celular/WhatsApp + e-mail verificado.
//
// Cascata de fontes (barato→caro, melhor sinal primeiro quando configurado):
//   1. Google Places (Google Maps) — devolve o campo `website` do negócio real.
//      Melhor sinal de "existe e tem site", mas precisa de GOOGLE_PLACES_API_KEY.
//   2. Serper (busca no Google) — 1º orgânico não-social. Já pago, ~US$0,001.
// Confirma que o domínio está VIVO (DNS) antes de aceitar. Cache por CNPJ.

import { promises as dns } from "dns";
import { createHash } from "crypto";
import { config } from "../../config.js";
import { cacheGetJson, cacheSetJson } from "../../lib/cache.js";
import { findDomainViaGooglePlaces } from "../enrichment/engine/web_search_enricher.js";

const TTL = 60 * 24 * 3600; // 60 dias — empresa não troca de site toda hora

// Domínios que NÃO são o site oficial (redes sociais, marketplaces, diretórios,
// agregadores de CNPJ). Se o resultado cai num desses, não conta como "tem site".
const NON_OFFICIAL = new Set([
  "facebook.com", "instagram.com", "linkedin.com", "twitter.com", "x.com",
  "youtube.com", "tiktok.com", "wa.me", "whatsapp.com", "google.com",
  "mercadolivre.com.br", "olx.com.br", "reclameaqui.com.br", "wikipedia.org",
  "guiamais.com.br", "apontador.com.br", "econodata.com.br", "cnpj.biz",
  "cnpja.com", "consultacnpj.com", "empresascnpj.com", "solutudo.com.br",
  "telelistas.net", "encontraempresa.com.br", "informecadastral.com.br",
  "jusbrasil.com.br", "casadosdados.com.br", "cnpj.ws", "cnpjs.rocks",
  "empresaqui.com.br", "cnpj.info", "consultasocio.com", "all.biz",
  "fabrica.com.br", "glassdoor.com.br", "indeed.com", "vagas.com.br",
  "catho.com.br", "infojobs.com.br", "gupy.io", "escavador.com",
]);

function extractDomain(url: string): string | null {
  try {
    const parsed = new URL(url.startsWith("http") ? url : `https://${url}`);
    return parsed.hostname.replace(/^www\./, "").toLowerCase() || null;
  } catch { return null; }
}

export function isOfficialDomain(domain: string): boolean {
  if (!domain || !domain.includes(".")) return false;
  if (NON_OFFICIAL.has(domain)) return false;
  // registro.br de órgão público / genéricos que não são empresa
  if (domain.endsWith(".gov.br") || domain.endsWith(".jus.br")) return false;
  return true;
}

// DNS não tem timeout nativo — um resolvedor pendurado seguraria o Descobrir.
// Corta em `ms` e trata como "não resolveu".
function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([p, new Promise<T>((res) => setTimeout(() => res(fallback), ms))]);
}

// Domínio "vivo": tem MX (e-mail) OU registro A. Barra domínio parkeado/inexistente.
async function domainIsLive(domain: string): Promise<boolean> {
  const mx = await withTimeout(dns.resolveMx(domain).catch(() => []), 4000, []);
  if (mx.length > 0) return true;
  const a = await withTimeout(dns.resolve4(domain).catch(() => []), 4000, []);
  return a.length > 0;
}

// Serper: "<nome fantasia>" <cidade> site oficial, tirando redes sociais.
// Devolve `failed: true` quando o Serper não respondeu (429/5xx/timeout): aí o
// resultado NÃO pode ir pro cache como "sem site" (ficaria 60 dias errado).
async function findViaSerper(companyName: string, city?: string): Promise<{ domain: string | null; failed: boolean }> {
  if (!config.SERPER_API_KEY) return { domain: null, failed: false };
  const q = `"${companyName}"${city ? ` ${city}` : ""} site oficial -linkedin -facebook -instagram`;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetch("https://google.serper.dev/search", {
        method: "POST",
        headers: { "X-API-KEY": config.SERPER_API_KEY, "Content-Type": "application/json" },
        body: JSON.stringify({ q, gl: "br", hl: "pt", num: 5 }),
        signal: AbortSignal.timeout(10_000),
      });
      if (res.status === 429 || res.status >= 500) {
        // Limite de requisições do Serper: espera com jitter e tenta de novo.
        await new Promise((r) => setTimeout(r, 800 * (attempt + 1) + Math.random() * 700));
        continue;
      }
      if (!res.ok) return { domain: null, failed: true };
      const data: any = await res.json();
      const organic: any[] = Array.isArray(data?.organic) ? data.organic : [];
      for (const r of organic) {
        const d = extractDomain(String(r?.link ?? ""));
        if (d && isOfficialDomain(d)) return { domain: d, failed: false };
      }
      return { domain: null, failed: false };
    } catch {
      await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
    }
  }
  return { domain: null, failed: true };
}

export interface SiteResult {
  domain:  string;
  website: string;
  source:  "google_places" | "serper";
}

// Acha o site oficial pelo nome. Devolve null quando a empresa não tem site
// (ou não deu pra confirmar) — é o que faz ela ser descartada do Descobrir.
export async function findOfficialSite(
  companyName: string,
  opts: { city?: string | null; state?: string | null; cnpj?: string | null } = {},
): Promise<SiteResult | null> {
  const name = (companyName || "").trim();
  if (!name) return null;

  // Cache por CNPJ (estável); sem CNPJ, cai no hash do nome. Guarda { v } pra
  // distinguir "não cacheado" de "cacheado como sem-site" (null).
  const keySeed = opts.cnpj ? `cnpj:${opts.cnpj.replace(/\D/g, "")}` : `name:${name.toLowerCase()}`;
  const cacheKey = `site:${createHash("sha1").update(keySeed).digest("hex").slice(0, 32)}`;
  const cached = await cacheGetJson<{ v: SiteResult | null }>(cacheKey);
  if (cached) return cached.v;

  const city = opts.city ?? undefined;

  // 1) Google Places (melhor sinal; só quando há chave)
  let domain = await findDomainViaGooglePlaces(name, city).catch(() => null);
  let source: SiteResult["source"] = "google_places";

  // 2) Serper (fallback / fonte atual)
  let lookupFailed = false;
  if (!domain || !isOfficialDomain(domain)) {
    const serper = await findViaSerper(name, city);
    domain = serper.domain;
    lookupFailed = serper.failed;
    source = "serper";
  }

  let result: SiteResult | null = null;
  if (domain && isOfficialDomain(domain) && (await domainIsLive(domain))) {
    result = { domain, website: `https://${domain}`, source };
  }

  // Falha da busca (limite/timeout) não vira "sem site" no cache.
  if (result || !lookupFailed) await cacheSetJson(cacheKey, { v: result }, TTL);
  return result;
}
