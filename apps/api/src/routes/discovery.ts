import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAuth } from "../middleware/auth.js";
import { getDb } from "@limo/db";
import { lists, listCompanies } from "@limo/db";
import { eq, and } from "drizzle-orm";
import { discoverCompanies, searchCompaniesByName } from "../services/discovery/company_discovery_engine.js";
import { inspectSite, normalizeDomain } from "../services/discovery/site_inspector.js";
import { findOfficialSite, isOfficialDomain } from "../services/discovery/site_finder.js";
import { SECTOR_SLUGS } from "../services/discovery/sector_cnae_mapper.js";
import { getCompanyProfile, getCompanyPeople } from "../services/discovery/company_profile.js";
import { aiFiltersSchema, AiListError, MAX_AI_LIST, planAiList, searchByAiFilters } from "../services/discovery/ai_list.js";
import { reviewAiList } from "../services/discovery/ai_review.js";

const searchSchema = z.object({
  sector:        z.string().min(1),
  state:         z.string().max(2).optional(),
  employeeRange: z.enum(["1-10", "11-50", "51-100", "101-200", "201-500", "501-1000", "1000+"]).optional(),
  limit:         z.coerce.number().min(1).max(25000).default(1000),
  onlyWithSite:  z.boolean().optional(),
});

export async function discoveryRoutes(fastify: FastifyInstance): Promise<void> {
  fastify.addHook("preHandler", requireAuth);

  // POST /discovery/search — main company discovery
  fastify.post("/discovery/search", async (request) => {
    const body = searchSchema.parse(request.body);

    const companies = await discoverCompanies({
      sector:        body.sector,
      state:         body.state,
      employeeRange: body.employeeRange,
      limit:         body.limit,
      onlyWithSite:  body.onlyWithSite,
    });

    return {
      companies,
      total: companies.length,
    };
  });

  // POST /discovery/ai-plan — a pessoa descreve a lista e a IA devolve os critérios.
  fastify.post("/discovery/ai-plan", async (request, reply) => {
    const { teamId } = request.user as any;
    const { description } = z.object({ description: z.string().trim().min(10).max(3000) }).parse(request.body);
    try {
      return { plan: await planAiList(description, teamId) };
    } catch (e) {
      if (e instanceof AiListError) return reply.code(e.statusCode).send({ message: e.message });
      throw e;
    }
  });

  // POST /discovery/ai-search — empresas da base para os critérios (não gasta IA,
  // então ligar e desligar grupos na tela é livre).
  fastify.post("/discovery/ai-search", async (request, reply) => {
    const filters = aiFiltersSchema.parse(request.body);
    try {
      const companies = await searchByAiFilters(filters);
      return { companies, total: companies.length };
    } catch (e) {
      if (e instanceof AiListError) return reply.code(e.statusCode).send({ message: e.message });
      throw e;
    }
  });

  // POST /discovery/ai-review — a IA lê a lista pronta e diz se ela combina com o pedido.
  fastify.post("/discovery/ai-review", async (request, reply) => {
    const { teamId } = request.user as any;
    const body = z.object({
      description: z.string().trim().min(10).max(3000),
      ids:         z.array(z.string().uuid()).min(1).max(MAX_AI_LIST),
    }).parse(request.body);
    try {
      return { review: await reviewAiList(body.description, body.ids, teamId) };
    } catch (e) {
      if (e instanceof AiListError) return reply.code(e.statusCode).send({ message: e.message });
      throw e;
    }
  });

  // GET /discovery/sectors — setores que o Descobrir entende (sugestões do campo)
  fastify.get("/discovery/sectors", async () => ({ sectors: SECTOR_SLUGS }));

  // GET /discovery/search-name?q=&state= — busca pelo nome da empresa ou CNPJ
  fastify.get("/discovery/search-name", async (request, reply) => {
    const q = z.object({
      q:     z.string().trim().min(2).max(120),
      state: z.string().length(2).optional(),
      limit: z.coerce.number().min(1).max(200).default(50),
    }).parse(request.query);
    try {
      const companies = await searchCompaniesByName({ q: q.q, state: q.state, limit: q.limit });
      return { companies, total: companies.length };
    } catch (e) {
      return reply.code(422).send({ message: (e as Error).message });
    }
  });

  // GET /discovery/company/:key/tech?domain= — tecnologias do site da empresa.
  // O domínio vem da ficha (achado na etapa de pessoas); sem ele, tenta achar.
  fastify.get("/discovery/company/:key/tech", async (request, reply) => {
    const { key } = request.params as { key: string };
    const { domain: qDomain } = request.query as { domain?: string };
    const company = await getCompanyProfile(key);
    if (!company) return reply.code(404).send({ message: "Empresa não encontrada na base" });
    let domain = normalizeDomain(qDomain ?? "") ?? normalizeDomain(company.domain ?? "");
    if (!domain) {
      const site = await findOfficialSite(company.legal_name, { city: company.city, state: company.state, cnpj: company.cnpj, tradeName: company.trade_name }).catch(() => null);
      if (site && isOfficialDomain(site.domain)) domain = site.domain;
    }
    if (!domain) return { domain: null, reachable: false, technologies: [] };
    const insp = await inspectSite(domain);
    return { domain, reachable: insp?.reachable ?? false, technologies: insp?.technologies ?? [], checkedAt: insp?.checkedAt ?? null };
  });

  // GET /discovery/site?domain= — usado pela extensão: lê o site aberto na aba,
  // devolve as tecnologias e tenta achar a empresa na base (pelo CNPJ do rodapé,
  // senão pelo nome do site).
  fastify.get("/discovery/site", async (request, reply) => {
    const { domain: raw } = request.query as { domain?: string };
    const domain = normalizeDomain(raw ?? "");
    if (!domain || !isOfficialDomain(domain)) return reply.code(422).send({ message: "Site inválido para consulta" });
    const insp = await inspectSite(domain);
    if (!insp) return reply.code(422).send({ message: "Site inválido para consulta" });

    let company = null as Awaited<ReturnType<typeof getCompanyProfile>>;
    for (const cnpj of insp.cnpjs.slice(0, 3)) {
      company = await getCompanyProfile(cnpj);
      if (company) break;
    }
    let candidates: Awaited<ReturnType<typeof searchCompaniesByName>> = [];
    if (!company) {
      const label = (insp.siteName || insp.title || "").split(/\s[|–-]\s|:\s/)[0]!.trim();
      const root = domain.split(".")[0]!;
      for (const q of [label, root]) {
        if (!q || q.length < 3) continue;
        candidates = await searchCompaniesByName({ q, limit: 5 }).catch(() => []);
        if (candidates.length) break;
      }
    }
    return { site: insp, company, candidates };
  });

  // GET /discovery/company/:key — ficha da empresa (id da base ou CNPJ): dados da
  // Receita + sócios. Só banco, abre na hora.
  fastify.get("/discovery/company/:key", async (request, reply) => {
    const { key } = request.params as { key: string };
    const company = await getCompanyProfile(key);
    if (!company) return reply.code(404).send({ message: "Empresa não encontrada na base" });
    return { company };
  });

  // GET /discovery/company/:key/people — site, LinkedIn da empresa e pessoas com
  // cargo (Google sobre o LinkedIn). Gasta Serper só na 1ª vez; depois é cache.
  fastify.get("/discovery/company/:key/people", async (request, reply) => {
    const { key } = request.params as { key: string };
    const company = await getCompanyProfile(key);
    if (!company) return reply.code(404).send({ message: "Empresa não encontrada na base" });
    return await getCompanyPeople(company);
  });

  // POST /discovery/save-to-list — persist discovered companies into a list,
  // which the Garimpo then works through to find decision-makers.
  fastify.post("/discovery/save-to-list", async (request, reply) => {
    const { id: userId, teamId } = request.user as any;
    const body = z.object({
      listId: z.string().uuid(),
      companies: z.array(z.object({
        id:           z.string().uuid().nullable().optional(),
        cnpj:         z.string().nullable().optional(),
        legal_name:   z.string().min(1),
        trade_name:   z.string().nullable().optional(),
        state:        z.string().nullable().optional(),
        city:         z.string().nullable().optional(),
        domain:       z.string().nullable().optional(),
        sector:       z.string().nullable().optional(),
        public_email: z.string().nullable().optional(),
        public_phone: z.string().nullable().optional(),
      })).min(1).max(25000),
    }).parse(request.body);

    const db = getDb();
    const [list] = await db.select().from(lists)
      .where(and(eq(lists.id, body.listId), eq(lists.teamId, teamId))).limit(1);
    if (!list) return reply.code(404).send({ message: "Lista não encontrada" });

    const rows = body.companies.map((c) => ({
      listId:        body.listId,
      discCompanyId: c.id ?? null,
      cnpj:          c.cnpj ? c.cnpj.replace(/\D/g, "").slice(0, 14) || null : null,
      legalName:     c.legal_name,
      tradeName:     c.trade_name ?? null,
      state:         c.state ?? null,
      city:          c.city ?? null,
      domain:        c.domain ?? null,
      sector:        c.sector ?? null,
      publicEmail:   c.public_email ?? null,
      publicPhone:   c.public_phone ?? null,
      addedBy:       userId,
    }));

    const inserted = await db.insert(listCompanies).values(rows)
      .onConflictDoNothing()
      .returning({ id: listCompanies.id });

    await db.update(lists).set({ updatedAt: new Date() }).where(eq(lists.id, body.listId));

    return reply.code(201).send({ added: inserted.length, requested: rows.length });
  });
}
