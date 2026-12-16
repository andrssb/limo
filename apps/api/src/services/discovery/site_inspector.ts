// Lê o site da empresa (só a home e, se preciso, a página de contato) e devolve:
//   - as TECNOLOGIAS que o site usa (CMS, e-commerce, analytics, CRM, chat,
//     infraestrutura...), detectadas por assinaturas no HTML, nos scripts e nos
//     cabeçalhos HTTP, no estilo do Wappalyzer;
//   - o nome que o site dá a si mesmo (og:site_name / <title>) e os CNPJs que
//     aparecem no rodapé, que servem para achar a empresa na base da Receita.
// Não usa API paga: é um GET no site. Resultado em cache por 7 dias.
//
// O domínio pode vir do usuário (extensão), então há proteção contra SSRF: só
// hostname público, DNS conferido contra faixas privadas e redirecionamentos
// seguidos à mão, um a um, com a mesma checagem.

import { promises as dns } from "dns";
import net from "net";
import { cacheGetJson, cacheSetJson } from "../../lib/cache.js";

const TTL = 7 * 24 * 3600;
const MAX_BYTES = 1_500_000;
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

export interface Technology {
  name:     string;
  category: string;
}

export interface SiteInspection {
  domain:       string;
  reachable:    boolean;
  finalUrl:     string | null;
  siteName:     string | null;
  title:        string | null;
  description:  string | null;
  cnpjs:        string[];
  emails:       string[];
  phones:       string[];
  technologies: Technology[];
  checkedAt:    string;
}

// ─── Assinaturas ─────────────────────────────────────────────────────────────
// html: procurado no HTML inteiro (minúsculo). header: "nome-do-cabeçalho" ou
// "nome:trecho-do-valor". cookie: trecho do nome do cookie.
interface Sig { name: string; category: string; html?: (string | RegExp)[]; header?: string[]; cookie?: string[] }

