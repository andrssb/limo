import { getDb } from "@limo/db";
import { sql } from "drizzle-orm";
import { getCnaesForSector, selectTopCnaes } from "./sector_cnae_mapper.js";
import { enrichEmployeeCount } from "./employee_count_enricher.js";
import { enrichRevenue }       from "./revenue_enricher.js";
import { canonicalDomain, cnpjDigits } from "../enrichment/engine/company_resolver.js";
import { config } from "../../config.js";
import { findOfficialSite } from "./site_finder.js";

// Resolve a company domain to a Receita Federal CNPJ (digits-only) by looking it
// up in disc_company_domains. Used to tie LinkedIn-scraped people to RF companies.
export async function resolveCnpjByDomain(domain?: string | null): Promise<string | null> {
  const d = canonicalDomain(domain);
  if (!d) return null;
  const db = getDb();
  try {
    const rows: any[] = await db.execute(sql`
      SELECT c.cnpj
      FROM disc_company_domains dd
      JOIN disc_companies c ON c.id = dd.company_id
      WHERE lower(dd.domain) = ${d}
      ORDER BY dd.confidence DESC
      LIMIT 1
    `);
    return cnpjDigits(rows[0]?.cnpj ?? null);
  } catch {
    return null;
  }
}

// ─── Output type ──────────────────────────────────────────────────────────────

export interface DiscoveredCompany {
  id?:     string;
  cnpj:    string | null;
  legal_name: string;
  trade_name: string | null;
  state:   string | null;
  city:    string | null;

  // RF-sourced fields (null for AI-generated results)
  sector:       string | null;
  domain:       string | null;   // just hostname, e.g. "empresa.com.br"
  opening_date: string | null;   // ISO date "YYYY-MM-DD"
  public_phone: string | null;   // RF cadastral phone "(DDD) NUMBER"
  public_email: string | null;   // RF cadastral email

  website:      string | null;
  website_type: string;   // 'confirmed' | 'estimated' | 'unavailable'

  employee_count:       number | null;
  employee_count_range: string | null;
  employee_count_type:  string;
  employee_confidence:  number;

  revenue:              number | null;
  revenue_range:        string | null;
  revenue_type:         string;
  revenue_confidence:   number;

  confidence: {
    cnpj:           number;
    state:          number;
    city:           number;
    website:        number;
    employee_count: number;
    revenue:        number;
  };

  sources: {
    cnpj:           string;
    state:          string;
    city:           string;
    website:        string;
    employee_count: string;
    revenue:        string;
  };

  last_verified_at: string;
}

// ─── Employee range → RF porte sizes ─────────────────────────────────────────
// Maps the UI employeeRange filter to the RF company_size values stored in the DB.
// A base RF classifica porte por FATURAMENTO: MEI/ME (micro), EPP (pequena) e
// DEMAIS (média + grande num bucket só). Não existe MEDIO/GRANDE nos dados — por
// isso o filtro 51+ retornava ZERO. Para 51+ usamos DEMAIS e refinamos por capital
// social (enrichEmployeeCount.capitalToRange) + no pós-filtro abaixo. Mantemos
// MEDIO/GRANDE nos arrays por compatibilidade caso a base passe a tê-los.
function employeeRangeToSizes(range: string): string[] {
  const map: Record<string, string[]> = {
    "1-10":     ["MEI", "ME"],
    "11-50":    ["EPP"],
    "51-100":   ["DEMAIS", "MEDIO"],
    "101-200":  ["DEMAIS", "MEDIO"],
    "201-500":  ["DEMAIS", "GRANDE"],
    "501-1000": ["DEMAIS", "GRANDE"],
    "1000+":    ["DEMAIS", "GRANDE"],
  };
  return map[range] ?? [];
}

// ─── Source from local CNPJ DB ────────────────────────────────────────────────

