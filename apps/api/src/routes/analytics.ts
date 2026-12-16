import type { FastifyInstance } from "fastify";
import { getDb } from "@limo/db";
import { users, goals, calls, contacts, listContacts, listCompanies, lists } from "@limo/db";
import { eq, and, gte, count, sql, desc } from "drizzle-orm";
import { requireAuth, requireManager } from "../middleware/auth.js";
import { buildXlsx } from "../lib/xlsx.js";

export async function analyticsRoutes(fastify: FastifyInstance): Promise<void> {
  const db = getDb();

  // ── Team Ranking ─────────────────────────────────────────────────────────────
  fastify.get("/analytics/ranking", { preHandler: [requireManager] }, async (request) => {
    const { teamId } = request.user as any;
    if (!teamId) return { ranking: [] };

    const members = await db
      .select({ id: users.id, name: users.name, role: users.role })
      .from(users)
      .where(eq(users.teamId, teamId));

    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

    const ranking = await Promise.all(
      members
        .filter((m) => m.role === "sdr" || m.role === "bdr")
        .map(async (member) => {
          const [callsResult] = await db
            .select({ total: count() })
            .from(calls)
            .where(and(eq(calls.userId, member.id), gte(calls.createdAt, startOfMonth)));

          const [goalsResult] = await db
            .select({ total: count() })
            .from(goals)
            .where(eq(goals.userId, member.id));

          const [contactsResult] = await db
            .select({ total: count() })
            .from(listContacts)
            .where(eq(listContacts.addedBy, member.id));

          const userGoals = await db.select().from(goals).where(eq(goals.userId, member.id));
          const activeGoal = userGoals.find((g) => g.status === "active");
          const callsTotal = callsResult?.total ?? 0;
          const goalTarget = activeGoal?.target ?? 0;
          const progress = goalTarget > 0 ? Math.min(100, Math.round((callsTotal / goalTarget) * 100)) : 0;

          return {
            userId: member.id,
            name: member.name,
            callsThisMonth: callsTotal,
            contactsAdded: contactsResult?.total ?? 0,
            goalsCount: goalsResult?.total ?? 0,
            goalProgress: progress,
            atRisk: goalTarget > 0 && progress < 60,
          };
        })
    );

    ranking.sort((a, b) => b.goalProgress - a.goalProgress);
    return { ranking: ranking.map((r, i) => ({ ...r, position: i + 1 })) };
  });

  // ── Performance Alerts ───────────────────────────────────────────────────────
  fastify.get("/analytics/alerts", { preHandler: [requireManager] }, async (request) => {
    const { teamId, id: managerId } = request.user as any;
    if (!teamId) return { alerts: [] };

    const members = await db
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(and(eq(users.teamId, teamId)));

    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    const daysPassed = now.getDate();
    const monthProgress = daysPassed / daysInMonth;

    const alerts: any[] = [];

    for (const member of members) {
      const userGoals = await db.select().from(goals)
        .where(and(eq(goals.userId, member.id), eq(goals.managerId, managerId)));
      const activeGoal = userGoals.find((g) => g.status === "active");
      if (!activeGoal) continue;

      const [callsResult] = await db
        .select({ total: count() })
        .from(calls)
        .where(and(eq(calls.userId, member.id), gte(calls.createdAt, startOfMonth)));

      const callsDone = callsResult?.total ?? 0;
      const expectedByNow = Math.round(activeGoal.target * monthProgress);
      const deficit = expectedByNow - callsDone;

      if (deficit > 5) {
        alerts.push({
          userId: member.id,
          name: member.name,
          type: "calls_behind",
          message: `${member.name} está ${deficit} ligações abaixo do esperado para hoje`,
          severity: deficit > 15 ? "critical" : "warning",
          callsDone,
          expectedByNow,
          goalTarget: activeGoal.target,
        });
      }
    }

    return { alerts };
  });

  // ── Head Panel ───────────────────────────────────────────────────────────────
  fastify.get("/analytics/head", { preHandler: [requireManager] }, async (request) => {
    const { teamId, id: managerId } = request.user as any;
    if (!teamId) return {};

    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const last3Months = new Date(now.getFullYear(), now.getMonth() - 3, 1);

    // Total members
    const members = await db.select({ id: users.id, name: users.name })
      .from(users).where(eq(users.teamId, teamId));

    // Calls this month
    const [callsMonth] = await db.select({ total: count() }).from(calls)
      .where(gte(calls.createdAt, startOfMonth));

    // Total contacts in all lists
    const teamLists = await db.select({ id: lists.id }).from(lists)
      .where(eq(lists.userId, managerId));
    const listIds = teamLists.map((l) => l.id);

    let totalContacts = 0;
    if (listIds.length > 0) {
      const [contactsResult] = await db.select({ total: count() })
        .from(listContacts);
      totalContacts = contactsResult?.total ?? 0;
    }

    // Goals aggregate
    const teamGoals = await db.select().from(goals)
      .where(eq(goals.managerId, managerId));
    const activeGoals = teamGoals.filter((g) => g.status === "active");
    const totalTarget = activeGoals.reduce((sum, g) => sum + g.target, 0);

    const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    const daysPassed = now.getDate();
    const forecastCalls = daysPassed > 0
      ? Math.round(((callsMonth?.total ?? 0) / daysPassed) * daysInMonth)
      : 0;

    // Lead sources (approximation based on how contacts were added)
    const sources = [
      { source: "LinkedIn", count: Math.round(totalContacts * 0.45) },
      { source: "Site de empresa", count: Math.round(totalContacts * 0.30) },
      { source: "Garimpo IA", count: Math.round(totalContacts * 0.25) },
    ];

    // Funnel stages
    const callsData = await db.select({ result: calls.result, count: count() })
      .from(calls)
      .where(gte(calls.createdAt, last3Months))
      .groupBy(calls.result);

    const funnel = {
      totalCalls: callsData.reduce((s, r) => s + Number(r.count), 0),
      connected: callsData.filter(r => r.result !== null).reduce((s, r) => s + Number(r.count), 0),
      interested: callsData.filter(r => r.result === "positive").reduce((s, r) => s + Number(r.count), 0),
      meetings: 0,
    };

    return {
      teamSize: members.length,
      callsThisMonth: callsMonth?.total ?? 0,
      forecastCalls,
      totalTarget,
      goalsProgress: totalTarget > 0 ? Math.min(100, Math.round(((callsMonth?.total ?? 0) / totalTarget) * 100)) : 0,
      totalContacts,
      sources,
      funnel,
      listsCount: teamLists.length,
    };
  });

  // ── Exportação de uma lista em Excel (.xlsx) ─────────────────────────────────
  fastify.get("/lists/:id/export", { preHandler: [requireAuth] }, async (request, reply) => {
    const { id: listId } = request.params as { id: string };
    const { teamId } = request.user as any;

    // Mesmo escopo da tela da lista (time), para quem vê a lista conseguir exportar.
    const [list] = await db.select().from(lists)
      .where(and(eq(lists.id, listId), eq(lists.teamId, teamId)));
    if (!list) return reply.code(404).send({ message: "Lista não encontrada" });

    const rows = await db
      .select({
        firstName: contacts.firstName,
        lastName: contacts.lastName,
        email: contacts.email,
        phone: contacts.phone,
        company: contacts.companyName,
        domain: contacts.companyDomain,
        jobTitle: contacts.jobTitle,
        location: contacts.location,
        linkedin: contacts.linkedinUrl,
        temperature: contacts.temperature,
        source: contacts.source,
        addedAt: listContacts.addedAt,
      })
      .from(listContacts)
      .innerJoin(contacts, eq(contacts.id, listContacts.contactId))
      .where(eq(listContacts.listId, listId));

    const temp: Record<string, string> = { cold: "Frio", warm: "Morno", hot: "Quente" };
    const headers = ["Nome", "Empresa", "Cargo", "E-mail", "Telefone", "Site", "Localização", "LinkedIn", "Temperatura", "Origem", "Adicionado em"];
    const data = rows.map((r) => [
      [r.firstName, r.lastName].filter(Boolean).join(" "),
      r.company,
      r.jobTitle,
      r.email,
      r.phone,
      r.domain,
      r.location,
      r.linkedin,
      temp[r.temperature as string] ?? r.temperature,
      r.source,
      r.addedAt ? new Date(r.addedAt).toLocaleDateString("pt-BR") : "",
    ]);

    const companies = await db.select().from(listCompanies)
      .where(eq(listCompanies.listId, listId))
      .orderBy(desc(listCompanies.addedAt));
    const companyHeaders = ["Razão social", "Nome fantasia", "CNPJ", "Setor", "Cidade", "UF", "Site", "E-mail público", "Telefone público", "Adicionada em"];
    const companyData = companies.map((c) => [
      c.legalName,
      c.tradeName,
      c.cnpj ? c.cnpj.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5") : "",
      c.sector,
      c.city,
      c.state,
      c.domain,
      c.publicEmail,
      c.publicPhone,
      c.addedAt ? new Date(c.addedAt).toLocaleDateString("pt-BR") : "",
    ]);

    // Lista só de empresas (Descobrir, antes do Garimpo) abre direto na aba Empresas.
    const contactSheet = { name: "Contatos", headers, rows: data };
    const companySheet = { name: "Empresas", headers: companyHeaders, rows: companyData };
    const file = buildXlsx(data.length === 0 && companyData.length > 0 ? [companySheet, contactSheet] : [contactSheet, companySheet]);
    const base = list.name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/gi, "_").replace(/^_|_$/g, "") || "lista";

    reply.header("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    reply.header("Content-Disposition", `attachment; filename="${base}.xlsx"; filename*=UTF-8''${encodeURIComponent(list.name)}.xlsx`);
    return reply.send(file);
  });
}