const SIGS: Sig[] = [
  // CMS e criadores de site
  { name: "WordPress",        category: "CMS",            html: ["/wp-content/", "/wp-includes/", 'content="wordpress'] },
  { name: "Elementor",        category: "CMS",            html: ["elementor-frontend", "/plugins/elementor/"] },
  { name: "Wix",              category: "CMS",            html: ["static.wixstatic.com", "wix-bolt", "x-wix-"], header: ["x-wix-request-id"] },
  { name: "Webflow",          category: "CMS",            html: ["webflow.js", "data-wf-site", "assets.website-files.com", "cdn.prod.website-files.com"] },
  { name: "Squarespace",      category: "CMS",            html: ["static1.squarespace.com", "squarespace-cdn"] },
  { name: "Joomla",           category: "CMS",            html: ['content="joomla', "/media/jui/", "/components/com_"] },
  { name: "Drupal",           category: "CMS",            html: ["drupal.settings", "/sites/default/files/", 'content="drupal'], header: ["x-drupal-cache", "x-generator:drupal"] },
  { name: "Duda",             category: "CMS",            html: ["dudamobile.com", "irp.cdn-website.com"] },
  { name: "Hostinger Website Builder", category: "CMS",   html: ["zyrosite.com", "assets.zyrosite"] },
  { name: "Ghost",            category: "CMS",            html: ['content="ghost'] },
  { name: "HubSpot CMS",      category: "CMS",            html: ["hs-sites.com", "hubspotusercontent", "/hs/hsstatic/"] },

  // E-commerce
  { name: "Shopify",          category: "E-commerce",     html: ["cdn.shopify.com", "shopify.theme"], header: ["x-shopify-stage", "x-shopid"] },
  { name: "VTEX",             category: "E-commerce",     html: ["vtexassets.com", "vteximg.com.br", "vtex.render", "io.vtex.com.br"], header: ["x-vtex-"] },
  { name: "Nuvemshop",        category: "E-commerce",     html: ["nuvemshop", "tiendanube", "d26lpennugtm8s.cloudfront.net"] },
  { name: "Tray",             category: "E-commerce",     html: ["tray.com.br", "traycorp", "images.tcdn.com.br"] },
  { name: "Loja Integrada",   category: "E-commerce",     html: ["lojaintegrada.com.br", "cdn.awsli.com.br"] },
  { name: "Magento",          category: "E-commerce",     html: ["mage/cookies", "magento", "/static/version"], cookie: ["mage-"] },
  { name: "WooCommerce",      category: "E-commerce",     html: ["woocommerce", "wc-ajax"] },
  { name: "Wake (Fbits)",     category: "E-commerce",     html: ["fbits.net", "wake.tech"] },
  { name: "Mercado Shops",    category: "E-commerce",     html: ["mercadoshops"] },

  // Pagamentos
  { name: "Mercado Pago",     category: "Pagamentos",     html: ["mercadopago.com", "sdk.mercadopago"] },
  { name: "PagSeguro",        category: "Pagamentos",     html: ["pagseguro.uol.com.br", "pagseguro.com.br"] },
  { name: "Stripe",           category: "Pagamentos",     html: ["js.stripe.com"] },
  { name: "Pagar.me",         category: "Pagamentos",     html: ["pagar.me", "pagarme"] },

  // Analytics e mídia
  { name: "Google Analytics", category: "Analytics",      html: ["google-analytics.com/analytics.js", "gtag/js?id=g-", "gtag('config', 'g-", 'gtag("config","g-'] },
  { name: "Google Tag Manager", category: "Analytics",    html: ["googletagmanager.com/gtm.js", "gtm-"] },
  { name: "Google Ads",       category: "Publicidade",    html: ["googleadservices.com", "gtag/js?id=aw-"] },
  { name: "Meta Pixel",       category: "Publicidade",    html: ["connect.facebook.net", "fbq('init'", 'fbq("init"'] },
  { name: "LinkedIn Insight", category: "Publicidade",    html: ["snap.licdn.com", "_linkedin_partner_id"] },
  { name: "TikTok Pixel",     category: "Publicidade",    html: ["analytics.tiktok.com"] },
  { name: "Hotjar",           category: "Analytics",      html: ["static.hotjar.com", "hotjar"] },
  { name: "Microsoft Clarity", category: "Analytics",     html: ["clarity.ms"] },
  { name: "Adobe Analytics",  category: "Analytics",      html: ["omtrdc.net", "adobedtm.com", "assets.adobedtm"] },
  { name: "Mixpanel",         category: "Analytics",      html: ["cdn.mxpnl.com", "mixpanel"] },
  { name: "Segment",          category: "Analytics",      html: ["cdn.segment.com"] },
  { name: "Amplitude",        category: "Analytics",      html: ["cdn.amplitude.com"] },

  // Marketing, CRM e automação
  { name: "RD Station",       category: "Marketing e CRM", html: ["d335luupugsy2.cloudfront.net", "rdstation", "rd-station"] },
  { name: "HubSpot",          category: "Marketing e CRM", html: ["js.hs-scripts.com", "js.hsforms.net", "hs-analytics", "js.hs-banner.com"] },
  { name: "Salesforce",       category: "Marketing e CRM", html: ["my.salesforce.com", "salesforce.com/", "pardot.com", "pi.pardot", "exacttarget", "marketingcloudapis"] },
  { name: "ActiveCampaign",   category: "Marketing e CRM", html: ["activehosted.com", "trackcmp.net"] },
  { name: "Mailchimp",        category: "Marketing e CRM", html: ["list-manage.com", "chimpstatic.com"] },
  { name: "Brevo (Sendinblue)", category: "Marketing e CRM", html: ["sibforms.com", "sendinblue", "brevo.com"] },
  { name: "Leadlovers",       category: "Marketing e CRM", html: ["leadlovers"] },
  { name: "Zoho",             category: "Marketing e CRM", html: ["zoho.com", "zohopublic", "salesiq.zoho"] },
  { name: "Pipedrive",        category: "Marketing e CRM", html: ["pipedrive", "pipedriveassets"] },
  { name: "Kommo (amoCRM)",   category: "Marketing e CRM", html: ["kommo.com", "amocrm"] },
  { name: "Ploomes",          category: "Marketing e CRM", html: ["ploomes"] },
  { name: "Agendor",          category: "Marketing e CRM", html: ["agendor"] },
  { name: "Calendly",         category: "Agendamento",     html: ["assets.calendly.com", "calendly.com/"] },

  // Atendimento e chat
  { name: "Zendesk",          category: "Atendimento",     html: ["zdassets.com", "zendesk"] },
  { name: "Intercom",         category: "Atendimento",     html: ["widget.intercom.io", "intercomcdn"] },
  { name: "JivoChat",         category: "Atendimento",     html: ["code.jivosite.com", "jivosite", "jivochat"] },
  { name: "Tawk.to",          category: "Atendimento",     html: ["embed.tawk.to"] },
  { name: "Octadesk",         category: "Atendimento",     html: ["octadesk"] },
  { name: "Blip",             category: "Atendimento",     html: ["blip.ai", "blipchat"] },
  { name: "Zenvia",           category: "Atendimento",     html: ["zenvia"] },
  { name: "Huggy",            category: "Atendimento",     html: ["huggy.app", "huggy.io"] },
  { name: "Movidesk",         category: "Atendimento",     html: ["movidesk"] },
  { name: "Freshdesk",        category: "Atendimento",     html: ["freshchat", "freshdesk", "freshworks"] },
  { name: "Crisp",            category: "Atendimento",     html: ["client.crisp.chat"] },
  { name: "Botão de WhatsApp", category: "Atendimento",    html: ["wa.me/", "api.whatsapp.com/send", "web.whatsapp.com/send"] },

  // Recrutamento
  { name: "Gupy",             category: "Recrutamento",    html: ["gupy.io"] },
  { name: "Kenoby",           category: "Recrutamento",    html: ["kenoby"] },
  { name: "Sólides",          category: "Recrutamento",    html: ["solides.com.br", "vagas.solides"] },

  // Privacidade
  { name: "OneTrust",         category: "Privacidade (LGPD)", html: ["cdn.cookielaw.org", "onetrust"] },
  { name: "Cookiebot",        category: "Privacidade (LGPD)", html: ["consent.cookiebot.com"] },
  { name: "AdOpt",            category: "Privacidade (LGPD)", html: ["goadopt.io", "tag.goadopt"] },

  // Infraestrutura e hospedagem
  { name: "Cloudflare",       category: "Infraestrutura",  header: ["cf-ray", "server:cloudflare"] },
  { name: "Amazon Web Services", category: "Infraestrutura", header: ["x-amz-cf-id", "x-amz-request-id", "server:amazons3", "server:awselb"], html: ["amazonaws.com"] },
  { name: "Google Cloud",     category: "Infraestrutura",  header: ["server:gws", "server:google frontend", "x-goog-"], html: ["storage.googleapis.com"] },
  { name: "Microsoft Azure",  category: "Infraestrutura",  header: ["x-azure-ref", "x-ms-request-id"], html: ["azureedge.net", "blob.core.windows.net"] },
  { name: "Vercel",           category: "Infraestrutura",  header: ["x-vercel-id", "server:vercel"] },
  { name: "Netlify",          category: "Infraestrutura",  header: ["x-nf-request-id", "server:netlify"] },
  { name: "Akamai",           category: "Infraestrutura",  header: ["x-akamai-transformed", "server:akamaighost"] },
  { name: "Locaweb",          category: "Infraestrutura",  html: ["locaweb"] },
  { name: "Hostinger",        category: "Infraestrutura",  header: ["platform:hostinger", "server:hostinger"] },
  { name: "Nginx",            category: "Servidor web",    header: ["server:nginx"] },
  { name: "Apache",           category: "Servidor web",    header: ["server:apache"] },
  { name: "LiteSpeed",        category: "Servidor web",    header: ["server:litespeed"] },
  { name: "Microsoft IIS",    category: "Servidor web",    header: ["server:microsoft-iis"] },
  { name: "PHP",              category: "Linguagem",       header: ["x-powered-by:php"], cookie: ["phpsessid"] },
  { name: "ASP.NET",          category: "Linguagem",       header: ["x-aspnet-version", "x-powered-by:asp.net"], cookie: ["asp.net_sessionid"], html: ["__viewstate"] },
  { name: "Java",             category: "Linguagem",       cookie: ["jsessionid"] },

  // Frameworks de front
  { name: "Next.js",          category: "Front-end",       html: ["/_next/static/", "__next_data__"], header: ["x-powered-by:next.js"] },
  { name: "Nuxt",             category: "Front-end",       html: ["/_nuxt/", "window.__nuxt__"] },
  { name: "React",            category: "Front-end",       html: ["data-reactroot", "react-dom", "__react"] },
  { name: "Vue.js",           category: "Front-end",       html: ["data-v-", "vue.min.js", "vue.runtime"] },
  { name: "Angular",          category: "Front-end",       html: ["ng-version=", "ng-app"] },
  { name: "Gatsby",           category: "Front-end",       html: ["___gatsby"] },
  { name: "jQuery",           category: "Front-end",       html: ["jquery.min.js", "jquery.js", "/jquery-"] },
  { name: "Bootstrap",        category: "Front-end",       html: ["bootstrap.min.css", "bootstrap.min.js", "bootstrap.bundle"] },
  { name: "Tailwind CSS",     category: "Front-end",       html: ["tailwindcss"] },

  // Outros
  { name: "Google reCAPTCHA", category: "Segurança",       html: ["google.com/recaptcha", "recaptcha/api.js"] },
  { name: "hCaptcha",         category: "Segurança",       html: ["hcaptcha.com"] },
  { name: "YouTube",          category: "Vídeo",           html: ["youtube.com/embed", "youtube-nocookie.com"] },
  { name: "Vimeo",            category: "Vídeo",           html: ["player.vimeo.com"] },
  { name: "Typeform",         category: "Formulários",     html: ["typeform.com"] },
  { name: "Google Maps",      category: "Mapas",           html: ["maps.googleapis.com", "google.com/maps/embed"] },
  { name: "Sentry",           category: "Monitoramento",   html: ["browser.sentry-cdn.com", "sentry.io"] },
  { name: "New Relic",        category: "Monitoramento",   html: ["js-agent.newrelic.com", "nr-data.net"] },
  { name: "Datadog",          category: "Monitoramento",   html: ["datadoghq", "dd_rum"] },
];