// Porte do maior para o menor (a base RF usa DEMAIS = média + grande).
export const SIZE_RANK = sql`CASE company_size
  WHEN 'GRANDE' THEN 0 WHEN 'DEMAIS' THEN 1 WHEN 'MEDIO' THEN 2
  WHEN 'EPP' THEN 3 WHEN 'ME' THEN 4 WHEN 'MEI' THEN 5 ELSE 6 END`;

// Raiz do CNPJ ("00.000.000"): igual para a matriz e todas as filiais. COLLATE "C"
// deixa a ordenação bem mais barata.
export const CNPJ_ROOT = sql`(left(coalesce(cnpj, id::text), 10) COLLATE "C")`;
// Entre os estabelecimentos que passaram no filtro, a matriz (0001) vem primeiro.
export const CNPJ_BRANCH = sql`(substr(coalesce(cnpj, ''), 12, 4) COLLATE "C")`;

// Toda busca filtra registration_status = 'ATIVA'. Empresa em recuperação judicial ou extrajudicial ou
// falida está na base com essa situação no lugar de ATIVA (a ficha mostra), então não
// entra em lista nenhuma.
async function searchLocalBase(params: {
  cnaes:         string[];
  state?:        string;
  companySizes?: string[];
  limit:         number;
}): Promise<DiscoveredCompany[]> {
  const db = getDb();

  try {
    // Cheap "is the RF base populated?" probe. A COUNT(*) here is a full-table
    // scan over ~14.5M rows (~minutes) and was timing out → catch → empty.
    const probe: any[] = await db.execute(sql`SELECT 1 FROM disc_companies LIMIT 1`);
    if (probe.length === 0) return [];

    // 1) Escolhe os ids pelo índice parcial disc_companies_ativa_cnae4_size_state_idx
    //    (cnae4, porte, UF + capital), sem passar pela view. 2) Só então busca as
    //    colunas completas na view para os N escolhidos.
    // Uma linha por empresa (raiz do CNPJ): sem isso as filiais de uma rede só
    // ocupavam a lista inteira. Com filtro de UF, entra a filial daquela UF.
    // Ordem: MAIORES primeiro. O antigo `ORDER BY company_size DESC` era alfabético
    // (NAO_INFORMADO > ME > EPP > DEMAIS) e trazia as MENORES primeiro.
    const rows: any[] = await db.execute(sql`
      WITH uma AS (
        SELECT DISTINCT ON (${CNPJ_ROOT}) id, ${SIZE_RANK} AS size_rank, capital_social
        FROM disc_companies
        WHERE registration_status = 'ATIVA'
          AND left(main_cnae, 4) = ANY(ARRAY[${sql.join(params.cnaes.map((c) => sql`${c}`), sql`, `)}]::text[])
          ${params.state ? sql`AND state = ${params.state}` : sql``}
          ${params.companySizes && params.companySizes.length > 0
            ? sql`AND company_size = ANY(ARRAY[${sql.join(params.companySizes.map((s) => sql`${s}`), sql`, `)}]::text[])`
            : sql``}
        ORDER BY ${CNPJ_ROOT}, ${CNPJ_BRANCH}
      ),
      top AS (SELECT * FROM uma ORDER BY size_rank, capital_social DESC NULLS LAST LIMIT ${params.limit})
      SELECT cs.id, cs.cnpj, cs.legal_name, cs.trade_name, cs.state, cs.city,
             cs.company_size, cs.capital_social, cs.main_cnae,
             cs.sector, cs.opening_date, cs.public_phone, cs.public_email,
             cs.top_domain, cs.top_website_url, cs.secondary_cnaes
      FROM top
      JOIN companies_search cs ON cs.id = top.id
      ORDER BY top.size_rank, top.capital_social DESC NULLS LAST
    `);

    return rows.map((r) => buildFromLocalRow(r));
  } catch (e) {
    // Don't swallow silently — a broken query here was masked for ages by the
    // old AI fallback (the `${array}::text[]` binding cast a record, throwing).
    console.error("[discovery] searchLocalBase failed:", (e as Error).message);
    return [];
  }
}

