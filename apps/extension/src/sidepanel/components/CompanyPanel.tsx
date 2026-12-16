import React, { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft, Building2, Cpu, ExternalLink, Globe, Link2, MapPin, Users, UserPlus, Check, Landmark,
} from "lucide-react";
import {
  apiFetch, openInLimo, saveCompanyToList, saveContact,
  type CompanyProfile, type PeopleResult, type Person, type Technology,
} from "../../lib/api.js";
import { ListPicker, Spinner, fmtCnpj, initials, nice, SIZE_LABEL } from "./ui.js";

// Ficha resumida da empresa dentro do painel: Receita, sócios, tecnologias do
// site e pessoas com cargo. Pessoas é por botão: a busca gasta créditos de
// pesquisa na primeira vez (depois fica em cache), e o painel acompanha cada
// site que a pessoa abre.
export function CompanyPanel({ companyKey, siteTech, siteDomain, onBack }: {
  companyKey: string;
  siteTech?: Technology[] | null;
  siteDomain?: string | null;
  onBack?: () => void;
}) {
  const [company, setCompany] = useState<CompanyProfile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [people, setPeople] = useState<PeopleResult | null>(null);
  const [peopleState, setPeopleState] = useState<"idle" | "loading" | "error">("idle");
  const [tech, setTech] = useState<{ domain: string | null; reachable: boolean; technologies: Technology[] } | null>(
    siteTech ? { domain: siteDomain ?? null, reachable: true, technologies: siteTech } : null,
  );
  const [techLoading, setTechLoading] = useState(false);
  const [saved, setSaved] = useState<Record<string, string>>({});

  useEffect(() => {
    setCompany(null); setError(null); setPeople(null); setPeopleState("idle");
    apiFetch<{ company: CompanyProfile }>(`/discovery/company/${encodeURIComponent(companyKey)}`)
      .then((r) => setCompany(r.company))
      .catch((e) => setError(e.message));
  }, [companyKey]);

  // Tecnologias: grátis quando já sabemos o domínio (lê o site); sem domínio,
  // esperam a busca de pessoas, que acha o site.
  useEffect(() => {
    if (siteTech || !company) return;
    const domain = people?.domain ?? company.domain;
    if (!domain && peopleState !== "idle") return;
    if (!domain) return;
    setTechLoading(true);
    apiFetch<{ domain: string | null; reachable: boolean; technologies: Technology[] }>(
      `/discovery/company/${encodeURIComponent(companyKey)}/tech?domain=${encodeURIComponent(domain)}`,
    ).then(setTech).catch(() => setTech(null)).finally(() => setTechLoading(false));
  }, [company, people?.domain]);

  function loadPeople() {
    setPeopleState("loading");
    apiFetch<PeopleResult>(`/discovery/company/${encodeURIComponent(companyKey)}/people`)
      .then((r) => { setPeople(r); setPeopleState("idle"); })
      .catch(() => setPeopleState("error"));
  }

  const techGroups = useMemo(() => {
    const g = new Map<string, string[]>();
    for (const t of tech?.technologies ?? []) g.set(t.category, [...(g.get(t.category) ?? []), t.name]);
    return [...g.entries()];
  }, [tech]);

  if (error) return (
    <div className="col">
      {onBack && <button className="btn ghost sm" style={{ alignSelf: "flex-start" }} onClick={onBack}><ArrowLeft size={13} /> Voltar</button>}
      <div className="err">{error}</div>
    </div>
  );
  if (!company) return <Spinner label="Abrindo a empresa…" />;

  const name = nice(company.trade_name || company.legal_name);
  const size = company.employee_count_range
    ? `${company.employee_count_range} funcionários`
    : company.company_size ? SIZE_LABEL[company.company_size] ?? company.company_size : null;
  const domain = people?.domain ?? company.domain ?? tech?.domain ?? siteDomain ?? null;
  const fichaPath = `/discovery/company/${company.id}`;

  async function savePerson(p: Person, listId: string): Promise<string> {
    const st = await saveContact({
      firstName: p.firstName, lastName: p.lastName || "-", jobTitle: p.jobTitle,
      companyName: company!.trade_name || company!.legal_name,
      companyDomain: domain ?? undefined, linkedinUrl: p.linkedinUrl ?? undefined, source: "linkedin",
    }, listId);
    setSaved((s) => ({ ...s, [p.name]: listId }));
    return st === "exists" ? "Já era contato; colocado na lista." : "Salvo na lista.";
  }

  return (
    <div className="col" style={{ gap: 10 }}>
      {onBack && <button className="btn ghost sm" style={{ alignSelf: "flex-start" }} onClick={onBack}><ArrowLeft size={13} /> Voltar</button>}

      <div className="card">
        <div className="row" style={{ alignItems: "flex-start", gap: 10 }}>
          <div className="avatar lg">{initials(name)}</div>
          <div className="grow">
            <div className="title">{name}</div>
            {company.trade_name && company.trade_name !== company.legal_name && <div className="sub">{nice(company.legal_name)}</div>}
            <div className="chips" style={{ marginTop: 6 }}>
              {company.sector && <span className="chip">{company.sector}</span>}
              {(company.city || company.state) && <span className="chip"><MapPin size={10} style={{ verticalAlign: -1 }} /> {[nice(company.city), company.state].filter(Boolean).join(", ")}</span>}
              {size && <span className="chip"><Users size={10} style={{ verticalAlign: -1 }} /> {size}</span>}
              {company.registration_status && company.registration_status !== "ATIVA" && <span className="chip">{company.registration_status}</span>}
            </div>
          </div>
        </div>
        <div className="row wrap" style={{ marginTop: 10, gap: 6 }}>
          <button className="btn sm" onClick={() => openInLimo(fichaPath)}><ExternalLink size={12} /> Ficha completa no Limo</button>
          {domain && <a className="btn sm" href={`https://${domain}`} target="_blank" rel="noreferrer"><Globe size={12} /> Site</a>}
          {people?.linkedinCompany && <a className="btn sm" href={people.linkedinCompany} target="_blank" rel="noreferrer"><Link2 size={12} /> LinkedIn</a>}
        </div>
      </div>

      <div className="card">
        <div className="card-t"><span><Building2 size={12} /> Dados da Receita</span></div>
        {company.cnpj && <div className="kv"><span className="k">CNPJ</span><span className="v">{fmtCnpj(company.cnpj)}</span></div>}
        {company.public_phone && <div className="kv"><span className="k">Telefone</span><span className="v">{company.public_phone}</span></div>}
        {company.public_email && <div className="kv"><span className="k">E-mail</span><span className="v">{company.public_email.toLowerCase()}</span></div>}
        {company.capital_social != null && <div className="kv"><span className="k">Capital social</span><span className="v">{company.capital_social.toLocaleString("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 })}</span></div>}
        {company.revenue_range && <div className="kv"><span className="k">Faturamento</span><span className="v">{company.revenue_range} (estimado)</span></div>}
        {company.opening_date && <div className="kv"><span className="k">Abertura</span><span className="v">{company.opening_date.slice(0, 10).split("-").reverse().join("/")}</span></div>}
      </div>

      <div className="card">
        <div className="card-t"><span><Cpu size={12} /> Tecnologias</span></div>
        {techLoading && <Spinner label="Lendo o site…" />}
        {!techLoading && !tech && !domain && (
          <div className="muted small">Site ainda não encontrado. Ele aparece quando você buscar as pessoas.</div>
        )}
        {!techLoading && tech && !tech.reachable && <div className="muted small">O site não respondeu ou bloqueia leitura automática.</div>}
        {!techLoading && tech && tech.reachable && tech.technologies.length === 0 && <div className="muted small">Nenhuma tecnologia conhecida no site.</div>}
        {!techLoading && techGroups.map(([cat, names]) => (
          <div key={cat} style={{ padding: "5px 0" }}>
            <div className="muted small" style={{ marginBottom: 3 }}>{cat}</div>
            <div className="chips">{names.map((n) => <span key={n} className="chip">{n}</span>)}</div>
          </div>
        ))}
      </div>

      <div className="card">
        <div className="card-t">
          <span><Users size={12} /> Pessoas e cargos {people && people.people.length > 0 && `(${people.people.length})`}</span>
        </div>
        {!people && peopleState !== "loading" && (
          <div className="col" style={{ gap: 6 }}>
            <div className="muted small">Quem trabalha lá, com cargo e LinkedIn, mais o site da empresa.</div>
            <button className="btn primary block" onClick={loadPeople}><Users size={13} /> Buscar pessoas e cargos</button>
            {peopleState === "error" && <div className="err">Não deu para buscar agora. Tente de novo.</div>}
          </div>
        )}
        {peopleState === "loading" && <Spinner label="Procurando pessoas (leva uns segundos)…" />}
        {people && !people.searched && <div className="muted small">A busca de pessoas está desligada neste ambiente.</div>}
        {people && people.searched && people.people.length === 0 && (
          <div className="muted small">Ninguém com cargo encontrado no LinkedIn nem no site. Veja os sócios abaixo.</div>
        )}
        {people && people.people.map((p) => (
          <PersonRow key={p.name} p={p} savedTo={saved[p.name]} onSave={(listId) => savePerson(p, listId)} />
        ))}
      </div>

      <div className="card">
        <div className="card-t"><span><Landmark size={12} /> Sócios e administradores</span></div>
        {company.socios.length === 0 && <div className="muted small">Nenhum sócio na Receita.</div>}
        {company.socios.map((s, i) => (
          <div key={i} className="row" style={{ padding: "5px 0" }}>
            <div className="avatar">{initials(s.name)}</div>
            <div className="grow">
              <div className="ellipsis">{s.name}</div>
              <div className="muted small">{s.cargo}</div>
            </div>
          </div>
        ))}
      </div>

      <div className="card">
        <div className="card-t"><span>Salvar a empresa numa lista</span></div>
        <ListPicker label="Salvar" onSave={async (listId) => {
          const r = await saveCompanyToList(company, listId);
          return r.added > 0 ? "Empresa salva na lista. O Garimpo trabalha nela a partir de agora." : "A empresa já estava nessa lista.";
        }} />
      </div>
    </div>
  );
}

function PersonRow({ p, savedTo, onSave }: { p: Person; savedTo?: string; onSave: (listId: string) => Promise<string> }) {
  const [open, setOpen] = useState(false);
  return (
    <div style={{ padding: "6px 0", borderBottom: "1px solid var(--border)" }}>
      <div className="row">
        <div className="avatar">{initials(p.name)}</div>
        <div className="grow">
          <div className="row" style={{ gap: 6 }}>
            <span className="ellipsis" style={{ fontWeight: 500 }}>{p.name}</span>
            {p.seniority !== "Equipe" && <span className="badge">{p.seniority}</span>}
          </div>
          <div className="muted small ellipsis" title={p.jobTitle}>{p.jobTitle}</div>
        </div>
        {p.linkedinUrl && <a className="btn ghost sm" href={p.linkedinUrl} target="_blank" rel="noreferrer" title="Abrir LinkedIn"><Link2 size={13} /></a>}
        <button className="btn ghost sm" onClick={() => setOpen((v) => !v)} title="Salvar como contato">
          {savedTo ? <Check size={13} /> : <UserPlus size={13} />}
        </button>
      </div>
      {open && <div style={{ marginTop: 6 }}><ListPicker compact label="Salvar" onSave={onSave} /></div>}
    </div>
  );
}
