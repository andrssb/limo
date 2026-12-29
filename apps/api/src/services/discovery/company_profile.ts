// Ficha da empresa (estilo "company page" do Apollo): dados da Receita, sócios e
// as pessoas com cargo que aparecem no Google sobre o LinkedIn.
//
// Duas etapas, para a tela abrir na hora:
//   1) getCompanyProfile  — só banco (RF + sócios). Grátis e rápido.
//   2) getCompanyPeople   — site oficial, página da empresa no LinkedIn e pessoas
//      com cargo via Serper. Até ~4 créditos Serper na 1ª vez; depois tudo vem do
//      cache (14 a 30 dias), então reabrir a ficha não gasta nada.

import { getDb } from "@limo/db";
import { sql } from "drizzle-orm";
import { buildFromLocalRow, type DiscoveredCompany } from "./company_discovery_engine.js";
import { findOfficialSite, isOfficialDomain } from "./site_finder.js";
import { findSocios } from "../enrichment/engine/socios_finder.js";
import { findLeadersViaSerp, findCompanyLinkedinPage, serperConfigured } from "../enrichment/engine/serper.js";
import { scanSite } from "../crawler/company_site.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface CompanyProfile extends DiscoveredCompany {
  main_cnae:           string | null;
  registration_status: string | null;
  company_size:        string | null;
  capital_social:      number | null;
  socios: { name: string; cargo: string }[];
}

export interface CompanyPerson {
  name:        string;
  firstName:   string;
  lastName:    string;
  jobTitle:    string;
  area:        string;
  seniority:   string;
  linkedinUrl: string | null;
}

export interface CompanyPeopleResult {
  domain:          string | null;
  website:         string | null;
  linkedinCompany: string | null;
  people:          CompanyPerson[];
  searched:        boolean;   // false quando o Serper não está configurado
}

