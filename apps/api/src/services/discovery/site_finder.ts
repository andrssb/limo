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
import { brandName } from "../enrichment/engine/company_brand.js";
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
  "guiadotrc.com.br", "bond.com.br", "cnpj.today", "cnpjbrasil.com", "empresasdobrasil.com",
  "guiafacil.com", "guiato.com.br", "listamais.com.br", "achei.com.br", "ache.com.br",
  "transportabrasil.com.br", "guiadotransporte.com.br", "fretebras.com.br", "cargox.com.br",
  "solucoescnpj.com.br", "serasaexperian.com.br", "speedio.com.br", "b2bstack.com.br",
]);

// Palavras de ramo que aparecem em qualquer nome ("Transportes", "Logística"):
// sozinhas não provam que o domínio é da empresa.
const WEAK_WORD = /^(ltda|eireli|me|epp|sa|ltd|do|da|de|dos|das|e|em|the|brasil|brasileira|grupo|cia|companhia|industria|industrial|comercio|comercial|servicos|servico|participacoes|importacao|exportacao|distribuidora|distribuicao|transportes|transporte|transportadora|transp|logistica|logistic|logistics|log|cargas|carga|express|expresso|rodoviario|rodoviarios|rodoviaria|mudancas|fretes|frete|solucoes|empresa|empreendimentos|sociedade|nacional|internacional|turismo|viagens|fretamento|fretamentos|construcao|construcoes|construtora|engenharia|locacao|locacoes|locadora|agencia|consultoria|tecnologia|sistemas|alimentos|armazens|armazenagem|terminais|operador|operadora|encomendas|urgentes|rapido|courier|motoboy|entregas|mudanca|servicos)$/;

function normalizeWords(s: string): string[] {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .split(/[^a-z0-9]+/).filter(Boolean);
}

// Parte do domínio que é o "nome" (sem www, sem subdomínio comum e sem TLD).
function domainLabel(domain: string): string {
  const parts = domain.toLowerCase().replace(/^www\./, "").split(".");
  while (parts.length > 1 && /^(com|net|org|ind|log|br|io|co|tur|eco|emp|srv|tec|art|inf|biz|info|app|online|site|store|digital)$/.test(parts[parts.length - 1]!)) parts.pop();
  return (parts[parts.length - 1] ?? "").replace(/-/g, "");
}

// O domínio tem cara de ser DESTA empresa? Precisa conter uma palavra forte do
// nome (não de ramo), as iniciais, ou o começo do nome colado. Evita aceitar o
// 1º resultado do Google quando ele é um diretório (guiadotrc, convenções...).
export function siteMatchesCompany(domain: string, names: Array<string | null | undefined>): boolean {
  const label = domainLabel(domain);
  if (label.length < 2) return false;
  let hadStrong = false;
  for (const n of names) {
    if (!n) continue;
    const words = normalizeWords(n);
    const strong = words.filter((w) => !WEAK_WORD.test(w) && !/^\d+$/.test(w));
    if (strong.length === 0) continue;
    hadStrong = true;
    for (const t of strong) {
      if (t.length >= 4 && label.includes(t)) return true;
      if (t.length === 3 && (label.startsWith(t) || label.endsWith(t)) && label.length <= 12) return true;
      if (label.length >= 4 && t.startsWith(label)) return true;
      // Sigla curta + ramo: "GT Logística" -> gtlog, "JR Transportes" -> jrtransportes.
      if (t.length >= 2 && label.startsWith(t)) {
        const rest = label.slice(t.length);
        if (rest === "" || WEAK_WORD.test(rest) || /^(br|brasil|online|oficial)$/.test(rest)) return true;
      }
    }
    const initials = words.filter((w) => w.length > 1 && !/^(ltda|eireli|me|epp|sa|do|da|de|dos|das|e)$/.test(w)).map((w) => w[0]).join("");
    if (initials.length >= 3 && label.startsWith(initials)) return true;
    const glued = strong.slice(0, 2).join("");
    if (glued.length >= 4 && label.includes(glued)) return true;
  }
  // Nome só com palavras de ramo ("Transportes Brasil"): não dá pra conferir.
  return !hadStrong;
}

// Conferência rígida para a busca pela marca solta, que traz homônimos: o domínio
// inteiro tem que ser feito de palavras do nome ou de ramo ("rockcontent" passa,
// "rockinrio" não), e conter a primeira palavra forte.
const DOMAIN_FILLER = "br|brasil|tech|tec|ti|it|group|grupo|online|oficial|sa|log|digital|data|software|sistemas|tecnologia|solucoes|servicos|consultoria|transportes|logistica|engenharia|construtora|industria|alimentos";
export function siteIsBrandExactly(domain: string, names: Array<string | null | undefined>): boolean {
  const label = domainLabel(domain);
  return names.some((n) => {
    const all = normalizeWords(n ?? "");
    const strong = all.find((w) => w.length >= 3 && !WEAK_WORD.test(w) && !/^\d+$/.test(w));
    if (!strong || !label.startsWith(strong)) return false;
    const allowed = [...all.filter((w) => w.length >= 2), ...DOMAIN_FILLER.split("|")].join("|");
    return new RegExp(`^(${allowed})+$`).test(label);
  });
}

