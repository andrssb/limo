import React, { useState } from "react";
import { Search, Loader2, Building2 } from "lucide-react";
import { apiFetch, type Company } from "../../lib/api.js";
import { CompanyList } from "../components/CompanyList.js";
import { CompanyPanel } from "../components/CompanyPanel.js";

const UFS = ["AC","AL","AM","AP","BA","CE","DF","ES","GO","MA","MG","MS","MT","PA","PB","PE","PI","PR","RJ","RN","RO","RR","RS","SC","SE","SP","TO"];

// Aba "Buscar empresa": nome fantasia, razão social ou CNPJ, na base da Receita.
export function SearchView() {
  const [q, setQ] = useState("");
  const [uf, setUf] = useState("");
  const [results, setResults] = useState<Company[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openKey, setOpenKey] = useState<string | null>(null);

  async function run(e?: React.FormEvent) {
    e?.preventDefault();
    if (q.trim().length < 2) return;
    setLoading(true); setError(null); setOpenKey(null);
    try {
      const p = new URLSearchParams({ q: q.trim(), limit: "30" });
      if (uf) p.set("state", uf);
      const r = await apiFetch<{ companies: Company[] }>(`/discovery/search-name?${p}`);
      setResults(r.companies);
    } catch (err) {
      setResults(null); setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  if (openKey) return <CompanyPanel companyKey={openKey} onBack={() => setOpenKey(null)} />;

  return (
    <div className="col" style={{ gap: 10 }}>
      <form className="card col" style={{ gap: 8 }} onSubmit={run}>
        <div className="card-t" style={{ marginBottom: 0 }}><span><Search size={12} /> Buscar empresa</span></div>
        <input className="input" autoFocus placeholder="Nome da empresa ou CNPJ" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="row">
          <select className="input" style={{ width: 120 }} value={uf} onChange={(e) => setUf(e.target.value)}>
            <option value="">Todo o Brasil</option>
            {UFS.map((u) => <option key={u} value={u}>{u}</option>)}
          </select>
          <button className="btn primary grow" disabled={loading || q.trim().length < 2}>
            {loading ? <Loader2 size={13} className="spin" /> : <Search size={13} />} Buscar
          </button>
        </div>
      </form>

      {error && <div className="err">{error}</div>}

      {results && results.length === 0 && (
        <div className="empty">
          <div className="icon"><Building2 size={26} /></div>
          Nenhuma empresa ativa com esse nome. Tente o nome fantasia, uma parte do nome ou o CNPJ.
        </div>
      )}
      {results && results.length > 0 && (
        <div className="card" style={{ padding: 6 }}>
          <div className="card-t" style={{ padding: "4px 6px 0" }}><span>{results.length} empresa{results.length !== 1 ? "s" : ""}</span></div>
          <CompanyList companies={results} onPick={(c) => setOpenKey(c.id)} />
        </div>
      )}
    </div>
  );
}