export function buildFromLocalRow(r: any): DiscoveredCompany {
  const employees = enrichEmployeeCount({ companySize: r.company_size, capitalSocial: r.capital_social });
  const revenue   = enrichRevenue({ companySize: r.company_size, employeeRange: employees.employee_count_range, capitalSocial: r.capital_social });

  const topDomain = r.top_domain ?? null;

  return {
    id:         r.id,
    cnpj:       r.cnpj ?? null,
    legal_name: r.legal_name,
    trade_name: r.trade_name ?? null,
    state:      r.state ?? null,
    city:       r.city  ?? null,

    sector:       r.sector       ?? null,
    domain:       topDomain,
    opening_date: r.opening_date ? String(r.opening_date).slice(0, 10) : null,
    public_phone: r.public_phone ?? null,
    public_email: r.public_email ?? null,

    website:      r.top_website_url ?? null,
    website_type: topDomain ? "confirmed" : "unavailable",

    ...employees,
    ...revenue,

    confidence: {
      cnpj:           r.cnpj ? 98 : 0,
      state:          r.state ? 98 : 0,
      city:           r.city  ? 98 : 0,
      website:        topDomain ? 80 : 0,
      employee_count: employees.employee_confidence,
      revenue:        revenue.revenue_confidence,
    },

    sources: {
      cnpj:           "Receita Federal",
      state:          "Receita Federal",
      city:           "Receita Federal",
      website:        topDomain ? "disc_company_domains" : "não disponível",
      employee_count: employees.source_type,
      revenue:        revenue.source_type,
    },

    last_verified_at: new Date().toISOString().split("T")[0]!,
  };
}

// ─── Main orchestrator ────────────────────────────────────────────────────────
// Descobrir uses ONLY the Receita Federal / Brasil.io base (disc_companies). No
// AI invention of companies. Returns [] honestly when nothing matches — e.g.
// when the sector has no CNAE mapping or the RF base is empty in this DB.

export async function discoverCompanies(params: {
  sector:        string;
  state?:        string;
  employeeRange?: string;
  limit?:        number;
  siteBudget?:   number;
  onlyWithSite?: boolean;
}): Promise<DiscoveredCompany[]> {
  const limit    = Math.min(params.limit ?? 1000, 5000);
  const cnaes    = await getCnaesForSector(params.sector);
  const topCnaes = selectTopCnaes(cnaes, 6, 6);
  if (topCnaes.length === 0) return [];

  const companySizes = params.employeeRange ? employeeRangeToSizes(params.employeeRange) : [];

  // Padrão: devolve a base da Receita inteira do filtro (maiores primeiro). O site
  // é achado depois, na ficha de cada empresa. Antes o Descobrir só mostrava quem
  // tinha site achado pelo Google, testando no máximo 200 por busca, com o Serper
  // grátis limitado a 5 buscas/s: sobravam poucas empresas e cada busca gastava
  // até 200 créditos.
  if (!params.onlyWithSite) {
    const local = await searchLocalBase({ cnaes: topCnaes, state: params.state, companySizes, limit });
    return filterByEmployeeRange(local, params.employeeRange).slice(0, limit);
  }

  // Opcional "só com site": testa até `budget` empresas (custa 1 crédito cada).
  const budget = Math.min(params.siteBudget ?? config.DISCOVERY_SITE_BUDGET, limit);
  const local  = await searchLocalBase({ cnaes: topCnaes, state: params.state, companySizes, limit: Math.max(budget * 2, budget) });
  const ranged = filterByEmployeeRange(local, params.employeeRange);
  const qualified = await qualifyBySite(ranged, budget);
  return qualified.slice(0, limit);
}

// ─── Busca pelo nome (ou CNPJ) ───────────────────────────────────────────────
// Usa o índice trigram disc_companies_nome_trgm_idx sobre
// translate(lower(nome fantasia || razão social)) das empresas ATIVAS, então
// acha "magazine luiza" dentro de "MAGAZINE LUIZA S/A" e ignora acento.