function formatCnpj(d: string): string {
  return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12, 14)}`;
}

// Aceita o id da base (uuid) ou o CNPJ (14 dígitos, com ou sem máscara).
export async function getCompanyProfile(key: string): Promise<CompanyProfile | null> {
  const db = getDb();
  let where;
  if (UUID_RE.test(key)) {
    where = sql`cs.id = ${key}`;
  } else {
    const d = key.replace(/\D/g, "");
    if (d.length !== 14) return null;
    where = sql`cs.cnpj IN (${formatCnpj(d)}, ${d})`;
  }

  const rows: any[] = await db.execute(sql`
    SELECT cs.id, cs.cnpj, cs.legal_name, cs.trade_name, cs.state, cs.city,
           cs.company_size, cs.capital_social, cs.main_cnae, cs.registration_status,
           cs.sector, cs.opening_date, cs.public_phone, cs.public_email,
           cs.top_domain, cs.top_website_url, cs.secondary_cnaes
    FROM companies_search cs
    WHERE ${where}
    LIMIT 1
  `);
  const r = rows[0];
  if (!r) return null;

  const socios = await findSocios(r.cnpj);
  return {
    ...buildFromLocalRow(r),
    main_cnae:           r.main_cnae ?? null,
    registration_status: r.registration_status ?? null,
    company_size:        r.company_size ?? null,
    capital_social:      r.capital_social != null ? Number(r.capital_social) : null,
    socios: socios.map((s) => ({
      name:  titleCase(`${s.firstName} ${s.lastName}`.trim()),
      cargo: s.cargo,
    })),
  };
}

// ─── Pessoas ────────────────────────────────────────────────────────────────

// Buscas de 10 resultados (o plano grátis do Serper recusa mais que 10), todas
// com o nome curto da marca (o nome da página da empresa no LinkedIn quando
// existe): perfis citam "Transcourier", quase nunca a razão social inteira.
// Uma geral, uma por liderança e uma por cargos de operação/áreas de compra.
const ROLE_QUERIES: { roles: string[]; num: number }[] = [
  { roles: [], num: 10 },
  { roles: ["diretor", "gerente", "head", "ceo", "sócio", "fundador"], num: 10 },
  { roles: ["coordenador", "supervisor", "analista", "comercial", "compras", "logística"], num: 10 },
];

const AREAS: [string, RegExp][] = [
  ["Logística",  /log[ií]stic|log[ií]stica|expedi|transport|frota|armaz|supply|cadeia de suprimento|warehouse|distribui/i],
  ["Compras",    /compra|suprimento|procurement|purchas|buyer|sourcing/i],
  ["Comercial",  /comercial|vendas|sales|neg[oó]cio|key account|account|trade|marketing|cliente/i],
  ["Operações",  /opera[cç]|produ[cç]|industrial|f[aá]brica|manufatur|planejamento|pcp|qualidade|manuten/i],
  ["Financeiro", /financ|cont[aá]b|fiscal|controlad|tesour|cfo|custos|tax|tribut|account(ing|ant)/i],
  ["TI",         /\bti\b|tecnologia|sistemas|software|desenvolv|dados|\bit\b|infra|\bcto\b|engineering|engenharia de software/i],
  ["RH",         /\brh\b|recursos humanos|pessoas|talent|people|dho|recrut/i],
  ["Diretoria",  /\bceo\b|chief|presidente|s[oó]ci|fundador|founder|owner|propriet|diretor geral|managing director|executive director/i],
];

const SENIORITIES: [string, RegExp][] = [
  ["Diretoria",   /\bceo\b|\bc[ofmt]o\b|chief|presidente|s[oó]ci|fundador|founder|owner|diretor|director|\bvp\b|vice/i],
  ["Gerência",    /gerente|manager|head|superintendente/i],
  ["Coordenação", /coordenador|coordinator|supervisor|l[ií]der|lead|encarregad/i],
];

function classify(title: string, table: [string, RegExp][], fallback: string): string {
  for (const [label, re] of table) if (re.test(title)) return label;
  return fallback;
}

function titleCase(s: string): string {
  return s.toLowerCase().replace(/(^|\s)(\p{L})/gu, (_m, sp, ch) => sp + ch.toUpperCase())
    .replace(/\s(De|Da|Do|Das|Dos|E)\s/g, (m) => m.toLowerCase());
}

const BRAZIL_SIGNAL = /brasil|brazil|experiência|localidade|formação acadêmica|conexões|seguidores|são paulo|rio de janeiro|belo horizonte|curitiba|porto alegre|campinas|joinville|salvador|recife|fortaleza|goiânia|manaus|bel[eé]m|florian[oó]polis|vit[oó]ria|\b(SP|RJ|MG|PR|SC|RS|BA|ES|GO|PE|CE|PA|AM|DF|MT|MS)\b|\b(na|no|em|de)\s/;

// Palavras que identificam a empresa (para tirar o nome dela de dentro do cargo).
function companyTokens(c: CompanyProfile): string[] {
  const generic = /^(ltda|eireli|s\/?a|me|epp|do|da|de|dos|das|e|brasil|industria|indústria|comercio|comércio|grupo)$/i;
  return [...new Set(`${c.trade_name ?? ""} ${c.legal_name}`.toLowerCase().split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length > 3 && !generic.test(t)))];
}

const ROLE_WORD = /diretor|director|gerente|manager|head|coordenador|coordinator|supervisor|l[ií]der|lead|analista|analyst|assistente|assistant|auxiliar|t[eé]cnic|engenheir|engineer|comprador|buyer|vendedor|consultor|especialista|specialist|executiv|ceo|cfo|cto|coo|presidente|s[oó]cio|fundador|founder|propriet|encarregad|operador|estagi|trainee|representante|account|planejador|controller|motorista|conferente|almoxarif/i;

// O título do LinkedIn às vezes traz a EMPRESA onde estaria o cargo ("Nome -
// Andritz Hydro") ou o cargo com "at Empresa". Limpa o sufixo da empresa e, se
// não sobrar cargo, tenta tirar do trecho do Google ("Analista de compras na X").
function cleanRole(role: string, snippet: string, tokens: string[]): string {
  const hasToken = (s: string) => tokens.some((t) => s.toLowerCase().includes(t));
  let r = role.replace(/\s+(at|na|no|em|@|\|)\s+.*$/i, "").replace(/\s*\.\.\.$/, "").trim();
  if (r && ROLE_WORD.test(r)) return r;
  const m = snippet.match(/([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ\/&\- ]{2,60}?)\s+(?:na|no|at|em)\s+([A-Za-zÀ-ÿ0-9][^.·|,]{1,60})/);
  if (m && ROLE_WORD.test(m[1]!) && hasToken(m[2]!)) return m[1]!.trim();
  return "";
}

// Nome curto para a busca: nome fantasia quando existe, senão a razão social sem
// o sufixo societário (o Google/LinkedIn quase nunca usa "LTDA").
// Sem nome fantasia, pega o começo da razão social até a 1ª palavra genérica
// (no máx. 2 palavras): "ANTOLINI DO BRASIL PEDRAS" vira "Antolini", "APPLE
// COMPUTER BRASIL" vira "Apple Computer". A razão social inteira entre aspas
// quase nunca aparece no LinkedIn.
const NAME_STOP = /^(ltda|eireli|s\/?a|me|epp|ltd|do|da|de|dos|das|e|brasil|brasileira|industria|indústria|industrial|comercio|comércio|comercial|importacao|importação|exportacao|exportação|servicos|serviços|participacoes|participações|grupo|cia|companhia)\.?$/i;
function stripSuffix(n: string): string {
  return n.replace(/\b(ltda|eireli|s\/?a|me|epp|ltd)\b\.?/gi, "").replace(/[.,]+\s*$/, "").replace(/\s{2,}/g, " ").trim();
}

// Nome "completo" para as buscas por cargo: nome fantasia, ou a razão social
// sem o sufixo societário.
function fullSearchName(c: CompanyProfile): string {
  return stripSuffix((c.trade_name && c.trade_name.trim()) || c.legal_name);
}

function searchName(c: CompanyProfile): string {
  if (c.trade_name && c.trade_name.trim()) return stripSuffix(c.trade_name);
  const words = c.legal_name.replace(/[.,]/g, " ").split(/\s+/).filter(Boolean);
  const out: string[] = [];
  for (const w of words) {
    if (NAME_STOP.test(w)) { if (out.length) break; else continue; }
    out.push(w);
    if (out.length === 2) break;
  }
  return titleCase(out.join(" ") || c.legal_name);
}

// Espera no máximo `ms`; se estourar, devolve `fallback` e deixa a promessa
// terminar por trás (o resultado fica no cache para a próxima abertura).
function within<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([p, new Promise<T>((r) => setTimeout(() => r(fallback), ms))]);
}

export async function getCompanyPeople(c: CompanyProfile): Promise<CompanyPeopleResult> {
  let domain  = c.domain;
  let website = c.website;

  if (!serperConfigured()) {
    return { domain, website, linkedinCompany: null, people: [], searched: false };
  }

  const short = searchName(c);        // "Antolini", nome fantasia sem sufixo
  const fullName = fullSearchName(c); // razão social sem o sufixo societário
  const tokens = companyTokens(c);

  // 1) Site e página da empresa no LinkedIn em paralelo. O nome da página do
  //    LinkedIn é o nome que os funcionários usam no perfil.
  const [site, page] = await Promise.all([
    domain ? Promise.resolve(null) : within(findOfficialSite(c.legal_name, { city: c.city, state: c.state, cnpj: c.cnpj, tradeName: c.trade_name }).catch(() => null), 8_000, null),
    within(findCompanyLinkedinPage(c.legal_name, c.trade_name ?? undefined).catch(() => null), 8_000, null),
  ]);
  // O cache do buscador de site pode guardar um diretório (ex.: Jusbrasil) de
  // antes do filtro: confere de novo aqui.
  if (site && isOfficialDomain(site.domain)) { domain = site.domain; website = site.website; }

  const pageName = page?.name && tokens.some((t) => page.name!.toLowerCase().includes(t)) ? stripSuffix(page.name) : null;
  const brand = pageName || short;

  // 2) Buscas de pessoas pela marca, mais uma pela razão social quando ela é
  //    curta e diferente (empresas sem nome fantasia), mais o site (grátis).
  const names = [brand];
  if (fullName.toLowerCase() !== brand.toLowerCase() && fullName.split(/\s+/).length <= 4) names.push(fullName);
  const sitePromise = domain ? scanSite(domain).catch(() => null) : Promise.resolve(null);
  const batches = await Promise.all([
    ...ROLE_QUERIES.map((q) => findLeadersViaSerp(brand, q.roles, undefined, q.num).catch(() => [])),
    ...names.slice(1).map((n) => findLeadersViaSerp(n, [], undefined, 10).catch(() => [])),
  ]);
  const siteScan = await within(sitePromise, 6_000, null);
  const linkedinCompany = page?.url ?? null;

  const seen = new Set<string>();
  const people: CompanyPerson[] = [];
  for (const p of batches.flat()) {
    // Perfil de outro país (no.linkedin.com, ca.linkedin.com...): a empresa é
    // global e a pessoa não é da operação brasileira.
    if (p.linkedinUrl && !/^https?:\/\/(www\.|br\.)?linkedin\.com\//i.test(p.linkedinUrl)) continue;
    let full = `${p.firstName} ${p.lastName}`.trim();
    // Nome todo ou parte em maiúsculas ("JONES NEY MATEUS correa"): normaliza.
    if (full.split(" ").some((w) => w.length > 2 && w === w.toUpperCase())) full = titleCase(full);
    const k = full.toLowerCase();
    if (!full || seen.has(k)) continue;
    seen.add(k);
    // Sobrenome igual ao nome da empresa ("Mike Antolini") não prova vínculo: a
    // empresa tem que aparecer no cargo ou no trecho, fora do nome da pessoa.
    const ctx = `${p.jobTitle} ${p.snippet}`.toLowerCase().split(full.toLowerCase()).join(" ");
    if (!tokens.some((t) => ctx.includes(t))) continue;
    // Empresa global: fica só quem tem sinal de Brasil (perfil br., texto em
    // português do LinkedIn, ou cidade/país brasileiro no trecho).
    if (!/^https?:\/\/br\.linkedin/i.test(p.linkedinUrl ?? "") && !BRAZIL_SIGNAL.test(`${p.jobTitle} ${p.snippet}`)) continue;
    const jobTitle = cleanRole(p.jobTitle, p.snippet, tokens);
    people.push({
      name:        full,
      firstName:   full.split(" ")[0]!,
      lastName:    full.split(" ").slice(1).join(" "),
      jobTitle:    jobTitle || "Cargo não informado",
      area:        jobTitle ? classify(jobTitle, AREAS, "Outros") : "Outros",
      seniority:   jobTitle ? classify(jobTitle, SENIORITIES, "Equipe") : "Equipe",
      linkedinUrl: p.linkedinUrl ?? null,
    });
  }

  // Pessoas que aparecem no próprio site (equipe, diretoria, contato).
  for (const sp of siteScan?.people ?? []) {
    const full = titleCase(`${sp.firstName} ${sp.lastName}`.trim());
    const k = full.toLowerCase();
    if (!full || seen.has(k) || full.split(" ").length < 2) continue;
    seen.add(k);
    const jobTitle = (sp.jobTitle || "").trim();
    people.push({
      name:        full,
      firstName:   full.split(" ")[0]!,
      lastName:    full.split(" ").slice(1).join(" "),
      jobTitle:    jobTitle || "Cargo não informado",
      area:        jobTitle ? classify(jobTitle, AREAS, "Outros") : "Outros",
      seniority:   jobTitle ? classify(jobTitle, SENIORITIES, "Equipe") : "Equipe",
      linkedinUrl: null,
    });
  }

  const rank: Record<string, number> = { "Diretoria": 0, "Gerência": 1, "Coordenação": 2, "Equipe": 3 };
  people.sort((a, b) => (rank[a.seniority] ?? 9) - (rank[b.seniority] ?? 9) || a.name.localeCompare(b.name));

  return { domain, website, linkedinCompany, people, searched: true };
}
