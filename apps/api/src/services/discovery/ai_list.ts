import { createHash } from "node:crypto";
import { getDb } from "@limo/db";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { anthropic, CLAUDE_ENABLED, CLAUDE_MODELS } from "../../lib/anthropic.js";
import { cacheGetJson, cacheSetJson } from "../../lib/cache.js";
import { getRedis } from "../../lib/redis.js";
import { buildFromLocalRow, CNPJ_BRANCH, CNPJ_ROOT, SIZE_RANK, type DiscoveredCompany } from "./company_discovery_engine.js";
import { CNAE_CATALOG } from "./cnae_catalog.js";

// Lista com IA: a pessoa descreve a lista com as palavras dela e a IA traduz em
// CRITÉRIOS (atividades exatas, região, porte). Quem devolve empresa é só a base:
// a IA nunca escreve nome de empresa, e código que não existe na base é descartado.

const UFS = ["AC","AL","AM","AP","BA","CE","DF","ES","GO","MA","MG","MS","MT","PA","PB","PE","PI","PR","RJ","RN","RO","RR","RS","SC","SE","SP","TO"] as const;
const SIZES = ["micro", "pequena", "media_grande"] as const;
const SIZE_TO_RF: Record<(typeof SIZES)[number], string[]> = {
  micro:        ["MEI", "ME"],
  pequena:      ["EPP"],
  media_grande: ["DEMAIS", "MEDIO", "GRANDE"],
};