// Só a parte "técnica" da página: as tags (menos links <a> e imagens), o conteúdo dos
// <script> e <style>. O texto visível fica de fora, senão um site que CITA
// "integração com Pipedrive" viraria usuário de Pipedrive.
function technicalHaystack(html: string): string {
  const parts: string[] = [];
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const attrs = m[1] ?? "", body = m[2] ?? "";
    parts.push(`<script${attrs}>`);
    // Script de DADOS (JSON, __NEXT_DATA__, streaming do Next) carrega o texto
    // da página: fica de fora. Script de código entra inteiro.
    if (/application\/(ld\+)?json|__NEXT_DATA__|__NUXT_DATA__/i.test(attrs) || /^\s*(self\.__next_f|window\.__NUXT__\s*=\s*\{)/.test(body)) {
      continue;
    }
    parts.push(body);
  }
  for (const m of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) parts.push(m[1]!);
  const noScripts = html.replace(/<script\b[\s\S]*?<\/script>/gi, " ").replace(/<style\b[\s\S]*?<\/style>/gi, " ");
  for (const m of noScripts.matchAll(/<(?!(?:a|img|source|picture|image|use)[\s>/]|\/)[a-z][^>]*>/gi)) parts.push(m[0]);
  return parts.join("\n");
}

function detectTechnologies(html: string, headers: Headers): Technology[] {
  const h = technicalHaystack(html).toLowerCase();
  const anchors = [...html.matchAll(/<a\b[^>]*>/gi)].map((m) => m[0].toLowerCase()).join("\n");
  const hdr: string[] = [];
  headers.forEach((v, k) => hdr.push(`${k.toLowerCase()}:${v.toLowerCase()}`));
  const cookies = (headers.get("set-cookie") ?? "").toLowerCase();

  const found: Technology[] = [];
  for (const s of SIGS) {
    // Botão de WhatsApp é um link <a>; o resto vem só da parte técnica.
    const hay = s.name === "Botão de WhatsApp" ? `${h}\n${anchors}` : h;
    const byHtml = s.html?.some((p) => (typeof p === "string" ? hay.includes(p) : p.test(hay))) ?? false;
    const byHeader = s.header?.some((p) => {
      const [name, val] = p.includes(":") ? [p.slice(0, p.indexOf(":")), p.slice(p.indexOf(":") + 1)] : [p, ""];
      return hdr.some((line) => line.startsWith(name) && (!val || line.slice(line.indexOf(":") + 1).includes(val)));
    }) ?? false;
    const byCookie = s.cookie?.some((c) => cookies.includes(c)) ?? false;
    if (byHtml || byHeader || byCookie) found.push({ name: s.name, category: s.category });
  }
  // WooCommerce implica WordPress; Elementor também.
  if (found.some((t) => t.name === "WooCommerce" || t.name === "Elementor") && !found.some((t) => t.name === "WordPress")) {
    found.push({ name: "WordPress", category: "CMS" });
  }
  // Magento é muito genérico pela palavra: só vale com outro sinal da plataforma.
  return found.filter((t) => t.name !== "Magento" || /mage\/cookies|static\/version\d/.test(h) || cookies.includes("mage-"));
}

