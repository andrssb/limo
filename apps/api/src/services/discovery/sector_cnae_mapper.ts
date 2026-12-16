import { getDb } from "@limo/db";
import { sql } from "drizzle-orm";

export interface CnaeMapping {
  cnaeCode:        string;
  cnaeDescription: string;
  isPrimary:       boolean;
  weight:          number;
}

export interface SectorMapping {
  sectorName: string;
  cnaes:      CnaeMapping[];
}

// Normalize sector input: remove accents, lowercase, strip extra spaces
export function normalizeSector(input: string): string {
  return input
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .trim();
}

// Palavras que as pessoas digitam e o setor que elas querem dizer. Sem isso,
// "transportadora" ou "software" não casavam com nenhum setor e o Descobrir
// voltava vazio.
const SYNONYMS: [RegExp, string][] = [
  [/transport|frete|carga|armaz|distribuid|courier|entrega|frota|logist/, "logistica"],
  [/software|\bti\b|informatica|saas|desenvolv|sistema|tech|dados|cloud|nuvem|tecnolog/, "tecnologia"],
  [/hospital|clinic|medic|odonto|laborat|farmac|saude|dentist|fisioter/, "saude"],
  [/escola|faculdade|universidade|ensino|curso|colegio|educa/, "educacao"],
  [/restaurante|lanchonete|padaria|confeitaria|bar\b|alimento|aliment|bebida|food/, "alimentacao"],
  [/loja|comercio varejista|supermercado|mercado|atacado|varej|atacad/, "varejo"],
  [/fabrica|industr|manufatur|metalurg|quimic|plastic|textil|papel|moveis/, "industria"],
  [/advoc|advogad|juridic|escritorio de advocacia/, "juridico"],
  [/contab|contador|fiscal/, "contabilidade"],
  [/construt|engenharia civil|obra|incorpora|constru/, "construcao"],
  [/imobili|corretor de imove|imove/, "imobiliario"],
  [/agro|fazenda|pecuar|agricol|rural|graos/, "agronegocio"],
  [/banco|fintech|credito|financ|cooperativa de credito|pagamento|investimento/, "financeiro"],
  [/segurador|corretora de seguro|seguro/, "seguros"],
  [/telecom|provedor de internet|internet|telefonia/, "telecomunicacoes"],
  [/hotel|pousada|viagem|turism|agencia de viagem/, "turismo"],
  [/agencia|publicidade|propaganda|marketing|comunicacao/, "marketing"],
  [/academia|estetica|salao|cabeleire|barbearia|beleza|cosmetic/, "beleza"],
  [/energia|solar|eletric|geracao/, "energia"],
  [/evento|buffet|cerimonial|festa/, "eventos"],
  [/consultor|assessoria|gestao empresarial/, "consultoria"],
  [/recrutamento|selecao|recursos humanos|\brh\b|terceirizacao de mao/, "rh"],
  [/seguranca|vigilancia|monitoramento/, "seguranca"],
  [/e-?commerce|loja virtual|loja online|marketplace/, "ecommerce"],
  [/automo|veicul|concessionaria|oficina|autopeca/, "automotivo"],
];

export const SECTOR_SLUGS = [
  "agronegocio", "alimentacao", "automotivo", "beleza", "construcao", "consultoria", "contabilidade",
  "ecommerce", "educacao", "energia", "eventos", "financeiro", "imobiliario", "industria", "juridico",
  "logistica", "marketing", "rh", "saude", "seguranca", "seguros", "tecnologia", "telecomunicacoes",
  "turismo", "varejo",
];

// Fuzzy match sector slug against our mapping table
export async function getCnaesForSector(sector: string): Promise<CnaeMapping[]> {
  const db   = getDb();
  let slug = normalizeSector(sector);
  if (!SECTOR_SLUGS.includes(slug)) {
    const hit = SYNONYMS.find(([re]) => re.test(slug));
    if (hit) slug = hit[1];
  }

  // 1. Exact slug match
  const exact: any[] = await db.execute(sql`
    SELECT cnae_code, cnae_description, is_primary, weight
    FROM disc_sector_cnae_map
    WHERE sector_slug = ${slug} AND active = TRUE
    ORDER BY weight DESC, is_primary DESC
  `);

  if (exact.length > 0) return toMappings(exact);

  // 2. Partial match: slug contains keyword or vice-versa
  const partial: any[] = await db.execute(sql`
    SELECT cnae_code, cnae_description, is_primary, weight
    FROM disc_sector_cnae_map
    WHERE (sector_slug ILIKE ${'%' + slug + '%'} OR ${slug} ILIKE '%' || sector_slug || '%')
      AND active = TRUE
    ORDER BY weight DESC, is_primary DESC
  `);

  if (partial.length > 0) return toMappings(partial);

  // 3. Descrição do CNAE: "transporte rodoviário", "clínica"... (radical de 5 letras)
  const stems = slug.split(/\s+/).filter((w) => w.length >= 4).map((w) => w.slice(0, 5));
  if (stems.length === 0) return [];
  const byDesc: any[] = await db.execute(sql`
    SELECT DISTINCT ON (cnae_code) cnae_code, cnae_description, is_primary, weight
    FROM disc_sector_cnae_map
    WHERE active = TRUE AND (${sql.join(stems.map((w) => sql`translate(lower(cnae_description), 'áàâãéêíóôõúç', 'aaaaeeiooouc') LIKE ${'%' + w + '%'}`), sql` OR `)})
    ORDER BY cnae_code, weight DESC
  `);
  return toMappings(byDesc);
}

function toMappings(rows: any[]): CnaeMapping[] {
  return rows.map((r) => ({
    cnaeCode:        r.cnae_code,
    cnaeDescription: r.cnae_description,
    isPrimary:       r.is_primary,
    weight:          r.weight,
  }));
}

// Get top N primary + secondary CNAEs, sorted by weight
export function selectTopCnaes(mappings: CnaeMapping[], maxPrimary = 3, maxSecondary = 3): string[] {
  const primary   = mappings.filter((m) => m.isPrimary).slice(0, maxPrimary).map((m) => m.cnaeCode);
  const secondary = mappings.filter((m) => !m.isPrimary).slice(0, maxSecondary).map((m) => m.cnaeCode);
  return [...new Set([...primary, ...secondary])];
}