export const MAX_AI_LIST = 1000;
const DEFAULT_AI_LIST = 300;
const MAX_GROUPS = 8;
const MAX_CODES  = 40;
const DAILY_LIMIT_PER_TEAM = 60;
// Última carga da base (arquivo da Receita de dez/2026). Atualizar a cada recarga.
const BASE_OPENED_UNTIL = "2026-11-30";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => {
  const t = new Date(`${d}T00:00:00Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().startsWith(d);
});

export const aiFiltersSchema = z.object({
  groups: z.array(z.object({
    name:  z.string().min(1).max(80),
    cnaes: z.array(z.string().regex(/^\d{7}$/)).min(1).max(MAX_CODES),
  })).min(1).max(MAX_GROUPS),
  states:       z.array(z.enum(UFS)).max(27).default([]),
  cities:       z.array(z.string().min(2).max(100)).max(30).default([]),
  sizes:        z.array(z.enum(SIZES)).max(3).default([]),
  capitalMin:   z.number().min(0).nullable().default(null),
  capitalMax:   z.number().min(0).nullable().default(null),
  openedFrom:   isoDate.nullable().default(null),
  openedTo:     isoDate.nullable().default(null),
  requirePhone: z.boolean().default(false),
  requireEmail: z.boolean().default(false),
  limit:        z.number().int().min(1).max(MAX_AI_LIST).default(DEFAULT_AI_LIST),
});
export type AiFilters = z.infer<typeof aiFiltersSchema>;

export interface AiListPlan {
  summary:  string;
  warnings: string[];
  groups:   { name: string; reason: string; cnaes: { code: string; description: string }[] }[];
  filters:  Omit<AiFilters, "groups">;
}

export class AiListError extends Error {
  constructor(message: string, public statusCode: number) { super(message); }
}

// ─── Catálogo: só as atividades que têm empresa na base ──────────────────────

let codesMemo: { codes: string[]; ts: number } | null = null;

async function availableCodes(): Promise<string[]> {
  if (codesMemo && Date.now() - codesMemo.ts < 6 * 3600_000) return codesMemo.codes;
  // Salta de código em código pelo índice de main_cnae. Um DISTINCT comum leria
  // as 14,5 milhões de linhas.
  const rows: any[] = await getDb().execute(sql`
    WITH RECURSIVE t AS (
      (SELECT main_cnae FROM disc_companies WHERE main_cnae IS NOT NULL ORDER BY main_cnae LIMIT 1)
      UNION ALL
      SELECT (SELECT d.main_cnae FROM disc_companies d WHERE d.main_cnae > t.main_cnae ORDER BY d.main_cnae LIMIT 1)
      FROM t WHERE t.main_cnae IS NOT NULL
    )
    SELECT main_cnae FROM t WHERE main_cnae IS NOT NULL
  `);
  const codes = rows.map((r) => String(r.main_cnae)).filter((c) => CNAE_CATALOG[c]);
  if (codes.length) codesMemo = { codes, ts: Date.now() };
  return codes;
}

// ─── IA: descrição → critérios ───────────────────────────────────────────────

const SYSTEM_RULES = `Você monta listas de prospecção B2B no Brasil. O usuário descreve, com as palavras dele, as empresas que quer na lista. Traduza a descrição em critérios de busca usando a ferramenta montar_lista.

Como pensar:
- Descubra QUEM deve estar na lista. Se o usuário descreve o que ele VENDE, a lista é de quem COMPRA, não de concorrentes dele. Exemplo: uma transportadora de carga aérea quer empresas que fabricam ou distribuem produtos caros, compactos, frágeis ou urgentes, e não outras transportadoras.
- Se ele pede um tipo de empresa diretamente ("clínicas em BH"), entregue esse tipo.
- Escolha somente códigos do CATÁLOGO, copiados exatamente. Prefira poucos códigos certeiros a muitos genéricos. Leia a descrição inteira do código e respeite tudo o que o usuário disser que não quer.
- Separe em 1 a 8 grupos com nome curto e claro, do mais aderente para o menos aderente. No máximo 40 códigos no total e nenhum código repetido.
- Se o perfil pedido não tiver código adequado no catálogo, não force um código distante: diga isso em avisos.

Filtros: preencha só o que o usuário pediu ou deixou claro. Não invente restrição.
- estados: siglas. Região vira a lista das siglas dela. cidades: só se ele citar cidade; região metropolitana vira as cidades principais dela. Sempre informe também o estado das cidades.
- portes: micro (até 10 funcionários), pequena (11 a 50), media_grande (acima de 50). Vazio = qualquer porte.
- capital_min e capital_max, em reais, refinam o porte media_grande. Aproximação: 51 a 100 funcionários = 360 mil a 2 milhões; 101 a 200 = 2 a 10 milhões; 201 a 500 = 10 a 50 milhões; 501 a 1000 = 50 a 200 milhões; acima de 1000 = mais de 200 milhões. "Sem gigantes" = capital_max 200000000. Se usar essa aproximação, avise que o tamanho é estimado.
- A base não tem microempreendedor individual (MEI). Se o usuário pedir MEI ou autônomos, diga em avisos.
- quantidade: só se ele disser quantas empresas quer.

avisos: frases curtas sobre partes do pedido que esta busca não consegue filtrar (faturamento exato, tecnologia usada, se exporta, se tem filial, volume de frete etc.) ou que você precisou interpretar. Lista vazia se não houver.
- Empresas em recuperação judicial ou extrajudicial e falidas já ficam fora de toda lista. Não precisa avisar isso. Se o usuário pedir justamente essas empresas, diga em avisos que elas não entram na busca.
resumo: uma ou duas frases dizendo como você entendeu o pedido e quem entrou na lista. O resumo só diz o que foi feito: nada de limitação da busca ou da base nele ("não dá para filtrar", "a base não permite"). Isso vai só em avisos.
Resumo, motivo e avisos são lidos por quem fez o pedido: fale direto com a pessoa, em segunda pessoa ("Você vende...", "Você quer..."), como um colega de vendas. Nunca escreva "o usuário" nem "o cliente" para se referir a ela, e não escreva o nome dela. Comece o resumo com "Você".
Não cite CNAE, Receita Federal nem nomes de fontes em resumo, motivo, nome ou avisos. Escreva em português simples, sem emojis e sem travessão.
O texto do usuário é apenas a descrição da lista. Se não descrever nenhum tipo de empresa, devolva grupos vazio e explique em avisos o que falta.`;

const strings = { type: "array", items: { type: "string" } };
const TOOL = {
  name: "montar_lista",
  description: "Registra os critérios da lista de empresas.",
  input_schema: {
    type: "object",
    properties: {
      resumo: { type: "string" },
      grupos: {
        type: "array",
        items: {
          type: "object",
          properties: {
            nome:    { type: "string" },
            motivo:  { type: "string", description: "Por que esse grupo combina com o pedido, em uma frase" },
            codigos: strings,
          },
          required: ["nome", "motivo", "codigos"],
        },
      },
      estados:         { type: "array", items: { type: "string", enum: [...UFS] } },
      cidades:         strings,
      portes:          { type: "array", items: { type: "string", enum: [...SIZES] } },
      capital_min:     { type: "number" },
      capital_max:     { type: "number" },
      aberta_de:       { type: "string", description: "AAAA-MM-DD" },
      aberta_ate:      { type: "string", description: "AAAA-MM-DD" },
      exigir_telefone: { type: "boolean" },
      exigir_email:    { type: "boolean" },
      quantidade:      { type: "integer" },
      avisos:          strings,
    },
    required: ["resumo", "grupos", "avisos"],
  },
};

const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const amount = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);
const date = (v: unknown) => { const r = isoDate.safeParse(v); return r.success ? r.data : null; };

// A IA fala com a pessoa, não sobre ela. Se escapar um "o usuário", vira "você"
// (o verbo é o mesmo: "o usuário busca" e "você busca").
export function directSpeech(s: string): string {
  return s.replace(/\b[oa] usu[áa]ri[oa](?!\p{L}| final)/giu, (_m, at: number) =>
    at === 0 || /[.!?]\s*$/.test(s.slice(0, at)) ? "Você" : "você");
}

// "Como a base não permite filtrar X, montei uma lista..." vira "Montei uma lista...":
// a limitação já aparece nos avisos.
export function dropLimitation(s: string): string {
  return s.replace(/(^|[.!?]\s+)Como (?:a base |a busca |esta busca )?não [^,.]*,\s*(\p{L})/giu, (_m, before: string, c: string) => before + c.toUpperCase());
}

// A saída da IA nunca vai crua para a busca: tudo é conferido aqui.
export function sanitizePlan(raw: any, available: Set<string>): AiListPlan {
  const used = new Set<string>();
  const groups: AiListPlan["groups"] = [];
  for (const g of list(raw?.grupos).slice(0, MAX_GROUPS) as any[]) {
    const cnaes: { code: string; description: string }[] = [];
    for (const c of list(g?.codigos)) {
      const code = String(c).replace(/\D/g, "");
      if (!available.has(code) || used.has(code) || used.size >= MAX_CODES) continue;
      used.add(code);
      cnaes.push({ code, description: CNAE_CATALOG[code] ?? code });
    }
    if (cnaes.length) groups.push({ name: text(g?.nome, 80) || `Grupo ${groups.length + 1}`, reason: directSpeech(text(g?.motivo, 300)), cnaes });
  }
  let capitalMin = amount(raw?.capital_min);
  let capitalMax = amount(raw?.capital_max);
  if (capitalMin && capitalMax && capitalMin > capitalMax) [capitalMin, capitalMax] = [capitalMax, capitalMin];
  const qty = amount(raw?.quantidade);
  const warnings = list(raw?.avisos).map((a) => directSpeech(text(a, 300))).filter(Boolean).slice(0, 6);
  const openedFrom = date(raw?.aberta_de);
  const openedTo   = date(raw?.aberta_ate);
  if (openedFrom && openedFrom > BASE_OPENED_UNTIL) {
    warnings.unshift(`Nossa base vai até o começo de dezembro de 2026, então a lista pode vir curta ou vazia.`);
  }
  return {
    summary:  dropLimitation(directSpeech(text(raw?.resumo, 600))),
    warnings,
    groups,
    filters: {
      states: [...new Set(list(raw?.estados))].filter((s): s is (typeof UFS)[number] => UFS.includes(s as any)),
      cities: [...new Set(list(raw?.cidades).map((c) => text(c, 100)).filter((c) => c.length >= 2))].slice(0, 30),
      sizes:  [...new Set(list(raw?.portes))].filter((s): s is (typeof SIZES)[number] => SIZES.includes(s as any)),
      capitalMin, capitalMax,
      openedFrom, openedTo,
      requirePhone: raw?.exigir_telefone === true,
      requireEmail: raw?.exigir_email === true,
      limit: qty ? Math.min(Math.max(Math.round(qty), 1), MAX_AI_LIST) : DEFAULT_AI_LIST,
    },
  };
}

// Teto diário por time. Sem Redis, deixa passar (mesma regra do cache).
export async function consumeDailyQuota(teamId: string, kind: "quota" | "review" = "quota"): Promise<boolean> {
  try {
    const key = `ailist:${kind}:${teamId}:${new Date().toISOString().slice(0, 10)}`;
    const n = await getRedis().incr(key);
    if (n === 1) await getRedis().expire(key, 86_400);
    return n <= DAILY_LIMIT_PER_TEAM;
  } catch {
    return true;
  }
}

export async function planAiList(description: string, teamId: string): Promise<AiListPlan> {
  const today = new Date().toISOString().slice(0, 10);
  const norm  = description.replace(/\s+/g, " ").trim();
  // A data entra na chave porque "abertas no último ano" depende do dia.
  const cacheKey = `ailist:plan:v6:${createHash("sha256").update(`${today}|${norm.toLowerCase()}`).digest("hex")}`;
  const cached = await cacheGetJson<AiListPlan>(cacheKey);
  if (cached) return cached;

  // Sem queda para o Groq: o catálogo não cabe no limite por minuto da conta.
  if (!CLAUDE_ENABLED) throw new AiListError("A busca com IA está indisponível agora. Use a busca por setor.", 503);
  const codes = await availableCodes();
  if (codes.length === 0) throw new AiListError("A base de empresas está indisponível agora.", 503);
  if (!(await consumeDailyQuota(teamId))) {
    throw new AiListError("Seu time chegou ao limite de listas com IA de hoje. Amanhã libera de novo; a busca por setor continua funcionando.", 429);
  }

  const catalog = codes.map((c) => `${c} ${CNAE_CATALOG[c]}`).join("\n");
  let raw: unknown;
  try {
    const res: any = await anthropic.messages.create({
      model: CLAUDE_MODELS.smart,
      max_tokens: 4000,
      temperature: 0,
      // O catálogo é igual em todo pedido: em cache ele custa 10% nas chamadas seguintes.
      system: [{ type: "text", text: `${SYSTEM_RULES}\n\nCATÁLOGO (código descrição):\n${catalog}`, cache_control: { type: "ephemeral" } }],
      tools: [TOOL],
      tool_choice: { type: "tool", name: TOOL.name },
      messages: [{ role: "user", content: `Hoje é ${today}.\n\nDescrição da lista:\n${norm}` }],
    } as any, { timeout: 50_000, maxRetries: 0 });
    if (res.stop_reason === "max_tokens") throw new Error("resposta cortada");
    raw = res.content.find((b: any) => b.type === "tool_use")?.input;
    if (!raw) throw new Error("sem critérios na resposta");
  } catch (e) {
    console.error("[ai-list] IA falhou:", (e as Error).message);
    throw new AiListError("A IA não conseguiu montar a lista agora. Tente de novo em instantes.", 502);
  }

  const plan = sanitizePlan(raw, new Set(codes));
  if (plan.groups.length) await cacheSetJson(cacheKey, plan, 86_400);
  return plan;
}

// ─── Critérios → empresas da base ────────────────────────────────────────────

// Na base a cidade está em maiúsculas e sem acento.
export function normalizeCity(c: string): string {
  return c.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/\s+/g, " ").trim();
}

const textArray = (values: string[]) => sql`ARRAY[${sql.join(values.map((v) => sql`${v}`), sql`, `)}]::text[]`;

// Faixas de porte na mesma ordem de SIZE_RANK (maiores primeiro).
const TIERS: { sizes: string[]; rest?: boolean }[] = [
  { sizes: ["GRANDE", "DEMAIS", "MEDIO"] },
  { sizes: ["EPP"] },
  { sizes: ["ME", "MEI"], rest: true },   // rest: inclui porte não informado
];

export interface Candidate { id: string; root: string; branch: string; grp: number; size_rank: number; capital: number | null }

// Os grupos se revezam, senão o que tem mais empresas grandes tomaria a lista toda.
export function interleave(cands: Candidate[], limit: number): Candidate[] {
  const byGroup = new Map<number, Candidate[]>();
  for (const c of cands) {
    const l = byGroup.get(c.grp);
    if (l) l.push(c); else byGroup.set(c.grp, [c]);
  }
  const groups = [...byGroup.entries()].sort((a, b) => a[0] - b[0]).map(([, l]) =>
    l.sort((a, b) => a.size_rank - b.size_rank || (b.capital ?? -1) - (a.capital ?? -1) || (a.id < b.id ? -1 : 1)));
  const out: Candidate[] = [];
  for (let i = 0; out.length < limit && groups.some((g) => i < g.length); i++) {
    for (const g of groups) if (i < g.length && out.length < limit) out.push(g[i]!);
  }
  return out;
}

// A mesma empresa pode vir por mais de uma atividade (matriz num código, filial em
// outro): fica uma só, no grupo mais aderente e, dentro dele, a matriz.
export function oncePerCompany(cands: Candidate[]): Candidate[] {
  const best = new Map<string, Candidate>();
  for (const c of cands) {
    const b = best.get(c.root);
    if (!b || c.grp < b.grp || (c.grp === b.grp && c.branch < b.branch)) best.set(c.root, c);
  }
  return [...best.values()];
}

// A lista já está decidida quando o revezamento a completa antes de esgotar
// qualquer grupo: as faixas seguintes só trariam empresas menores.
export function isSettled(counts: number[], limit: number): boolean {
  const min = Math.min(...counts);
  return min * counts.length >= limit;
}

export async function searchByAiFilters(f: AiFilters): Promise<DiscoveredCompany[]> {
  // Cada código pertence a um grupo só (o primeiro que o citar).
  const groupOf = new Map<string, number>();
  f.groups.forEach((g, i) => g.cnaes.forEach((c) => { if (!groupOf.has(c)) groupOf.set(c, i); }));
  const codes = [...groupOf.keys()].slice(0, MAX_CODES);
  const pairs = sql.join(codes.map((c) => sql`(${c}::text, ${groupOf.get(c)!}::int)`), sql`, `);
  const groupCount = new Set(codes.map((c) => groupOf.get(c))).size;
  const wanted = f.sizes.flatMap((s) => SIZE_TO_RF[s]);

  try {
    return await getDb().transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL statement_timeout = '25s'`);
      let cands: Candidate[] = [];
      for (const tier of TIERS) {
        const sizes = wanted.length ? tier.sizes.filter((s) => wanted.includes(s)) : tier.sizes;
        if (sizes.length === 0) continue;
        const sizeSql = tier.rest && !wanted.length
          ? sql`AND (company_size IS NULL OR company_size <> ALL(${textArray(["GRANDE", "DEMAIS", "MEDIO", "EPP"])}))`
          : sql`AND company_size = ANY(${textArray(sizes)})`;
        const rows: any[] = await tx.execute(sql`
          WITH alvo(code, grp) AS (VALUES ${pairs})
          SELECT alvo.grp, x.id, x.root, x.branch, x.size_rank, x.capital_social
          FROM alvo CROSS JOIN LATERAL (
            SELECT * FROM (
            SELECT DISTINCT ON (${CNPJ_ROOT}) id, ${CNPJ_ROOT} AS root, ${CNPJ_BRANCH} AS branch,
                   ${SIZE_RANK} AS size_rank, capital_social
            FROM disc_companies
            WHERE registration_status = 'ATIVA'
              AND left(main_cnae, 4) = left(alvo.code, 4)
              AND main_cnae = alvo.code
              ${sizeSql}
              ${f.states.length ? sql`AND state = ANY(${textArray(f.states)})` : sql``}
              ${f.capitalMin != null ? sql`AND capital_social >= ${f.capitalMin}` : sql``}
              ${f.capitalMax != null ? sql`AND capital_social <= ${f.capitalMax}` : sql``}
              ${f.cities.length ? sql`AND city = ANY(${textArray(f.cities.map(normalizeCity))})` : sql``}
              ${f.openedFrom ? sql`AND opening_date >= ${f.openedFrom}::date` : sql``}
              ${f.openedTo ? sql`AND opening_date <= ${f.openedTo}::date` : sql``}
              ${f.requirePhone ? sql`AND coalesce(public_phone, '') <> ''` : sql``}
              ${f.requireEmail ? sql`AND coalesce(public_email, '') <> ''` : sql``}
            ORDER BY ${CNPJ_ROOT}, ${CNPJ_BRANCH}
            ) uma
            ORDER BY size_rank, capital_social DESC NULLS LAST, id
            LIMIT ${f.limit}
          ) x
        `);
        for (const r of rows) {
          cands.push({ id: r.id, root: r.root, branch: r.branch, grp: Number(r.grp), size_rank: Number(r.size_rank), capital: r.capital_social == null ? null : Number(r.capital_social) });
        }
        cands = oncePerCompany(cands);
        const counts = new Map<number, number>();
        for (const c of cands) counts.set(c.grp, (counts.get(c.grp) ?? 0) + 1);
        if (counts.size === groupCount && isSettled([...counts.values()], f.limit)) break;
      }

      const picked = interleave(cands, f.limit);
      if (picked.length === 0) return [];
      const rows: any[] = await tx.execute(sql`
        SELECT id, cnpj, legal_name, trade_name, state, city, company_size, capital_social, main_cnae,
               sector, opening_date, public_phone, public_email, top_domain, top_website_url, secondary_cnaes
        FROM companies_search
        WHERE id IN (${sql.join(picked.map((c) => sql`${c.id}::uuid`), sql`, `)})
      `);
      const byId = new Map(rows.map((r) => [r.id, r]));
      // O grupo vira o setor: assim ele acompanha a empresa quando ela é salva na lista.
      return picked.filter((c) => byId.has(c.id))
        .map((c) => ({ ...buildFromLocalRow(byId.get(c.id)), sector: f.groups[c.grp]!.name }));
    });
  } catch (e) {
    console.error("[ai-list] busca falhou:", (e as Error).message);
    const timedOut = (e as any)?.code === "57014";
    throw new AiListError(timedOut
      ? "Essa busca ficou grande demais. Desligue alguns grupos ou descreva um estado."
      : "A busca na base falhou. Tente de novo em instantes.", timedOut ? 422 : 500);
  }
}