// ─── Rede segura ─────────────────────────────────────────────────────────────

const HOST_RE = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/i;

export function normalizeDomain(input: string): string | null {
  let s = (input || "").trim().toLowerCase();
  if (!s) return null;
  try { if (/^https?:\/\//.test(s)) s = new URL(s).hostname; } catch { return null; }
  s = s.replace(/^www\./, "").replace(/\/.*$/, "").replace(/:\d+$/, "");
  return HOST_RE.test(s) ? s : null;
}

function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number) as [number, number];
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase();
  return v === "::1" || v === "::" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe80") || v.startsWith("::ffff:");
}

async function hostIsPublic(host: string): Promise<boolean> {
  if (!HOST_RE.test(host)) return false;
  try {
    const addrs = await Promise.race([
      dns.lookup(host, { all: true }),
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error("dns timeout")), 4000)),
    ]);
    return addrs.length > 0 && addrs.every((a) => !isPrivateIp(a.address));
  } catch { return false; }
}

async function readLimited(res: Response): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done || !value) break;
    chunks.push(value);
    total += value.length;
    if (total >= MAX_BYTES) { await reader.cancel().catch(() => {}); break; }
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(Buffer.concat(chunks));
}

// GET seguindo até 5 redirecionamentos, conferindo cada host.
async function safeGet(url: string, timeoutMs = 9000): Promise<{ res: Response; body: string; url: string } | null> {
  let current = url;
  for (let hop = 0; hop < 5; hop++) {
    let u: URL;
    try { u = new URL(current); } catch { return null; }
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    if (u.port && u.port !== "80" && u.port !== "443") return null;
    if (!(await hostIsPublic(u.hostname))) return null;
    let res: Response;
    try {
      res = await fetch(u, {
        redirect: "manual",
        headers: { "User-Agent": UA, "Accept": "text/html,application/xhtml+xml", "Accept-Language": "pt-BR,pt;q=0.9" },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch { return null; }
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      current = new URL(res.headers.get("location")!, u).toString();
      continue;
    }
    const type = res.headers.get("content-type") ?? "";
    if (type && !/html|text/i.test(type)) return null;
    return { res, body: await readLimited(res), url: u.toString() };
  }
  return null;
}

// ─── Extração de identidade ──────────────────────────────────────────────────

function decodeEntities(s: string): string {
  return s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
}

function meta(html: string, attr: "property" | "name", key: string): string | null {
  const re1 = new RegExp(`<meta[^>]+${attr}=["']${key}["'][^>]*content=["']([^"']+)["']`, "i");
  const re2 = new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]*${attr}=["']${key}["']`, "i");
  const m = html.match(re1) ?? html.match(re2);
  return m ? decodeEntities(m[1]!) : null;
}

function validCnpj(d: string): boolean {
  if (!/^\d{14}$/.test(d) || /^(\d)\1{13}$/.test(d)) return false;
  const calc = (len: number) => {
    const w = len === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    const sum = w.reduce((acc, wi, i) => acc + wi * Number(d[i]), 0);
    const r = sum % 11;
    return r < 2 ? 0 : 11 - r;
  };
  return calc(12) === Number(d[12]) && calc(13) === Number(d[13]);
}

function extractIdentity(html: string) {
  const text = html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ");
  const cnpjs = [...new Set([...text.matchAll(/\b(\d{2})\.?(\d{3})\.?(\d{3})\s?\/?\s?(\d{4})\s?-?\s?(\d{2})\b/g)]
    .map((m) => m.slice(1, 6).join("")).filter(validCnpj))];
  const emails = [...new Set([...text.matchAll(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi)].map((m) => m[0].toLowerCase())
    .filter((e) => !/\.(png|jpe?g|gif|svg|webp)$/.test(e) && !/sentry|wixpress|example|domain\.com/.test(e)))].slice(0, 8);
  const phones = [...new Set([...text.matchAll(/(?:\+?55\s?)?\(?\b([1-9]{2})\)?\s?(9?\s?\d{4})[\s.-]?(\d{4})\b/g)]
    .map((m) => `(${m[1]}) ${m[2]!.replace(/\s/g, "")}-${m[3]}`))].slice(0, 6);
  const titleM = html.match(/<title[^>]*>([^<]{1,200})<\/title>/i);
  return {
    cnpjs, emails, phones,
    title:       titleM ? decodeEntities(titleM[1]!) : null,
    siteName:    meta(html, "property", "og:site_name"),
    description: meta(html, "name", "description") ?? meta(html, "property", "og:description"),
  };
}

const CONTACT_PATHS = ["/contato", "/fale-conosco", "/quem-somos", "/sobre", "/contact"];

export async function inspectSite(rawDomain: string): Promise<SiteInspection | null> {
  const domain = normalizeDomain(rawDomain);
  if (!domain) return null;

  const cacheKey = `siteinsp:v1:${domain}`;
  const cached = await cacheGetJson<SiteInspection>(cacheKey);
  if (cached) return cached;

  let home = await safeGet(`https://${domain}/`);
  if (!home || home.res.status >= 400) home = (await safeGet(`https://www.${domain}/`)) ?? (await safeGet(`http://${domain}/`)) ?? home;

  const empty: SiteInspection = {
    domain, reachable: false, finalUrl: null, siteName: null, title: null, description: null,
    cnpjs: [], emails: [], phones: [], technologies: [], checkedAt: new Date().toISOString(),
  };
  if (!home || home.res.status >= 400 || !home.body) {
    await cacheSetJson(cacheKey, empty, 24 * 3600); // site fora do ar: tenta de novo amanhã
    return empty;
  }

  const id = extractIdentity(home.body);
  let { cnpjs, emails, phones } = id;

  // CNPJ costuma estar no rodapé; se não está na home, tenta as páginas de contato.
  if (cnpjs.length === 0) {
    const base = new URL(home.url);
    const pages = await Promise.all(CONTACT_PATHS.slice(0, 3).map((p) => safeGet(new URL(p, base).toString(), 6000).catch(() => null)));
    for (const pg of pages) {
      if (!pg || pg.res.status >= 400) continue;
      const more = extractIdentity(pg.body);
      cnpjs = [...new Set([...cnpjs, ...more.cnpjs])];
      emails = [...new Set([...emails, ...more.emails])].slice(0, 8);
      phones = [...new Set([...phones, ...more.phones])].slice(0, 6);
    }
  }

  const technologies = detectTechnologies(home.body, home.res.headers)
    .sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));

  const result: SiteInspection = {
    domain,
    reachable:   true,
    finalUrl:    home.url,
    siteName:    id.siteName,
    title:       id.title,
    description: id.description,
    cnpjs, emails, phones,
    technologies,
    checkedAt:   new Date().toISOString(),
  };
  await cacheSetJson(cacheKey, result, TTL);
  return result;
}
