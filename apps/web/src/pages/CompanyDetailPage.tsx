import React, { useEffect, useMemo, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import {
  ArrowLeft, Building2, Globe, Link2, Loader2, MapPin, Phone, Mail,
  Users, Landmark, CalendarDays, Briefcase, UserPlus, Check, ExternalLink, Cpu,
} from "lucide-react";
import { apiFetch, cachedGet } from "../lib/api";

// ─── Types ────────────────────────────────────────────────────────────────────

interface Company {
  id: string;
  cnpj: string | null;
  legal_name: string;
  trade_name: string | null;
  state: string | null;
  city: string | null;
  sector: string | null;
  main_cnae: string | null;
  registration_status: string | null;
  company_size: string | null;
  capital_social: number | null;
  opening_date: string | null;
  public_phone: string | null;
  public_email: string | null;
  domain: string | null;
  website: string | null;
  employee_count: number | null;
  employee_count_range: string | null;
  revenue_range: string | null;
  socios: { name: string; cargo: string }[];
}

interface Person {
  name: string;
  firstName: string;
  lastName: string;
  jobTitle: string;
  area: string;
  seniority: string;
  linkedinUrl: string | null;
}

interface PeopleResult {
  domain: string | null;
  website: string | null;
  linkedinCompany: string | null;
  people: Person[];
  searched: boolean;
}

interface TechResult {
  domain: string | null;
  reachable: boolean;
  technologies: { name: string; category: string }[];
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

const SIZE_LABEL: Record<string, string> = {
  MEI: "MEI", ME: "Microempresa", EPP: "Pequena (EPP)",
  DEMAIS: "Média ou grande", MEDIO: "Média", GRANDE: "Grande",
};

function brl(v: number | null): string | null {
  if (v == null) return null;
  return v.toLocaleString("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });
}

function fmtDate(iso: string | null): string | null {
  if (!iso) return null;
  const [y, m, d] = iso.slice(0, 10).split("-");
  return `${d}/${m}/${y}`;
}

function fmtCnpj(c: string | null): string | null {
  if (!c) return null;
  const d = c.replace(/\D/g, "");
  if (d.length !== 14) return c;
  return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}`;
}

// A Receita grava tudo em maiúsculas: exibe com inicial maiúscula (siglas de
// até 3 letras, como "SA" ou "BR", ficam como estão).
function nice(s: string | null): string {
  if (!s) return "";
  if (s !== s.toUpperCase()) return s;
  return s.toLowerCase().replace(/(^|[\s\-/(])(\p{L})/gu, (_m, sp, ch) => sp + ch.toUpperCase())
    .replace(/\s(De|Da|Do|Das|Dos|E|Em)\s/g, (m) => m.toLowerCase())
    .replace(/\b(Ltda|Sa|S\/a|Me|Epp|Eireli)\b\.?/g, (m) => m.toUpperCase());
}

function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("");
}

// ─── Small pieces ─────────────────────────────────────────────────────────────

function Field({ icon, label, children }: { icon: React.ReactNode; label: string; children: React.ReactNode }) {
  return (
    <div style={{ display: "flex", gap: 10, padding: "9px 0", borderBottom: "1px solid var(--border)" }}>
      <div style={{ color: "var(--text-muted)", marginTop: 1 }}>{icon}</div>
      <div style={{ minWidth: 0 }}>
        <div style={{ fontSize: 11, color: "var(--text-muted)" }}>{label}</div>
        <div style={{ fontSize: 13, color: "var(--text-primary)", wordBreak: "break-word" }}>{children}</div>
      </div>
    </div>
  );
}

function Avatar({ name, size = 32 }: { name: string; size?: number }) {
  return (
    <div style={{
      width: size, height: size, borderRadius: size > 40 ? 12 : "50%", flexShrink: 0,
      display: "flex", alignItems: "center", justifyContent: "center",
      background: "var(--bg-hover, var(--bg-surface))", border: "1px solid var(--border)",
      color: "var(--text-secondary, var(--text-muted))", fontSize: size > 40 ? 18 : 12, fontWeight: 600,
    }}>
      {initials(name)}
    </div>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export function CompanyDetailPage() {
  const { key } = useParams<{ key: string }>();
  const navigate = useNavigate();

  const [company, setCompany] = useState<Company | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [people, setPeople] = useState<PeopleResult | null>(null);
  const [peopleLoading, setPeopleLoading] = useState(false);
  const [peopleError, setPeopleError] = useState<string | null>(null);
  const [area, setArea] = useState<string>("Todas");
  const [saved, setSaved] = useState<Record<string, "saving" | "saved" | "exists" | "error">>({});
  const [tech, setTech] = useState<TechResult | null>(null);
  const [techLoading, setTechLoading] = useState(false);

  useEffect(() => {
    if (!key) return;
    setCompany(null); setError(null); setPeople(null); setArea("Todas"); setTech(null);
    cachedGet<{ company: Company }>(`/discovery/company/${encodeURIComponent(key)}`, 5 * 60_000)
      .then((r) => setCompany(r.company))
      .catch((e) => setError(e.message ?? "Erro ao carregar a empresa"));

    setPeopleLoading(true); setPeopleError(null);
    cachedGet<PeopleResult>(`/discovery/company/${encodeURIComponent(key)}/people`, 5 * 60_000)
      .then(setPeople)
      .catch((e) => setPeopleError(e.message ?? "Erro ao buscar pessoas"))
      .finally(() => setPeopleLoading(false));
  }, [key]);

  // Tecnologias: depois que a etapa de pessoas acha o site (ou desiste).
  useEffect(() => {
    if (!key || peopleLoading || (!people && !peopleError)) return;
    const d = people?.domain ? `?domain=${encodeURIComponent(people.domain)}` : "";
    setTechLoading(true);
    cachedGet<TechResult>(`/discovery/company/${encodeURIComponent(key)}/tech${d}`, 5 * 60_000)
      .then(setTech)
      .catch(() => setTech({ domain: null, reachable: false, technologies: [] }))
      .finally(() => setTechLoading(false));
  }, [key, peopleLoading, people?.domain, peopleError]);

  const techGroups = useMemo(() => {
    const g = new Map<string, string[]>();
    for (const t of tech?.technologies ?? []) g.set(t.category, [...(g.get(t.category) ?? []), t.name]);
    return [...g.entries()];
  }, [tech]);

  const areas = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of people?.people ?? []) counts.set(p.area, (counts.get(p.area) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  }, [people]);

  const shown = (people?.people ?? []).filter((p) => area === "Todas" || p.area === area);

  const domain  = people?.domain ?? company?.domain ?? null;
  const website = people?.website ?? company?.website ?? (domain ? `https://${domain}` : null);

  async function savePerson(p: Person) {
    if (!company) return;
    setSaved((s) => ({ ...s, [p.name]: "saving" }));
    try {
      await apiFetch("/contacts", {
        method: "POST",
        body: JSON.stringify({
          firstName: p.firstName,
          lastName: p.lastName || "-",
          jobTitle: p.jobTitle,
          companyName: company.trade_name || company.legal_name,
          companyDomain: domain ?? undefined,
          linkedinUrl: p.linkedinUrl ?? undefined,
          source: "linkedin",
        }),
      });
      setSaved((s) => ({ ...s, [p.name]: "saved" }));
    } catch (e: any) {
      setSaved((s) => ({ ...s, [p.name]: /já existe/i.test(e?.message ?? "") ? "exists" : "error" }));
    }
  }

  if (error) {
    return (
      <div>
        <button className="btn btn-ghost btn-sm" onClick={() => navigate(-1)}><ArrowLeft size={14} /> Voltar</button>
        <div className="error-msg" style={{ marginTop: 16 }}>{error}</div>
      </div>
    );
  }

  if (!company) {
    return <div className="loading"><Loader2 size={16} className="spin" /> Carregando empresa…</div>;
  }

  const name = nice(company.trade_name || company.legal_name);
  const size = company.employee_count_range ?? (company.company_size ? SIZE_LABEL[company.company_size] ?? company.company_size : null);

  return (
    <div>
      <button className="btn btn-ghost btn-sm" onClick={() => navigate(-1)} style={{ marginBottom: 14 }}>
        <ArrowLeft size={14} /> Voltar
      </button>

      {/* Cabeçalho */}
      <div className="card" style={{ display: "flex", gap: 16, alignItems: "center", marginBottom: 16 }}>
        <Avatar name={name} size={56} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <h1 className="page-title" style={{ margin: 0 }}>{name}</h1>
          {company.trade_name && company.trade_name !== company.legal_name && (
            <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 2 }}>{nice(company.legal_name)}</div>
          )}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
            {company.sector && <span className="tag">{company.sector}</span>}
            {(company.city || company.state) && (
              <span className="tag"><MapPin size={11} style={{ verticalAlign: -1 }} /> {[nice(company.city), company.state].filter(Boolean).join(", ")}</span>
            )}
            {size && <span className="tag"><Users size={11} style={{ verticalAlign: -1 }} /> {size}{company.employee_count_range ? " funcionários" : ""}</span>}
            {company.registration_status && company.registration_status !== "ATIVA" && (
              <span className="badge badge-hot">{company.registration_status}</span>
            )}
          </div>
        </div>
        <div style={{ display: "flex", gap: 8, flexShrink: 0 }}>
          {website && (
            <a className="btn btn-secondary btn-sm" href={website} target="_blank" rel="noreferrer">
              <Globe size={14} /> Site
            </a>
          )}
          {people?.linkedinCompany && (
            <a className="btn btn-secondary btn-sm" href={people.linkedinCompany} target="_blank" rel="noreferrer">
              <Link2 size={14} /> LinkedIn
            </a>
          )}
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "minmax(260px, 320px) 1fr", gap: 16, alignItems: "start" }}>
        {/* Coluna da esquerda: dados */}
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <div className="card">
            <div className="card-title">Sobre a empresa</div>
            {company.cnpj && <Field icon={<Building2 size={14} />} label="CNPJ"><span style={{ fontFamily: "var(--mono, monospace)" }}>{fmtCnpj(company.cnpj)}</span></Field>}
            {domain && <Field icon={<Globe size={14} />} label="Domínio">{domain}</Field>}
            {company.public_phone && <Field icon={<Phone size={14} />} label="Telefone (Receita)">{company.public_phone}</Field>}
            {company.public_email && <Field icon={<Mail size={14} />} label="E-mail (Receita)">{company.public_email.toLowerCase()}</Field>}
            {company.capital_social != null && <Field icon={<Landmark size={14} />} label="Capital social">{brl(company.capital_social)}</Field>}
            {company.revenue_range && <Field icon={<Briefcase size={14} />} label="Faturamento estimado">{company.revenue_range}</Field>}
            {company.opening_date && <Field icon={<CalendarDays size={14} />} label="Abertura">{fmtDate(company.opening_date)}</Field>}
            {company.main_cnae && <Field icon={<Briefcase size={14} />} label="CNAE principal"><span style={{ fontFamily: "var(--mono, monospace)" }}>{company.main_cnae}</span></Field>}
          </div>

          <div className="card">
            <div className="card-title" style={{ display: "flex", alignItems: "center", gap: 6 }}><Cpu size={14} /> Tecnologias</div>
            {(techLoading || (peopleLoading && !tech)) && (
              <div style={{ fontSize: 12, color: "var(--text-muted)", display: "flex", alignItems: "center", gap: 6 }}>
                <Loader2 size={13} className="spin" /> Lendo o site da empresa…
              </div>
            )}
            {!techLoading && tech && !tech.domain && (
              <div style={{ fontSize: 12, color: "var(--text-muted)" }}>Não achamos o site da empresa para ler as tecnologias.</div>
            )}
            {!techLoading && tech && tech.domain && !tech.reachable && (
              <div style={{ fontSize: 12, color: "var(--text-muted)" }}>O site {tech.domain} não respondeu ou bloqueia leitura automática.</div>
            )}
            {!techLoading && tech && tech.reachable && tech.technologies.length === 0 && (
              <div style={{ fontSize: 12, color: "var(--text-muted)" }}>Nenhuma tecnologia conhecida encontrada em {tech.domain}.</div>
            )}
            {!techLoading && techGroups.map(([cat, names]) => (
              <div key={cat} style={{ padding: "7px 0", borderBottom: "1px solid var(--border)" }}>
                <div style={{ fontSize: 11, color: "var(--text-muted)", marginBottom: 4 }}>{cat}</div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
                  {names.map((n) => (
                    <span key={n} style={{ fontSize: 12, padding: "2px 8px", borderRadius: 999, border: "1px solid var(--border)", background: "var(--bg-surface)", color: "var(--text)" }}>{n}</span>
                  ))}
                </div>
              </div>
            ))}
            {!techLoading && tech && tech.technologies.length > 0 && (
              <div style={{ fontSize: 10.5, color: "var(--text-muted)", marginTop: 8 }}>Lido no código do site {tech.domain}.</div>
            )}
          </div>

          <div className="card">
            <div className="card-title">Sócios e administradores</div>
            {company.socios.length === 0 ? (
              <div style={{ fontSize: 12, color: "var(--text-muted)" }}>Nenhum sócio encontrado na Receita.</div>
            ) : company.socios.map((s, i) => (
              <div key={i} style={{ display: "flex", gap: 10, alignItems: "center", padding: "8px 0", borderBottom: i < company.socios.length - 1 ? "1px solid var(--border)" : "none" }}>
                <Avatar name={s.name} size={28} />
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 13, color: "var(--text-primary)" }}>{s.name}</div>
                  <div style={{ fontSize: 11, color: "var(--text-muted)" }}>{s.cargo}</div>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Coluna da direita: pessoas */}
        <div className="card">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 12 }}>
            <div className="card-title" style={{ margin: 0 }}>
              Pessoas {people && people.people.length > 0 && <span style={{ color: "var(--text-muted)", fontWeight: 400 }}>({people.people.length})</span>}
            </div>
            <span style={{ fontSize: 11, color: "var(--text-muted)" }}>Fonte: perfis públicos do LinkedIn</span>
          </div>

          {peopleLoading && (
            <div className="loading" style={{ padding: "24px 0" }}>
              <Loader2 size={16} className="spin" /> Buscando pessoas e cargos… (leva alguns segundos na primeira vez)
            </div>
          )}
          {peopleError && <div className="error-msg">{peopleError}</div>}
          {people && !people.searched && (
            <div className="empty">A busca de pessoas não está configurada neste servidor.</div>
          )}
          {people && people.searched && people.people.length === 0 && (
            <div className="empty">Nenhum funcionário desta empresa no Brasil apareceu no LinkedIn pela busca do Google. Use os sócios e administradores ao lado.</div>
          )}

          {people && people.people.length > 0 && (
            <>
              <div className="filter-row" style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 12 }}>
                {[["Todas", people.people.length] as [string, number], ...areas].map(([a, n]) => (
                  <button
                    key={a}
                    className={`btn btn-sm ${area === a ? "btn-primary" : "btn-secondary"}`}
                    onClick={() => setArea(a)}
                  >
                    {a} <span style={{ opacity: 0.7 }}>{n}</span>
                  </button>
                ))}
              </div>

              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Nome</th>
                      <th>Cargo</th>
                      <th>Área</th>
                      <th>Nível</th>
                      <th style={{ textAlign: "right" }}></th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((p) => {
                      const st = saved[p.name];
                      return (
                        <tr key={p.name}>
                          <td>
                            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                              <Avatar name={p.name} size={28} />
                              <span style={{ fontWeight: 500, color: "var(--text-primary)" }}>{nice(p.name)}</span>
                              {p.linkedinUrl && (
                                <a href={p.linkedinUrl} target="_blank" rel="noreferrer" title="Abrir perfil no LinkedIn" style={{ color: "var(--text-muted)", display: "inline-flex" }}>
                                  <ExternalLink size={12} />
                                </a>
                              )}
                            </div>
                          </td>
                          <td style={{ maxWidth: 320 }}>{p.jobTitle}</td>
                          <td><span className="tag">{p.area}</span></td>
                          <td style={{ color: "var(--text-muted)" }}>{p.seniority}</td>
                          <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                            {st === "saved" || st === "exists" ? (
                              <span style={{ fontSize: 12, color: "var(--green-dim)", display: "inline-flex", alignItems: "center", gap: 4 }}>
                                <Check size={13} /> {st === "saved" ? "Salvo" : "Já é contato"}
                              </span>
                            ) : (
                              <button className="btn btn-secondary btn-sm" disabled={st === "saving"} onClick={() => savePerson(p)}>
                                {st === "saving" ? <Loader2 size={13} className="spin" /> : <UserPlus size={13} />}
                                {st === "error" ? "Tentar de novo" : "Salvar contato"}
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