function extractDomain(url: string): string | null {
  try {
    const parsed = new URL(url.startsWith("http") ? url : `https://${url}`);
    return parsed.hostname.replace(/^www\./, "").toLowerCase() || null;
  } catch { return null; }
}

// "loja.algar.com.br" é da Algar, mas e-mail e contato moram em algar.com.br.
export function rootDomain(domain: string | null): string | null {
  if (!domain) return null;
  const p = domain.split(".");
  const keep = /^(com|net|org|ind|log|tur|eco|emp|srv|tec|art|inf|adv|eng|med|agr|coop|edu|gov|jus)$/.test(p[p.length - 2] ?? "") && p[p.length - 1]!.length === 2 ? 3 : 2;
  return p.slice(-keep).join(".");
}

export function isOfficialDomain(domain: string): boolean {
  if (!domain || !domain.includes(".")) return false;
  if (NON_OFFICIAL.has(domain)) return false;
  // Subdomínio de diretório (convencoes.bond.com.br, br.linkedin.com...).
  for (const d of NON_OFFICIAL) if (domain.endsWith(`.${d}`)) return false;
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
async function findViaSerper(companyName: string, city?: string, names: Array<string | null | undefined> = [companyName], loose = false): Promise<{ domain: string | null; failed: boolean }> {
  if (!config.SERPER_API_KEY) return { domain: null, failed: false };
  const q = loose ? `${companyName}${city ? ` ${city}` : ""} site` : `"${companyName.replace(/\b(ltda|eireli|s\/?a|me|epp)\b\.?/gi, "").replace(/[.,\s]+$/, "").trim()}"${city ? ` ${city}` : ""} site oficial -linkedin -facebook -instagram`;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetch("https://google.serper.dev/search", {
        method: "POST",
        headers: { "X-API-KEY": config.SERPER_API_KEY, "Content-Type": "application/json" },
        body: JSON.stringify({ q, gl: "br", hl: "pt", num: 10 }),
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
        const d = rootDomain(extractDomain(String(r?.link ?? "")));
        if (d && isOfficialDomain(d) && (loose ? siteIsBrandExactly : siteMatchesCompany)(d, names)) return { domain: d, failed: false };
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
  opts: { city?: string | null; state?: string | null; cnpj?: string | null; tradeName?: string | null; deep?: boolean } = {},
): Promise<SiteResult | null> {
  const name = (companyName || "").trim();
  if (!name) return null;

  // Cache por CNPJ (estável); sem CNPJ, cai no hash do nome. Guarda { v } pra
  // distinguir "não cacheado" de "cacheado como sem-site" (null).
  const keySeed = opts.cnpj ? `cnpj:${opts.cnpj.replace(/\D/g, "")}` : `name:${name.toLowerCase()}`;
  // "site2:" = versão com conferência de nome; o cache antigo tinha diretórios.
  const cacheKey = `site2:${createHash("sha1").update(keySeed).digest("hex").slice(0, 32)}`;
  const cached = await cacheGetJson<{ v: SiteResult | null; deep?: boolean }>(cacheKey);
  // "Sem site" da busca simples não encerra a busca funda do Garimpo.
  if (cached && (cached.v || !opts.deep || cached.deep)) {
    const domain = rootDomain(cached.v?.domain ?? null);
    return cached.v && domain ? { ...cached.v, domain, website: `https://${domain}` } : cached.v;
  }

  const city = opts.city ?? undefined;
  const names = [name, opts.tradeName];

  // 1) Google Places (melhor sinal; só quando há chave)
  let domain = cached ? null : await findDomainViaGooglePlaces(name, city).catch(() => null);
  let source: SiteResult["source"] = "google_places";

  // 2) Serper (fallback / fonte atual)
  let lookupFailed = false;
  if (!cached && (!domain || !isOfficialDomain(domain))) {
    const serper = await findViaSerper((opts.tradeName && opts.tradeName.trim()) || name, city, names);
    domain = serper.domain;
    lookupFailed = serper.failed;
    source = "serper";
  }

  // 3) Só no Garimpo: segunda busca, pela marca curta sem aspas. A razão social
  // entre aspas costuma trazer apenas diretórios de CNPJ.
  if (opts.deep && !lookupFailed && !domain) {
    const loose = await findViaSerper(brandName(name, opts.tradeName), city, names, true);
    domain = loose.domain;
    lookupFailed = loose.failed;
    source = "serper";
  }

  let result: SiteResult | null = null;
  if (domain && isOfficialDomain(domain) && (await domainIsLive(domain))) {
    result = { domain, website: `https://${domain}`, source };
  }

  // Falha da busca (limite/timeout) não vira "sem site" no cache.
  if (result || !lookupFailed) await cacheSetJson(cacheKey, { v: result, deep: !!opts.deep }, TTL);
  return result;
}
