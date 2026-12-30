// Abre páginas de site: busca direta (grátis) e, só quando compensa, o Scrapfly.
// Render custa ~6 créditos; com anti-bot, ~30. Por isso: página que não existe
// nunca é renderizada, anti-bot só quando o site bloqueou, e o HTML renderizado
// fica em cache para pessoas e telefones usarem a mesma cópia.

import { createHash } from "crypto";
import { config } from "../../config.js";
import { cacheGetJson, cacheSetJson } from "../../lib/cache.js";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
const RENDER_TTL = 14 * 24 * 3600;

export interface PageFetch { html: string | null; status: number } // status 0 = sem resposta

export async function fetchPage(url: string): Promise<PageFetch> {
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": UA, Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8", "Accept-Language": "pt-BR,pt;q=0.9,en;q=0.5" },
      signal: AbortSignal.timeout(8000),
      redirect: "follow",
    });
    return { html: res.ok ? await res.text() : null, status: res.status };
  } catch {
    return { html: null, status: 0 };
  }
}

export type RenderMode = "none" | "render" | "antibot";

/** Vale pagar para renderizar? `thin` = a página abriu, mas quase sem texto (SPA). */
export function renderMode(status: number, thin: boolean): RenderMode {
  if (status === 401 || status === 403 || status === 429 || status === 503) return "antibot";
  if (status >= 200 && status < 300) return thin ? "render" : "none";
  return "none"; // 404, erro do servidor ou domínio fora do ar
}

export async function renderPage(url: string, mode: RenderMode): Promise<string | null> {
  if (mode === "none" || !config.SCRAPFLY_API_KEY) return null;
  const cacheKey = `scrapfly:phone:${createHash("sha1").update(url).digest("hex").slice(0, 32)}`;
  const cached = await cacheGetJson<string>(cacheKey);
  if (cached != null) return cached || null;
  try {
    const api = `https://api.scrapfly.io/scrape?key=${config.SCRAPFLY_API_KEY}&url=${encodeURIComponent(url)}`
      + `&render_js=true&country=br${mode === "antibot" ? "&asp=true" : ""}`;
    const res = await fetch(api, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) return null;
    const j: any = await res.json();
    const html = typeof j?.result?.content === "string" ? j.result.content : "";
    await cacheSetJson(cacheKey, html, RENDER_TTL);
    return html || null;
  } catch {
    return null;
  }
}
