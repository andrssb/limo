import { config } from "../../../config.js";
import { fetchPage, renderMode, renderPage } from "../../crawler/render.js";
import { scorePhone, classifyPhoneKind } from "./confidence_scorer.js";
import { recordSources } from "./source_auditor.js";
import type { PhoneSourceType, PhoneKind } from "./confidence_scorer.js";

// Celular BR = 11 dígitos locais (DDD + 9 + 8 dígitos). Fixo = 10. Usado pra
// priorizar celular/WhatsApp na frente do fixo (resolve "só fixo").
function isMobilePhone(phone: string): boolean {
  const d = phone.replace(/\D/g, "");
  const local = d.startsWith("55") ? d.slice(2) : d;
  return local.length === 11;
}

// ─── Brazilian phone normalisation ────────────────────────────────────────────

// Número escrito como telefone: "(31) 3333-4444", "31 98888-7777", "+55 31 ...".
// Dígitos corridos ficam de fora: em HTML costumam ser ID, data ou preço.
const RAW_PHONE_RE = /(?<![\d.,\-/])(?:\+?55[\s\-.]?)?(?:\(0?\d{2}\)\s*|0?\d{2}[\s\-.]+)(?:9\s?)?\d{4}[\s\-.]?\d{4}(?![\d\-/])/g;
const TEL_LINK_RE  = /href\s*=\s*["']tel:([^"']+)["']/gi;
const WA_LINK_RE   = /(?:wa\.me\/|(?:api\.|web\.)?whatsapp\.com\/send\/?\?(?:[^"'\s]*?&(?:amp;)?)?phone=)(?:%2B|\+)?([\d\s\-]+)/gi;

const DDDS = new Set("11 12 13 14 15 16 17 18 19 21 22 24 27 28 31 32 33 34 35 37 38 41 42 43 44 45 46 47 48 49 51 53 54 55 61 62 63 64 65 66 67 68 69 71 73 74 75 77 79 81 82 83 84 85 86 87 88 89 91 92 93 94 95 96 97 98 99".split(" "));

/** Só devolve telefone brasileiro possível: DDD existente, celular com 9, fixo de 2 a 5. */
export function normalisePhone(raw: string): string | null {
  let d = raw.replace(/\D/g, "");
  if (d.startsWith("55") && d.length >= 12) d = d.slice(2);
  if (d.startsWith("0") && d.length >= 11) d = d.slice(1);
  if (!DDDS.has(d.slice(0, 2))) return null;
  const local = d.slice(2);
  if (!/^(9\d{8}|[2-5]\d{7})$/.test(local) || /^(\d)\1+$/.test(local.slice(1))) return null;
  return `+55${d}`;
}

export function extractRawPhones(html: string): string[] {
  const links = [...html.matchAll(TEL_LINK_RE)].map((m) => decodeURIComponentSafe(m[1]!));
  const text = html
    .replace(/<(script|style|noscript|svg)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ");
  return [...new Set([...links, ...(text.match(RAW_PHONE_RE) ?? [])].map(normalisePhone).filter((p): p is string => !!p))];
}

function decodeURIComponentSafe(s: string): string {
  try { return decodeURIComponent(s); } catch { return s; }
}

export function extractWhatsAppLinks(html: string): string[] {
  return [...new Set([...html.matchAll(WA_LINK_RE)].map((m) => normalisePhone(m[1] ?? "")).filter((p): p is string => !!p))];
}

// ─── Source 1 + 2 + 3: Official site via HTTP fetch ──────────────────────────
// Fetches homepage + contact pages with a real UA and extracts phones + WhatsApp
// links from plain HTML. Works without Chromium/Playwright.

export interface PhoneResult {
  phone:           string;
  sourceType:      PhoneSourceType;
  sourcePriority:  number;
  sourceUrl:       string;
  confidenceScore: number;
  isWhatsApp:      boolean;
  kind:            PhoneKind;
}

export async function extractFromSite(domain: string): Promise<PhoneResult[]> {
  const results: PhoneResult[] = [];

  const urlsToVisit = [
    { url: `https://${domain}`,               label: "homepage" as const },
    { url: `https://${domain}/contato`,        label: "contato"  as const },
    { url: `https://${domain}/contact`,        label: "contato"  as const },
    { url: `https://${domain}/fale-conosco`,   label: "contato"  as const },
    { url: `https://www.${domain}`,            label: "homepage" as const },
    { url: `https://www.${domain}/contato`,    label: "contato"  as const },
  ];

  // Baixa em paralelo e lê na ordem de prioridade.
  const htmls = await Promise.all(urlsToVisit.map(({ url }) => fetchPage(url)));
  for (const [i, { url, label }] of urlsToVisit.entries()) {
    if (results.length >= 6) break;

    const html = htmls[i]!.html;
    if (!html) continue;

    for (const phone of extractWhatsAppLinks(html)) {
      if (!results.find((r) => r.phone === phone)) {
        results.push({
          phone,
          sourceType:      "whatsapp_link",
          sourcePriority:  2,
          sourceUrl:       url,
          confidenceScore: scorePhone({ sourceType: "whatsapp_link", isNormalized: true }),
          isWhatsApp:      true,
          kind:            classifyPhoneKind({ sourceType: "whatsapp_link", isWhatsApp: true }),
        });
      }
    }

    const sourceType: PhoneSourceType = label === "homepage" ? "site_oficial" : "contato_rodape";
    const priority = label === "homepage" ? 1 : 3;

    for (const phone of extractRawPhones(html)) {
      if (!results.find((r) => r.phone === phone)) {
        results.push({
          phone,
          sourceType,
          sourcePriority:  priority,
          sourceUrl:       url,
          confidenceScore: scorePhone({ sourceType, isNormalized: true }),
          isWhatsApp:      false,
          kind:            classifyPhoneKind({ sourceType, isWhatsApp: false }),
        });
      }
    }
  }

  // Cascata: fetch cru não achou telefone (site SPA renderizado por JS) → Scrapfly
  // renderiza e tenta de novo. É onde mora o WhatsApp comercial (= CELULAR), bem
  // melhor que o fixo da RF. Para na 1ª página que rende (máx 3 — controla crédito).
  if (results.length === 0) {
    // Abriu e não tem telefone no HTML cru, ou bloqueou: renderiza só a home (a
    // mesma cópia que a busca de pessoas usa).
    const home = `https://${domain}`;
    const thinText = (htmls[0]!.html ?? "").replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").length < 1500;
    for (const url of [home]) {
      const html = await renderPage(url, renderMode(htmls[0]!.status, thinText));
      if (!html) continue;
      for (const phone of extractWhatsAppLinks(html)) {
        if (results.find((r) => r.phone === phone)) continue;
        results.push({
          phone, sourceType: "whatsapp_link", sourcePriority: 2, sourceUrl: url,
          confidenceScore: scorePhone({ sourceType: "whatsapp_link", isNormalized: true }),
          isWhatsApp: true, kind: classifyPhoneKind({ sourceType: "whatsapp_link", isWhatsApp: true }),
        });
      }
      for (const phone of extractRawPhones(html)) {
        if (results.find((r) => r.phone === phone)) continue;
        results.push({
          phone, sourceType: "site_oficial", sourcePriority: 1, sourceUrl: url,
          confidenceScore: scorePhone({ sourceType: "site_oficial", isNormalized: true }),
          isWhatsApp: false, kind: classifyPhoneKind({ sourceType: "site_oficial", isWhatsApp: false }),
        });
      }
      if (results.length > 0) break;
    }
  }

  return results;
}

// ─── Source 4: Google Places API (optional, needs GOOGLE_PLACES_API_KEY) ──────

export async function extractFromGooglePlaces(
  companyName: string,
  city?: string
): Promise<PhoneResult[]> {
  const key = config.GOOGLE_PLACES_API_KEY;
  if (!key) return [];

  try {
    const query = encodeURIComponent(`${companyName}${city ? ` ${city}` : ""}`);
    const searchUrl = `https://maps.googleapis.com/maps/api/place/findplacefromtext/json?input=${query}&inputtype=textquery&fields=place_id,name,formatted_phone_number&key=${key}`;

    const res = await fetch(searchUrl, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return [];
    const data = await res.json() as any;
    const phone = data.candidates?.[0]?.formatted_phone_number;
    if (!phone) return [];

    const norm = normalisePhone(phone);
    if (!norm) return [];

    return [{
      phone:           norm,
      sourceType:      "google_places",
      sourcePriority:  4,
      sourceUrl:       `https://maps.google.com/?q=${query}`,
      confidenceScore: scorePhone({ sourceType: "google_places", isNormalized: true }),
      isWhatsApp:      false,
      kind:            classifyPhoneKind({ sourceType: "google_places", isWhatsApp: false }),
    }];
  } catch { return []; }
}

// ─── Source 5: CNPJ cadastral ─────────────────────────────────────────────────

export async function extractFromCnpj(cnpj: string): Promise<PhoneResult[]> {
  try {
    const clean = cnpj.replace(/\D/g, "");
    const res = await fetch(`https://publica.cnpj.ws/cnpj/${clean}`, {
      signal: AbortSignal.timeout(8000),
      headers: { "User-Agent": "Mozilla/5.0" },
    });
    if (!res.ok) return [];
    const data = await res.json() as any;

    const phones: PhoneResult[] = [];
    for (const rawField of [data.ddd_telefone_1, data.ddd_telefone_2].filter(Boolean)) {
      const norm = normalisePhone(rawField.toString());
      if (norm) {
        phones.push({
          phone:           norm,
          sourceType:      "cnpj_cadastral",
          sourcePriority:  5,
          sourceUrl:       `https://publica.cnpj.ws/cnpj/${clean}`,
          confidenceScore: scorePhone({ sourceType: "cnpj_cadastral", isNormalized: true }),
          isWhatsApp:      false,
          kind:            classifyPhoneKind({ sourceType: "cnpj_cadastral", isWhatsApp: false }),
        });
      }
    }
    return phones;
  } catch { return []; }
}

// ─── Orchestrator ─────────────────────────────────────────────────────────────

export interface ExtractedPhone {
  phone:           string;
  sourceType:      PhoneSourceType;
  sourcePriority:  number;
  sourceUrl:       string;
  confidenceScore: number;
  isWhatsApp:      boolean;
  kind:            PhoneKind;
}

export async function extractPhones(params: {
  entityId:    string;
  entityType:  "company" | "contact";
  domain?:     string;
  cnpj?:       string;
  companyName?: string;
  city?:       string;
}): Promise<ExtractedPhone[]> {
  const all: PhoneResult[] = [];

  // Run non-Playwright sources in parallel; Playwright runs separately
  const [siteResults, placesResults, cnpjResults] = await Promise.allSettled([
    params.domain ? extractFromSite(params.domain) : Promise.resolve([]),
    params.companyName ? extractFromGooglePlaces(params.companyName, params.city) : Promise.resolve([]),
    params.cnpj ? extractFromCnpj(params.cnpj) : Promise.resolve([]),
  ]);

  for (const r of [siteResults, placesResults, cnpjResults]) {
    if (r.status === "fulfilled") all.push(...r.value);
  }

  // Deduplicate by phone number, keeping highest confidence
  const seen = new Map<string, PhoneResult>();
  for (const item of all) {
    const existing = seen.get(item.phone);
    if (!existing || item.confidenceScore > existing.confidenceScore) {
      seen.set(item.phone, item);
    }
  }

  // Celular/WhatsApp NA FRENTE do fixo (resolve "só fixo": quando há fixo E
  // WhatsApp/celular, o móvel vem primeiro), depois por prioridade da fonte.
  const results = [...seen.values()].sort((a, b) => {
    const am = a.isWhatsApp || isMobilePhone(a.phone) ? 0 : 1;
    const bm = b.isWhatsApp || isMobilePhone(b.phone) ? 0 : 1;
    if (am !== bm) return am - bm;
    return a.sourcePriority - b.sourcePriority;
  });

  // Persist to source audit
  if (results.length > 0) {
    await recordSources(
      results.map((r) => ({
        entityType:      params.entityType,
        entityId:        params.entityId,
        fieldName:       r.isWhatsApp ? "whatsapp" : "phone",
        fieldValue:      r.phone,
        sourceType:      r.sourceType,
        sourcePriority:  r.sourcePriority,
        sourceUrl:       r.sourceUrl,
        phoneKind:       r.kind,
        companyId:       params.entityType === "company" ? params.entityId : undefined,
        confidenceScore: r.confidenceScore,
        isValid:         true,
      }))
    );
  }

  return results;
}
