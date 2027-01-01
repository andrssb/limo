import React, { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { apiFetch, cachedGet } from "../lib/api";
import { Search, Loader2, Users, MapPin, TrendingUp, Building2, Save, ChevronRight, Sparkles } from "lucide-react";

const UF_OPTIONS = [
  "AC","AL","AM","AP","BA","CE","DF","ES","GO","MA","MG","MS","MT",
  "PA","PB","PE","PI","PR","RJ","RN","RO","RR","RS","SC","SE","SP","TO",
];

const EMPLOYEE_OPTIONS = [
  { value: "",        label: "Qualquer porte" },
  { value: "1-10",    label: "1 – 10 funcionários" },
  { value: "11-50",   label: "11 – 50 funcionários" },
  { value: "51-100",  label: "51 – 100 funcionários" },
  { value: "101-200", label: "101 – 200 funcionários" },
  { value: "201-500", label: "201 – 500 funcionários" },
  { value: "501-1000",label: "501 – 1.000 funcionários" },
  { value: "1000+",   label: "Acima de 1.000 funcionários" },
];

interface Company {
  id?:                  string;
  cnpj:                 string | null;
  legal_name:           string;
  trade_name:           string | null;
  state:                string | null;
  city:                 string | null;
  website:              string | null;
  website_type:         string;
  employee_count:       number | null;
  employee_count_range: string | null;
  employee_count_type:  string;
  employee_confidence:  number;
  revenue:              number | null;
  revenue_range:        string | null;
  revenue_type:         string;
  revenue_confidence:   number;
  confidence:           Record<string, number>;
  sources:              Record<string, string>;
  sector?:              string | null;
}

interface AiPlan {
  summary:  string;
  warnings: string[];
  groups:   { name: string; reason: string; cnaes: { code: string; description: string }[] }[];
  filters: {
    states: string[]; cities: string[]; sizes: string[];
    capitalMin: number | null; capitalMax: number | null;
    openedFrom: string | null; openedTo: string | null;
    requirePhone: boolean; requireEmail: boolean; limit: number;
  };
}

const SIZE_LABEL: Record<string, string> = {
  micro: "até 10 funcionários", pequena: "11 a 50 funcionários", media_grande: "acima de 50 funcionários",
};

const AI_EXAMPLES = [
  "Sou de uma transportadora de carga aérea. Quero empresas de Minas Gerais que fabricam ou distribuem produtos caros, compactos e frágeis, como equipamento médico e eletrônicos. Nada de carga pesada.",
  "Vendo sistema de agendamento. Quero 200 clínicas de fisioterapia e odontologia em Belo Horizonte e Contagem, com telefone.",
];

// Filtros que a IA entendeu, em português, para a pessoa conferir.
function describeFilters(f: AiPlan["filters"]): string[] {
  const brl = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });
  const day = (d: string) => d.split("-").reverse().join("/");
  return [
    f.cities.length ? f.cities.join(", ") : "",
    f.states.length ? f.states.join(", ") : "Brasil todo",
    f.sizes.length ? f.sizes.map((s) => SIZE_LABEL[s] ?? s).join(" ou ") : "Qualquer porte",
    f.capitalMin != null ? `Capital a partir de ${brl(f.capitalMin)}` : "",
    f.capitalMax != null ? `Capital até ${brl(f.capitalMax)}` : "",
    f.openedFrom ? `Abertas desde ${day(f.openedFrom)}` : "",
    f.openedTo ? `Abertas até ${day(f.openedTo)}` : "",
    f.requirePhone ? "Com telefone" : "",
    f.requireEmail ? "Com e-mail" : "",
    `Até ${f.limit} empresas`,
  ].filter(Boolean);
}

function ConfidenceBadge({ value }: { value: number }) {
  const color = value >= 80 ? "#16a34a" : value >= 50 ? "#d97706" : "#9ca3af";
  const bg    = value >= 80 ? "rgba(22,163,74,0.1)" : value >= 50 ? "rgba(217,119,6,0.1)" : "rgba(156,163,175,0.1)";
  return (
    <span style={{ fontSize: 9, color, background: bg, padding: "1px 5px", borderRadius: 3, fontWeight: 600, marginLeft: 4 }}>
      {value}%
    </span>
  );
}

