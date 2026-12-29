import React, { useEffect, useState } from "react";
import { Building2, MapPin, Mail, Phone, Globe, RefreshCw, Link2, ChevronRight, UserPlus } from "lucide-react";
import { useStore } from "../../store.js";
import { apiFetch, saveContact, type Company } from "../../lib/api.js";
import { CompanyPanel } from "../components/CompanyPanel.js";
import { ListPicker, Spinner, initials, nice } from "../components/ui.js";

// Perfil do LinkedIn aberto na aba: dados da pessoa (lidos pela página), contato
// achado pelo motor de enriquecimento, salvar numa lista e abrir a empresa.
export function PersonView() {
  const d = useStore((s) => s.linkedInData);
  const [companyMatch, setCompanyMatch] = useState<Company | null | undefined>(undefined);
  const [openKey, setOpenKey] = useState<string | null>(null);

  useEffect(() => {
    setCompanyMatch(undefined); setOpenKey(null);
    if (!d?.company || d.enriching) return;
    apiFetch<{ companies: Company[] }>(`/discovery/search-name?q=${encodeURIComponent(d.company)}&limit=1`)
      .then((r) => setCompanyMatch(r.companies[0] ?? null))
      .catch(() => setCompanyMatch(null));
  }, [d?.linkedinUrl, d?.company, d?.enriching]);

  if (!d) {
    return (
      <div className="card empty">
        <Spinner label="Lendo o perfil do LinkedIn…" />
        <button className="btn sm" style={{ marginTop: 8 }} onClick={() => chrome.runtime.sendMessage({ type: "TRIGGER_LINKEDIN_SCRAPE" }).catch(() => {})}>
          <RefreshCw size={12} /> Ler de novo
        </button>
      </div>
    );
  }

  if (openKey) return <CompanyPanel companyKey={openKey} onBack={() => setOpenKey(null)} />;

  const name = `${d.firstName} ${d.lastName}`.trim();

  async function save(listId: string): Promise<string> {
    const st = await saveContact({
      firstName: d!.firstName, lastName: d!.lastName || "-",
      email: d!.email ?? undefined, phone: d!.phone ?? undefined,
      linkedinUrl: d!.linkedinUrl, companyName: d!.company ?? undefined,
      jobTitle: d!.headline ?? undefined, location: d!.location ?? undefined,
      source: "linkedin",
      enrichmentData: { emailsFound: d!.emailCandidates, emailPattern: null, sources: ["linkedin", "enrichment-engine"] },
    }, listId);
    return st === "exists" ? "Já era contato; colocado na lista." : "Contato salvo na lista.";
  }

  return (
    <div className="col" style={{ gap: 10 }}>
      <div className="card">
        <div className="row" style={{ alignItems: "flex-start", gap: 10 }}>
          <div className="avatar lg">{initials(name)}</div>
          <div className="grow">
            <div className="title">{name}</div>
            {d.headline && <div className="sub">{d.headline}</div>}
            <div className="col" style={{ gap: 2, marginTop: 6 }}>
              {d.company && <span className="muted small"><Building2 size={11} style={{ verticalAlign: -1 }} /> {d.company}</span>}
              {d.location && <span className="muted small"><MapPin size={11} style={{ verticalAlign: -1 }} /> {d.location}</span>}
            </div>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-t">
          <span>Contato</span>
          <button className="link-btn" onClick={() => { useStore.getState().setLinkedInData(null); chrome.runtime.sendMessage({ type: "TRIGGER_LINKEDIN_SCRAPE" }).catch(() => {}); }}>
            <RefreshCw size={11} /> Ler de novo
          </button>
        </div>
        {d.enriching ? <Spinner label="Procurando e-mail e telefone…" /> : (
          <div className="col" style={{ gap: 5 }}>
            {d.email && (
              <div className="row"><Mail size={13} className="muted" /> <span>{d.email}</span>
                {d.emailConfidence === "verified" && <span className="chip accent">verificado</span>}
                {d.emailConfidence === "probable" && <span className="chip">provável</span>}
              </div>
            )}
            {!d.email && d.emailCandidates.length > 0 && (
              <div className="row"><Mail size={13} className="muted" /> <span>{d.emailCandidates[0]}</span><span className="chip">estimado</span></div>
            )}
            {d.phone && <div className="row"><Phone size={13} className="muted" /> <span>{d.phone}</span></div>}
            {!d.phone && d.phonePending && <div className="row"><Phone size={13} className="muted" /> <span className="muted">buscando celular...</span></div>}
            {d.website && <div className="row"><Globe size={13} className="muted" /> <span className="ellipsis">{d.website}</span></div>}
            {!d.email && !d.phone && d.emailCandidates.length === 0 && (
              <div className="muted small">E-mail e telefone não encontrados. Salve na lista e o Garimpo continua procurando.</div>
            )}
          </div>
        )}
      </div>

      <div className="card">
        <div className="card-t"><span><UserPlus size={12} /> Salvar numa lista</span></div>
        <ListPicker label="Salvar" onSave={save} />
      </div>

      {d.company && (
        <div className="card">
          <div className="card-t"><span><Building2 size={12} /> Empresa</span></div>
          {companyMatch === undefined && !d.enriching && <Spinner label="Procurando a empresa na base…" />}
          {companyMatch === null && <div className="muted small">"{d.company}" não foi achada na base da Receita pelo nome. Tente pela aba Buscar.</div>}
          {companyMatch && (
            <div className="item" onClick={() => setOpenKey(companyMatch.id)}>
              <div className="avatar">{initials(nice(companyMatch.trade_name || companyMatch.legal_name))}</div>
              <div className="grow">
                <div className="ellipsis" style={{ fontWeight: 500 }}>{nice(companyMatch.trade_name || companyMatch.legal_name)}</div>
                <div className="muted small">Ver dados, pessoas e tecnologias</div>
              </div>
              <ChevronRight size={14} className="muted" />
            </div>
          )}
        </div>
      )}

      <a className="small" href={d.linkedinUrl} target="_blank" rel="noreferrer" style={{ alignSelf: "center" }}><Link2 size={11} style={{ verticalAlign: -1 }} /> Abrir o perfil</a>
    </div>
  );
}
