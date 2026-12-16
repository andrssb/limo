import React, { useEffect, useState } from "react";
import { Globe, Search, Cpu, Compass, Building2 } from "lucide-react";
import { useStore, type PageContext } from "../../store.js";
import { apiFetch, type Company, type SiteInspection, type CompanyProfile } from "../../lib/api.js";
import { CompanyPanel } from "../components/CompanyPanel.js";
import { CompanyList } from "../components/CompanyList.js";
import { Spinner } from "../components/ui.js";
import { PersonView } from "./PersonView.js";

// Aba "Nesta página": entende o que está aberto na aba do navegador.
export function PageView() {
  const page = useStore((s) => s.page);
  switch (page.kind) {
    case "linkedin-person":  return <PersonView />;
    case "limo-company":     return <CompanyPanel key={page.key} companyKey={page.key} />;
    case "linkedin-company": return <ByName key={page.url} name={page.name} />;
    case "site":             return <SiteView key={page.domain} page={page} />;
    default:                 return <Idle />;
  }
}

function Idle() {
  const setTab = useStore((s) => s.setTab);
  return (
    <div className="card empty">
      <div className="icon"><Compass size={28} /></div>
      <div style={{ color: "var(--text)", fontWeight: 500, marginBottom: 4 }}>Abra o site de uma empresa ou um perfil do LinkedIn</div>
      <div style={{ marginBottom: 12 }}>
        O Limo mostra quem é a empresa na Receita, as tecnologias do site e as pessoas com cargo. No LinkedIn, lê o perfil e acha o contato.
      </div>
      <button className="btn primary" onClick={() => setTab("search")}><Search size={13} /> Buscar empresa pelo nome</button>
    </div>
  );
}

// Página de empresa no LinkedIn: procura pelo nome da página.
function ByName({ name }: { name: string }) {
  const [candidates, setCandidates] = useState<Company[] | null>(null);
  const [openKey, setOpenKey] = useState<string | null>(null);
  useEffect(() => {
    apiFetch<{ companies: Company[] }>(`/discovery/search-name?q=${encodeURIComponent(name)}&limit=8`)
      .then((r) => { setCandidates(r.companies); if (r.companies.length === 1) setOpenKey(r.companies[0]!.id); })
      .catch(() => setCandidates([]));
  }, [name]);

  if (openKey) return <CompanyPanel companyKey={openKey} onBack={candidates && candidates.length > 1 ? () => setOpenKey(null) : undefined} />;
  if (!candidates) return <Spinner label={`Procurando "${name}" na base…`} />;
  if (candidates.length === 0) return (
    <div className="card empty">
      <div className="icon"><Building2 size={26} /></div>
      "{name}" não foi achada na base da Receita pelo nome. Use a aba Buscar com o nome fantasia ou o CNPJ.
    </div>
  );
  return (
    <div className="card" style={{ padding: 6 }}>
      <div className="card-t" style={{ padding: "4px 6px 0" }}><span>Qual destas é "{name}"?</span></div>
      <CompanyList companies={candidates} onPick={(c) => setOpenKey(c.id)} />
    </div>
  );
}

// Site qualquer: a API lê o site (tecnologias + CNPJ do rodapé) e acha a empresa.
function SiteView({ page }: { page: Extract<PageContext, { kind: "site" }> }) {
  const [data, setData] = useState<{ site: SiteInspection; company: CompanyProfile | null; candidates: Company[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openKey, setOpenKey] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<{ site: SiteInspection; company: CompanyProfile | null; candidates: Company[] }>(`/discovery/site?domain=${encodeURIComponent(page.domain)}`)
      .then((r) => { setData(r); if (r.company) setOpenKey(r.company.id); })
      .catch((e) => setError(e.message));
  }, [page.domain]);

  if (error) return (
    <div className="card empty">
      <div className="icon"><Globe size={26} /></div>
      {page.domain}: {error}. Use a aba Buscar para procurar uma empresa pelo nome.
    </div>
  );
  if (!data) return <Spinner label={`Lendo ${page.domain}…`} />;

  const { site } = data;
  if (openKey) {
    return <CompanyPanel companyKey={openKey} siteTech={site.reachable ? site.technologies : null} siteDomain={site.domain}
      onBack={data.company ? undefined : () => setOpenKey(null)} />;
  }

  return (
    <div className="col" style={{ gap: 10 }}>
      <div className="card">
        <div className="row"><Globe size={14} className="muted" /><span className="title" style={{ fontSize: 14 }}>{site.siteName || site.domain}</span></div>
        {site.description && <div className="sub" style={{ marginTop: 4 }}>{site.description.slice(0, 180)}</div>}
        {!site.reachable && <div className="muted small" style={{ marginTop: 6 }}>O site não respondeu à leitura automática.</div>}
      </div>

      {site.technologies.length > 0 && (
        <div className="card">
          <div className="card-t"><span><Cpu size={12} /> Tecnologias do site</span></div>
          <div className="chips">{site.technologies.map((t) => <span key={t.name} className="chip" title={t.category}>{t.name}</span>)}</div>
        </div>
      )}

      <div className="card" style={{ padding: data.candidates.length ? 6 : 12 }}>
        {data.candidates.length > 0 ? (
          <>
            <div className="card-t" style={{ padding: "4px 6px 0" }}><span>Qual destas é a empresa do site?</span></div>
            <CompanyList companies={data.candidates} onPick={(c) => setOpenKey(c.id)} />
          </>
        ) : (
          <div className="muted small">
            Não achamos o CNPJ no site nem uma empresa com esse nome na base. Use a aba Buscar com o nome fantasia ou o CNPJ.
          </div>
        )}
      </div>
    </div>
  );
}