const ACCENT_FROM = "áàâãäéèêëíìîïóòôõöúùûüç";
const ACCENT_TO   = "aaaaaeeeeiiiiooooouuuuc";
const NAME_EXPR = sql.raw(`translate(lower(coalesce(trade_name,'') || ' ' || legal_name), '${ACCENT_FROM}', '${ACCENT_TO}')`);
const NAME_STOPWORDS = new Set(["ltda", "eireli", "s/a", "sa", "me", "epp", "de", "da", "do", "das", "dos", "e", "the", "cia"]);

function normalizeQuery(q: string): string {
  return q.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim();
}

export async function searchCompaniesByName(params: {
  q:      string;
  state?: string;
  limit?: number;
}): Promise<DiscoveredCompany[]> {
  const db    = getDb();
  const limit = Math.min(params.limit ?? 50, 200);
  const raw   = (params.q || "").trim();
  const digits = raw.replace(/\D/g, "");

  // CNPJ (14 dígitos) ou raiz do CNPJ (8 dígitos): vai direto pelo índice do CNPJ.
  if (digits.length === 14 || (digits.length === 8 && /^[\d.\s/-]+$/.test(raw))) {
    const fmt = digits.length === 14
      ? `${digits.slice(0, 2)}.${digits.slice(2, 5)}.${digits.slice(5, 8)}/${digits.slice(8, 12)}-${digits.slice(12)}`
      : null;
    const where = digits.length === 14
      ? sql`cs.cnpj IN (${fmt}, ${digits})`
      : sql`cs.cnpj LIKE ${`${digits.slice(0, 2)}.${digits.slice(2, 5)}.${digits.slice(5, 8)}/%`}`;
    const rows: any[] = await db.execute(sql`
      SELECT cs.id, cs.cnpj, cs.legal_name, cs.trade_name, cs.state, cs.city,
             cs.company_size, cs.capital_social, cs.main_cnae, cs.sector, cs.opening_date,
             cs.public_phone, cs.public_email, cs.top_domain, cs.top_website_url, cs.secondary_cnaes
      FROM companies_search cs WHERE ${where} AND cs.registration_status = 'ATIVA' LIMIT ${limit}
    `);
    return rows.map(buildFromLocalRow);
  }

  const norm  = normalizeQuery(raw);
  const words = norm.split(/[^a-z0-9&]+/).filter((w) => w.length >= 2 && !NAME_STOPWORDS.has(w)).slice(0, 5);
  // Trigram precisa de 3+ letras no total para usar o índice.
  if (words.length === 0 || words.join("").length < 3) return [];

  const likes = sql.join(words.map((w) => sql`${NAME_EXPR} LIKE ${`%${w}%`}`), sql` AND `);
  const phrase = words.join(" ");

  try {
    return await db.transaction(async (tx) => {
      // Palavra muito comum ("comercio") casa com milhões: corta em 15 s.
      await tx.execute(sql`SET LOCAL statement_timeout = '15s'`);
      const rows: any[] = await tx.execute(sql`
        WITH hit AS (
          SELECT id,
                 CASE
                   WHEN translate(lower(coalesce(trade_name, '')), ${ACCENT_FROM}, ${ACCENT_TO}) = ${phrase} THEN 0
                   WHEN translate(lower(coalesce(trade_name, '')), ${ACCENT_FROM}, ${ACCENT_TO}) LIKE ${`${phrase}%`} THEN 1
                   WHEN translate(lower(legal_name), ${ACCENT_FROM}, ${ACCENT_TO}) LIKE ${`${phrase}%`} THEN 2
                   WHEN ${NAME_EXPR} LIKE ${`%${phrase}%`} THEN 3
                   ELSE 4
                 END AS match_rank,
                 ${SIZE_RANK} AS size_rank,
                 capital_social
          FROM disc_companies
          WHERE registration_status = 'ATIVA' AND ${likes}
            ${params.state ? sql`AND state = ${params.state}` : sql``}
          ORDER BY match_rank, size_rank, capital_social DESC NULLS LAST
          LIMIT ${limit}
        )
        SELECT cs.id, cs.cnpj, cs.legal_name, cs.trade_name, cs.state, cs.city,
               cs.company_size, cs.capital_social, cs.main_cnae, cs.sector, cs.opening_date,
               cs.public_phone, cs.public_email, cs.top_domain, cs.top_website_url, cs.secondary_cnaes
        FROM hit JOIN companies_search cs ON cs.id = hit.id
        ORDER BY hit.match_rank, hit.size_rank, hit.capital_social DESC NULLS LAST
      `);
      return rows.map(buildFromLocalRow);
    });
  } catch (e) {
    console.error("[discovery] searchCompaniesByName failed:", (e as Error).message);
    throw new Error("A busca por esse nome demorou demais. Use um nome mais específico (ex.: o nome fantasia completo) ou escolha um estado.");
  }
}