const fichaUrl = (c: Company) => `/discovery/company/${c.id || String(c.cnpj).replace(/\D/g, "")}`;

export function DiscoveryPage() {
  const navigate = useNavigate();
  const [sector, setSector]       = useState("");
  const [state, setState]         = useState("");
  const [employeeRange, setRange] = useState("");
  const [results, setResults]     = useState<Company[]>([]);
  const [loading, setLoading]     = useState(false);
  const [searched, setSearched]   = useState(false);
  const [total, setTotal]         = useState(0);
  const [displayCount, setDisplayCount] = useState(50);
  const [nameQuery, setNameQuery] = useState("");
  const [onlyWithSite, setOnlyWithSite] = useState(false);
  const [sectors, setSectors] = useState<string[]>([]);
  const [searchError, setSearchError] = useState("");
  const [mode, setMode] = useState<"sector" | "name" | "ai">("sector");

  // Lista com IA
  const [aiText, setAiText] = useState("");
  const [aiPlan, setAiPlan] = useState<AiPlan | null>(null);
  const [aiOff, setAiOff]   = useState<number[]>([]);   // grupos desligados pela pessoa
  const [aiStep, setAiStep] = useState<"" | "plan" | "search">("");

  // Save-to-list state
  const [lists, setLists] = useState<any[]>([]);
  const [selectedListId, setSelectedListId] = useState("");
  const [newListName, setNewListName] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState("");

  async function loadLists() {
    try {
      const res = await cachedGet<{ lists: any[] }>("/lists");
      setLists(res.lists);
    } catch { /* ignore */ }
  }

  useEffect(() => {
    loadLists();
    cachedGet<{ sectors: string[] }>("/discovery/sectors").then((r) => setSectors(r.sectors)).catch(() => {});
  }, []);

  async function saveToList() {
    setSaving(true);
    setSaveMsg("");
    try {
      let listId = selectedListId;
      if (listId === "__new__") {
        const created = await apiFetch<{ list: { id: string } }>("/lists", {
          method: "POST",
          body: JSON.stringify({ name: newListName.trim() }),
        });
        listId = created.list.id;
      }
      const res = await apiFetch<{ added: number; requested: number }>("/discovery/save-to-list", {
        method: "POST",
        body: JSON.stringify({ listId, companies: results }),
      });
      const dupes = res.requested - res.added;
      setSaveMsg(`${res.added} empresa(s) salva(s)${dupes > 0 ? ` — ${dupes} já estavam na lista` : ""}`);
      await loadLists();
      if (selectedListId === "__new__") { setNewListName(""); setSelectedListId(listId); }
    } catch (e: any) {
      setSaveMsg(`Erro: ${e?.message ?? "falha ao salvar"}`);
    } finally {
      setSaving(false);
    }
  }

  async function search(e?: React.FormEvent) {
    e?.preventDefault();
    if (!sector.trim()) return;
    setMode("sector");
    setLoading(true);
    setSearched(true);
    setDisplayCount(50);
    setSaveMsg("");
    setSearchError("");
    try {
      const res = await apiFetch<{ companies: Company[]; total: number }>("/discovery/search", {
        method: "POST",
        body: JSON.stringify({
          sector,
          state:         state         || undefined,
          employeeRange: employeeRange || undefined,
          onlyWithSite:  onlyWithSite  || undefined,
          limit: 1000,
        }),
      });
      setResults(res.companies);
      setTotal(res.total);
    } catch (err: any) {
      setResults([]); setTotal(0);
      setSearchError(err?.message ?? "Erro na busca");
    } finally {
      setLoading(false);
    }
  }

  async function searchByName(e?: React.FormEvent) {
    e?.preventDefault();
    const q = nameQuery.trim();
    if (q.length < 2) return;
    setMode("name");
    setLoading(true);
    setSearched(true);
    setDisplayCount(50);
    setSaveMsg("");
    setSearchError("");
    try {
      const params = new URLSearchParams({ q, limit: "100" });
      if (state) params.set("state", state);
      const res = await apiFetch<{ companies: Company[]; total: number }>(`/discovery/search-name?${params}`);
      setResults(res.companies);
      setTotal(res.total);
    } catch (err: any) {
      setResults([]); setTotal(0);
      setSearchError(err?.message ?? "Erro na busca");
    } finally {
      setLoading(false);
    }
  }

  async function runAiSearch(plan: AiPlan, off: number[]) {
    setAiStep("search");
    const groups = plan.groups
      .filter((_, i) => !off.includes(i))
      .map((g) => ({ name: g.name, cnaes: g.cnaes.map((c) => c.code) }));
    const res = await apiFetch<{ companies: Company[]; total: number }>("/discovery/ai-search", {
      method: "POST",
      body: JSON.stringify({ ...plan.filters, groups }),
    });
    setResults(res.companies);
    setTotal(res.total);
  }

  // Com `off`, refaz só a busca (grupos ligados e desligados), sem chamar a IA de novo.
  async function searchWithAi(off?: number[]) {
    setMode("ai");
    setLoading(true);
    setSearched(true);
    setDisplayCount(50);
    setSaveMsg("");
    setSearchError("");
    try {
      if (off && aiPlan) {
        setAiOff(off);
        await runAiSearch(aiPlan, off);
        return;
      }
      setAiPlan(null);
      setAiOff([]);
      setResults([]); setTotal(0);
      setAiStep("plan");
      const { plan } = await apiFetch<{ plan: AiPlan }>("/discovery/ai-plan", {
        method: "POST",
        body: JSON.stringify({ description: aiText.trim() }),
      });
      setAiPlan(plan);
      if (plan.groups.length === 0) {
        setSearchError("Não deu para montar a lista com essa descrição. Conte que tipo de empresa você procura, ou o que você vende e para quem.");
        return;
      }
      await runAiSearch(plan, []);
    } catch (err: any) {
      setResults([]); setTotal(0);
      setSearchError(err?.message ?? "Erro na busca");
    } finally {
      setLoading(false);
      setAiStep("");
    }
  }

  const displayName = (c: Company) => c.trade_name || c.legal_name;

  return (
    <>
      <div className="topbar">
        <div>
          <div className="page-title">Descobrir Empresas</div>
          <div className="page-subtitle">Descreva a lista que você quer, ache uma empresa pelo nome ou busque por setor</div>
        </div>
      </div>

      <div className="content" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <div className="card">
          <div className="card-title" style={{ marginBottom: 4, display: "flex", alignItems: "center", gap: 6 }}>
            <Sparkles size={15} style={{ color: "var(--green-dim)" }} /> Montar lista com IA
          </div>
          <div style={{ fontSize: 12, color: "var(--text-muted)", marginBottom: 10 }}>
            Descreva com as suas palavras: o que você vende, que tipo de empresa procura, onde, de que tamanho e o que não quer.
          </div>
          <form onSubmit={(e) => { e.preventDefault(); searchWithAi(); }}>
            <textarea
              className="form-input"
              aria-label="Descrição da lista"
              style={{ width: "100%", height: "auto", minHeight: 92, padding: "10px 12px", resize: "vertical", lineHeight: 1.5 }}
              placeholder={`Ex.: ${AI_EXAMPLES[0]}`}
              value={aiText}
              maxLength={3000}
              onChange={(e) => setAiText(e.target.value)}
            />
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, marginTop: 8, flexWrap: "wrap" }}>
              <div style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12, color: "var(--text-muted)" }}>
                Exemplos:
                {AI_EXAMPLES.map((ex, i) => (
                  <button key={i} type="button" className="btn btn-secondary btn-sm" title={ex} onClick={() => setAiText(ex)}>
                    {i === 0 ? "Carga aérea" : "Clínicas em BH"}
                  </button>
                ))}
              </div>
              <button className="btn btn-primary" type="submit" disabled={loading || aiText.trim().length < 10}>
                {aiStep === "plan" ? <><Loader2 size={14} className="spin" /> Entendendo o pedido...</>
                  : aiStep === "search" ? <><Loader2 size={14} className="spin" /> Buscando empresas...</>
                  : <><Sparkles size={14} /> Gerar lista</>}
              </button>
            </div>
          </form>

          {mode === "ai" && aiPlan && (
            <div style={{ marginTop: 14, paddingTop: 14, borderTop: "1px solid var(--border)", display: "flex", flexDirection: "column", gap: 10 }}>
              {aiPlan.summary && <div style={{ fontSize: 13 }}><b>O que a IA entendeu:</b> {aiPlan.summary}</div>}
              {aiPlan.groups.length > 0 && (
                <>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    {describeFilters(aiPlan.filters).map((f) => (
                      <span key={f} style={{ fontSize: 11.5, padding: "3px 8px", borderRadius: 4, border: "1px solid var(--border)", color: "var(--text-secondary)" }}>{f}</span>
                    ))}
                  </div>
                  <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                    Desmarque um grupo que não combina e a lista se atualiza. Para mudar região ou porte, ajuste a descrição e gere de novo.
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    {aiPlan.groups.map((g, i) => {
                      const on = !aiOff.includes(i);
                      const lastOn = on && aiOff.length === aiPlan.groups.length - 1;
                      return (
                        <label key={i} style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: 12.5, opacity: on ? 1 : 0.55, cursor: "pointer" }}>
                          <input
                            type="checkbox"
                            checked={on}
                            disabled={loading || lastOn}
                            style={{ marginTop: 2 }}
                            onChange={() => searchWithAi(on ? [...aiOff, i] : aiOff.filter((x) => x !== i))}
                          />
                          <span title={g.cnaes.map((c) => c.description).join("\n")}>
                            <b>{g.name}</b>
                            {g.reason && <span style={{ color: "var(--text-muted)" }}>: {g.reason}</span>}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </>
              )}
              {!loading && total > 0 && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  style={{ alignSelf: "flex-start" }}
                  onClick={() => document.getElementById("discovery-results")?.scrollIntoView({ behavior: "smooth" })}
                >
                  Ver {total === 1 ? "a empresa encontrada" : `as ${total} empresas`} <ChevronRight size={12} />
                </button>
              )}
              {aiPlan.warnings.length > 0 && (
                <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                  <b>Vale saber</b>
                  <ul style={{ margin: "4px 0 0", paddingLeft: 18 }}>
                    {aiPlan.warnings.map((w, i) => <li key={i}>{w}</li>)}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="card">
          <form onSubmit={searchByName} style={{ display: "flex", gap: 10, alignItems: "end" }}>
            <div style={{ flex: 1 }}>
              <div className="form-label">Nome da empresa ou CNPJ</div>
              <input
                className="form-input"
                placeholder="Nome fantasia, razão social ou CNPJ"
                value={nameQuery}
                onChange={(e) => setNameQuery(e.target.value)}
              />
            </div>
            <button className="btn btn-primary" type="submit" disabled={loading || nameQuery.trim().length < 2}>
              {loading && mode === "name" ? <><Loader2 size={14} className="spin" /> Buscando...</> : <><Search size={14} /> Buscar pelo nome</>}
            </button>
          </form>
          <div style={{ fontSize: 11.5, color: "var(--text-muted)", marginTop: 6 }}>
            Busca nome fantasia e razão social das empresas ativas da Receita, com matriz e filiais (sem MEI). O filtro de estado abaixo também vale aqui.
          </div>
        </div>

        <div className="card">
          <div className="card-title" style={{ marginBottom: 10 }}>Montar lista por setor</div>
          <form onSubmit={search} style={{ display: "grid", gridTemplateColumns: "2fr 1fr 1fr", gap: 10, alignItems: "end" }}>
            <div>
              <div className="form-label">Setor *</div>
              <input
                className="form-input"
                placeholder="Ex: logística, tecnologia, saúde, transportadora, software..."
                value={sector}
                onChange={(e) => setSector(e.target.value)}
                list="discovery-sectors"
                required
              />
              <datalist id="discovery-sectors">
                {sectors.map((s) => <option key={s} value={s} />)}
              </datalist>
            </div>
            <div>
              <div className="form-label">Estado</div>
              <select className="form-input" value={state} onChange={(e) => setState(e.target.value)}>
                <option value="">Todos os estados</option>
                {UF_OPTIONS.map((u) => <option key={u} value={u}>{u}</option>)}
              </select>
            </div>
            <div>
              <div className="form-label">Nº de funcionários</div>
              <select className="form-input" value={employeeRange} onChange={(e) => setRange(e.target.value)}>
                {EMPLOYEE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </div>
            <label style={{ gridColumn: "span 3", display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, color: "var(--text-secondary, var(--text-muted))", cursor: "pointer" }}>
              <input type="checkbox" checked={onlyWithSite} onChange={(e) => setOnlyWithSite(e.target.checked)} />
              Só empresas com site encontrado (mais lento e traz menos empresas; confere as primeiras 200)
            </label>
            <button
              className="btn btn-primary"
              type="submit"
              disabled={loading || !sector.trim()}
              style={{ gridColumn: "span 3" }}
            >
              {loading && mode === "sector"
                ? <><Loader2 size={14} className="spin" /> Buscando...</>
                : <><Search size={14} /> Buscar empresas</>}
            </button>
          </form>
        </div>

        {searched && !loading && (
          <div className="card" id="discovery-results">
            {results.length === 0 ? (
              <div className="empty">
                {searchError || (mode === "name"
                  ? "Nenhuma empresa ativa com esse nome. Tente o nome fantasia, só uma parte do nome ou o CNPJ."
                  : mode === "ai"
                  ? "Nenhuma empresa da base atende a esses critérios. Tente ampliar a região, o porte ou a descrição."
                  : "Nenhuma empresa encontrada. Tente outro setor ou tire o filtro de estado/porte.")}
              </div>
            ) : (
              <>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
                  <div style={{ fontSize: 13, color: "var(--text-muted)" }}>
                    Mostrando {Math.min(displayCount, total)} de {total} empresa{total !== 1 ? "s" : ""}
                  </div>
                  {results.length > 0 && (
                    <div style={{ fontSize: 11, color: "#16a34a", background: "rgba(22,163,74,0.1)", padding: "3px 8px", borderRadius: 4 }}>
                      Fonte: Base de dados Limo
                    </div>
                  )}
                </div>

                {/* Save to list bar */}
                <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 12, flexWrap: "wrap", padding: "10px 12px", background: "var(--bg-surface)", borderRadius: 8, border: "1px solid var(--border)" }}>
                  <Save size={14} style={{ color: "var(--text-muted)" }} />
                  <span style={{ fontSize: 12, color: "var(--text-muted)" }}>Salvar {total} empresa{total !== 1 ? "s" : ""} em:</span>
                  <select
                    className="form-input"
                    style={{ width: "auto", flex: "0 1 240px" }}
                    value={selectedListId}
                    onChange={(e) => setSelectedListId(e.target.value)}
                  >
                    <option value="">Selecione uma lista…</option>
                    {lists.map((l) => (
                      <option key={l.id} value={l.id}>{l.name} ({l.companyCount ?? 0} empresas)</option>
                    ))}
                    <option value="__new__">+ Nova lista…</option>
                  </select>
                  {selectedListId === "__new__" && (
                    <input
                      className="form-input"
                      style={{ width: "auto", flex: "0 1 200px" }}
                      placeholder="Nome da nova lista"
                      value={newListName}
                      onChange={(e) => setNewListName(e.target.value)}
                    />
                  )}
                  <button
                    className="btn btn-primary btn-sm"
                    onClick={saveToList}
                    disabled={saving || !selectedListId || (selectedListId === "__new__" && !newListName.trim())}
                  >
                    {saving ? <><Loader2 size={13} className="spin" /> Salvando…</> : "Salvar na lista"}
                  </button>
                  {saveMsg && <span style={{ fontSize: 12, color: saveMsg.startsWith("Erro") ? "var(--red)" : "var(--green)" }}>{saveMsg}</span>}
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10, padding: "9px 12px", borderRadius: 8, background: "rgba(22,163,74,0.08)", border: "1px solid rgba(22,163,74,0.25)", fontSize: 12.5 }}>
                  <Users size={14} style={{ color: "var(--green-dim)", flexShrink: 0 }} />
                  <span>Clique numa empresa para abrir a ficha: dados da Receita, sócios e as <b>pessoas com cargo</b> que trabalham lá.</span>
                </div>

                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {results.slice(0, displayCount).map((c, i) => (
                    <div
                      key={i}
                      className={(c.id || c.cnpj) ? "discovery-card discovery-card-link" : "discovery-card"}
                      onClick={(e) => {
                        // Clique em qualquer parte do card abre a ficha (menos em links e botões internos).
                        if (!(c.id || c.cnpj) || (e.target as HTMLElement).closest("a,button")) return;
                        navigate(fichaUrl(c));
                      }}
                    >
                      {/* Header row */}
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontWeight: 600, fontSize: 13, color: "var(--text-primary)" }}>
                            {(c.id || c.cnpj) ? (
                              <Link to={fichaUrl(c)} className="company-link" title="Abrir a ficha da empresa">
                                {displayName(c)}
                              </Link>
                            ) : displayName(c)}
                          </div>
                          {c.trade_name && c.legal_name !== c.trade_name && (
                            <div style={{ fontSize: 10, color: "var(--text-muted)", marginTop: 1 }}>{c.legal_name}</div>
                          )}
                        </div>
                        {/* Location + CNPJ */}
                        <div style={{ display: "flex", gap: 12, flexShrink: 0, alignItems: "center" }}>
                          {(c.city || c.state) && (
                            <div style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 11, color: "var(--text-muted)" }}>
                              <MapPin size={11} />
                              {[c.city, c.state].filter(Boolean).join(", ")}
                              <ConfidenceBadge value={c.confidence?.city ?? 0} />
                            </div>
                          )}
                          {(c.id || c.cnpj) && (
                            <Link to={fichaUrl(c)} className="btn btn-secondary btn-sm" style={{ whiteSpace: "nowrap" }}>
                              <Users size={12} /> Ver pessoas e cargos <ChevronRight size={12} />
                            </Link>
                          )}
                        </div>
                      </div>

                      {/* Data row */}
                      <div style={{ display: "flex", gap: 20, marginTop: 8, flexWrap: "wrap" }}>
                        {mode === "ai" && c.sector && (
                          <span style={{ fontSize: 11, color: "var(--green-dim)", background: "var(--green-bg)", padding: "1px 6px", borderRadius: 3 }}>{c.sector}</span>
                        )}

                        {/* Employees */}
                        <div style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 11 }}>
                          <Users size={11} style={{ color: "var(--text-muted)" }} />
                          <span style={{ color: "var(--text-muted)" }}>
                            {c.employee_count ?? c.employee_count_range ?? "—"}
                          </span>
                          <ConfidenceBadge value={c.employee_confidence} />
                        </div>

                        {/* Revenue */}
                        {c.revenue_range && (
                          <div style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 11 }}>
                            <TrendingUp size={11} style={{ color: "var(--text-muted)" }} />
                            <span style={{ color: "var(--text-muted)" }}>{c.revenue_range}</span>
                            <ConfidenceBadge value={c.revenue_confidence} />
                          </div>
                        )}

                        {/* CNPJ */}
                        {c.cnpj && (
                          <div style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 11 }}>
                            <Building2 size={11} style={{ color: "var(--text-muted)" }} />
                            <span style={{ color: "var(--text-muted)", fontFamily: "monospace" }}>{c.cnpj}</span>
                            <ConfidenceBadge value={c.confidence?.cnpj ?? 0} />
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>

                {displayCount < total && (
                  <button
                    className="btn btn-secondary"
                    onClick={() => setDisplayCount((n) => n + 50)}
                    style={{ marginTop: 12, width: "100%" }}
                  >
                    Carregar mais ({Math.min(50, total - displayCount)} de {total - displayCount} restantes)
                  </button>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </>
  );
}
