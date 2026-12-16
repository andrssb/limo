import React, { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { useStore } from "../../store.js";
import { API_BASE } from "../../lib/api.js";
import { track } from "../../lib/telemetry.js";

export function LoginView() {
  const { setAuth } = useStore();
  const [email, setEmail]       = useState("");
  const [password, setPassword] = useState("");
  const [error, setError]       = useState("");
  const [loading, setLoading]   = useState(false);

  useEffect(() => { track("login_view"); }, []);

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setError(""); setLoading(true);
    try {
      const res  = await fetch(`${API_BASE}/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password }) });
      const data = await res.json();
      track("login_attempt", res.ok);
      if (!res.ok) throw new Error(data.message ?? "E-mail ou senha incorretos");
      await chrome.storage.local.set({ user: data.user, refreshToken: data.tokens.refreshToken });
      setAuth(data.tokens.accessToken, data.user);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div style={{ minHeight: "100vh", display: "flex", flexDirection: "column", justifyContent: "center", padding: 24, gap: 18 }}>
      <div style={{ textAlign: "center" }}>
        <img src={chrome.runtime.getURL("logo_oficial.png")} alt="Limo" style={{ width: 120, height: "auto" }} />
        <div className="sub" style={{ marginTop: 10 }}>
          Veja quem é a empresa de qualquer site, as pessoas com cargo e as tecnologias, e salve direto nas suas listas.
        </div>
      </div>

      <form className="card col" style={{ gap: 8 }} onSubmit={handleLogin}>
        <div className="card-t" style={{ marginBottom: 2 }}><span>Entrar no Limo</span></div>
        <input className="input" type="email" placeholder="E-mail" value={email} onChange={(e) => setEmail(e.target.value)} required />
        <input className="input" type="password" placeholder="Senha" value={password} onChange={(e) => setPassword(e.target.value)} required />
        {error && <div className="err">{error}</div>}
        <button className="btn primary block" type="submit" disabled={loading}>
          {loading ? <><Loader2 size={13} className="spin" /> Entrando…</> : "Entrar"}
        </button>
      </form>

      <div className="small muted" style={{ textAlign: "center" }}>
        Acesso para clientes do Limo. Ainda não tem? Peça o convite ao seu gestor: ele chega por e-mail.
      </div>
    </div>
  );
}