// Roda a resolução de site em N empresas (as primeiras, já ordenadas por porte),
// com concorrência limitada, e devolve SÓ as que têm site — com domain/website
// preenchidos pela fonte web. Empresas sem site somem do resultado do Descobrir.
async function qualifyBySite(
  companies: DiscoveredCompany[],
  budget: number,
  // Cada empresa é 1 busca no Serper. O plano grátis aceita 5 buscas/s: acima
  // disso volta 429 e a empresa caía fora do resultado.
  concurrency = 4,
): Promise<DiscoveredCompany[]> {
  const toTry = companies.slice(0, Math.max(0, budget));
  const resolved = await mapLimit(toTry, concurrency, async (c): Promise<DiscoveredCompany | null> => {
    const name = (c.trade_name && c.trade_name.trim()) || c.legal_name;
    const site = await findOfficialSite(c.legal_name, { city: c.city, state: c.state, cnpj: c.cnpj, tradeName: c.trade_name }).catch(() => null);
    if (!site) return null; // sem site → descartada
    const isPlaces = site.source === "google_places";
    return {
      ...c,
      domain:       site.domain,
      website:      site.website,
      website_type: "confirmed",
      confidence:   { ...c.confidence, website: isPlaces ? 90 : 75 },
      sources:      { ...c.sources, website: isPlaces ? "Google Maps" : "busca web" },
    };
  });
  return resolved.filter((c): c is DiscoveredCompany => c !== null);
}

// Pool de concorrência simples (sem dependência externa). Mantém no máximo
// `limit` promessas em voo; preserva a ordem dos resultados.
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const idx = next++;
      if (idx >= items.length) break;
      out[idx] = await fn(items[idx]!);
    }
  });
  await Promise.all(workers);
  return out;
}

// DEMAIS (média+grande) é estimado por capital social, que é um proxy GROSSEIRO.
// Para 51+ tratamos a faixa escolhida como "porte MÍNIMO" e aceitamos tudo dela
// pra cima — assim uma empresa grande não é derrubada por cair numa faixa acima
// da escolhida (evita falso negativo). Abaixo de 50, mantemos a faixa exata.
const COMPATIBLE_RANGES: Record<string, Set<string>> = {
  "1-10":    new Set(["1-10"]),
  "11-50":   new Set(["11-50"]),
  "51-100":  new Set(["51-100", "101-200", "201-500", "501-1000", "1000+"]),
  "101-200": new Set(["101-200", "201-500", "501-1000", "1000+"]),
  "201-500": new Set(["201-500", "501-1000", "1000+"]),
  "501-1000":new Set(["501-1000", "1000+"]),
  "1000+":   new Set(["1000+"]),
};

function filterByEmployeeRange(companies: DiscoveredCompany[], range?: string): DiscoveredCompany[] {
  if (!range) return companies;
  const accepted = COMPATIBLE_RANGES[range];
  if (!accepted) return companies;
  // If employee_count_range is null (data not available), keep the company — it
  // already passed the SQL company_size filter so it belongs to the right band.
  return companies.filter((c) => !c.employee_count_range || accepted.has(c.employee_count_range));
}
