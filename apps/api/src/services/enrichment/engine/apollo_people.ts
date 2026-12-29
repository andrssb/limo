// Apollo como fonte de e-mail/celular para a extensão no LinkedIn.
//
// Regra do produto (decisão de 27/12/2026): a conta paga do Apollo é do
// Limo, e TODA consulta fica gravada na base própria (enr_people). Antes de gastar
// crédito, sempre olhamos a base; quem já foi consultado nunca é consultado de novo.
// Com o tempo a base responde sozinha e o Apollo deixa de ser necessário.
//
// E-mail volta na hora (people/match). Celular o Apollo entrega DEPOIS, por
// webhook (reveal_phone_number exige webhook_url): a rota /webhooks/apollo-phone
// grava o número na mesma linha da enr_people.

import { getDb, enrPeople } from "@limo/db";
import { and, eq, gte, sql } from "drizzle-orm";
import { config } from "../../../config.js";
import { canonicalDomain, normalizeName } from "./company_resolver.js";

const APOLLO_MATCH_URL = "https://api.apollo.io/api/v1/people/match";

export interface BasePerson {
  id:          string;
  email:       string | null;
  emailStatus: string | null;
  phone:       string | null;
  apollo:      { id?: string; checkedAt?: string; phoneRequested?: boolean; phoneAt?: string } | null;
}

export interface ApolloLookupResult {
  source:       "base" | "apollo" | "none";
  email:        string | null;
  emailStatus:  string | null;
  phone:        string | null;
  phonePending: boolean;
  reason?:      "not_configured" | "cap_reached" | "already_checked" | "no_match" | "error" | "no_linkedin";
}

// "https://br.linkedin.com/in/fulano-123/overlay/contact-info/?x=1" -> "https://www.linkedin.com/in/fulano-123/"
// Mesmo formato que a base já usa (com a barra no fim).
export function normalizeLinkedinUrl(url?: string | null): string | null {
  if (!url) return null;
  const m = url.match(/linkedin\.com\/in\/([^/?#]+)/i);
  if (!m) return null;
  return `https://www.linkedin.com/in/${decodeURIComponent(m[1]!).toLowerCase()}/`;
}

export function apolloConfigured(): boolean {
  return !!config.APOLLO_API_KEY;
}

export async function findPersonByLinkedin(linkedinUrl: string): Promise<BasePerson | null> {
  const db = getDb();
  const bare = linkedinUrl.replace(/\/$/, "");
  const rows = await db
    .select({
      id:          enrPeople.id,
      email:       enrPeople.email,
      emailStatus: enrPeople.emailStatus,
      phone:       enrPeople.phone,
      rawData:     enrPeople.rawData,
    })
    .from(enrPeople)
    .where(sql`${enrPeople.linkedinUrl} IN (${linkedinUrl}, ${bare})`)
    .limit(1);
  const r = rows[0];
  if (!r) return null;
  const raw = (r.rawData ?? {}) as any;
  return { id: r.id, email: r.email, emailStatus: r.emailStatus, phone: r.phone, apollo: raw.apollo ?? null };
}

// Consultas ao Apollo feitas neste mês (proteção de custo: APOLLO_MONTHLY_CAP).
async function apolloCallsThisMonth(): Promise<number> {
  const db = getDb();
  const start = new Date();
  start.setDate(1); start.setHours(0, 0, 0, 0);
  const rows = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(enrPeople)
    .where(and(
      sql`${enrPeople.rawData} -> 'apollo' ->> 'checkedAt' IS NOT NULL`,
      gte(sql`(${enrPeople.rawData} -> 'apollo' ->> 'checkedAt')::timestamptz`, start),
    ));
  return rows[0]?.n ?? 0;
}

function webhookUrl(): string | null {
  if (!config.APOLLO_WEBHOOK_SECRET) return null;
  const base = config.API_PUBLIC_URL.replace(/\/$/, "");
  return `${base}/v1/webhooks/apollo-phone?t=${encodeURIComponent(config.APOLLO_WEBHOOK_SECRET)}`;
}

export interface LookupInput {
  linkedinUrl:  string;          // já normalizada
  firstName?:   string;
  lastName?:    string;
  companyName?: string;
  domain?:      string;
  jobTitle?:    string;
}

/**
 * Base primeiro; Apollo só se a pessoa nunca foi consultada. Toda resposta do
 * Apollo (inclusive "não achou") fica gravada, para nunca pagar duas vezes.
 */
export async function lookupPersonContact(input: LookupInput): Promise<ApolloLookupResult> {
  const db = getDb();
  const base = await findPersonByLinkedin(input.linkedinUrl);

  const phonePendingOf = (b: BasePerson | null) => !!(b?.apollo?.phoneRequested && !b.phone && !b.apollo.phoneAt);

  if (base && (base.email || base.phone)) {
    return { source: "base", email: base.email, emailStatus: base.emailStatus, phone: base.phone, phonePending: phonePendingOf(base) };
  }
  if (base?.apollo?.checkedAt) {
    return { source: "none", email: null, emailStatus: null, phone: null, phonePending: phonePendingOf(base), reason: "already_checked" };
  }
  if (!apolloConfigured()) {
    return { source: "none", email: null, emailStatus: null, phone: null, phonePending: false, reason: "not_configured" };
  }
  if ((await apolloCallsThisMonth()) >= config.APOLLO_MONTHLY_CAP) {
    return { source: "none", email: null, emailStatus: null, phone: null, phonePending: false, reason: "cap_reached" };
  }

  const hook = config.APOLLO_REVEAL_PHONE ? webhookUrl() : null;
  let person: any = null;
  try {
    const res = await fetch(APOLLO_MATCH_URL, {
      method:  "POST",
      headers: { "Content-Type": "application/json", "Cache-Control": "no-cache", "X-Api-Key": config.APOLLO_API_KEY },
      body: JSON.stringify({
        linkedin_url:           input.linkedinUrl,
        first_name:             input.firstName || undefined,
        last_name:              input.lastName || undefined,
        organization_name:      input.companyName || undefined,
        domain:                 input.domain || undefined,
        reveal_personal_emails: false,
        reveal_phone_number:    !!hook,
        webhook_url:            hook ?? undefined,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      console.error("[apollo] people/match HTTP", res.status, (await res.text()).slice(0, 200));
      return { source: "none", email: null, emailStatus: null, phone: null, phonePending: false, reason: "error" };
    }
    person = ((await res.json()) as any)?.person ?? null;
  } catch (e) {
    console.error("[apollo] people/match falhou:", (e as Error).message);
    return { source: "none", email: null, emailStatus: null, phone: null, phonePending: false, reason: "error" };
  }

  const email = person?.email && !/email_not_unlocked|domain\.com$/i.test(person.email) ? String(person.email).toLowerCase() : null;
  const emailStatus = email ? (person.email_status ?? null) : null;
  const apollo = {
    id:             person?.id ?? null,
    checkedAt:      new Date().toISOString(),
    phoneRequested: !!(hook && person?.id),
  };
  const org = person?.organization ?? {};
  const companyName = input.companyName || org.name || undefined;
  const domain = canonicalDomain(input.domain || org.primary_domain || undefined);

  // Grava SEMPRE (achou ou não): a próxima visita a esse perfil não gasta crédito.
  if (base) {
    await db.update(enrPeople).set({
      email:       email ?? undefined,
      emailStatus: emailStatus ?? undefined,
      jobTitle:    person?.title || input.jobTitle || undefined,
      city:        person?.city || undefined,
      state:       person?.state || undefined,
      rawData:     sql`coalesce(${enrPeople.rawData}, '{}'::jsonb) || ${JSON.stringify({ apollo })}::jsonb`,
      cachedAt:    new Date(),
    }).where(eq(enrPeople.id, base.id));
  } else {
    const first = person?.first_name || input.firstName || "";
    const last  = person?.last_name  || input.lastName  || "";
    await db.insert(enrPeople).values({
      fullName:        `${first} ${last}`.trim() || "(desconhecido)",
      firstName:       first || null,
      lastName:        last || null,
      jobTitle:        person?.title || input.jobTitle || null,
      companyName:     companyName ?? null,
      companyNameNorm: companyName ? normalizeName(companyName) : null,
      companyDomain:   domain ?? null,
      linkedinUrl:     input.linkedinUrl,
      email,
      emailStatus,
      city:            person?.city || null,
      state:           person?.state || null,
      source:          "apollo",
      rawData:         { apollo },
    });
  }

  if (!person) {
    return { source: "none", email: null, emailStatus: null, phone: null, phonePending: false, reason: "no_match" };
  }
  return { source: "apollo", email, emailStatus, phone: null, phonePending: apollo.phoneRequested };
}

/**
 * Webhook do Apollo com os celulares revelados. O formato varia entre versões da
 * API, então lemos de forma defensiva: lista de pessoas com id + phone_numbers.
 */
export async function savePhonesFromWebhook(payload: any): Promise<number> {
  const db = getDb();
  const people: any[] = Array.isArray(payload?.people) ? payload.people
    : Array.isArray(payload?.data?.people) ? payload.data.people
    : payload?.person ? [payload.person] : [];
  let saved = 0;
  for (const p of people) {
    const id = p?.id;
    if (!id) continue;
    const nums: any[] = p.phone_numbers ?? [];
    const best = nums.find((n) => /mobile/i.test(n?.type_cd ?? n?.type ?? "")) ?? nums[0];
    const phone = best?.sanitized_number || best?.raw_number || null;
    const r = await db.update(enrPeople).set({
      phone:   phone ?? undefined,
      rawData: sql`jsonb_set(coalesce(${enrPeople.rawData}, '{}'::jsonb), '{apollo,phoneAt}', to_jsonb(${new Date().toISOString()}::text))`,
    }).where(sql`${enrPeople.rawData} -> 'apollo' ->> 'id' = ${id}`).returning({ id: enrPeople.id });
    if (r.length && phone) saved++;
  }
  return saved;
}
