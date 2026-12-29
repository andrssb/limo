import React, { useEffect, useState } from "react";
import { useNavigate, useParams, Link } from "react-router-dom";
import { Loader2, Users } from "lucide-react";
import { apiFetch, setToken, setStoredUser } from "../lib/api";

// Página pública do link de convite: app.limoapp.com.br/convite/CODIGO.
// A pessoa escolhe a senha e já entra no painel, dentro do time e com o papel
// definido no convite.

interface InviteInfo {
  teamName: string;
  inviterName: string | null;
  role: string;
  email: string | null;
  hasAccount: boolean;
  expiresAt: string;
}

const ROLE_LABEL: Record<string, string> = { sdr: "SDR", bdr: "BDR", manager: "Gestor", admin: "Administrador" };

type Tokens = { accessToken: string; refreshToken?: string };

export function AcceptInvitePage() {
  const { code = "" } = useParams<{ code: string }>();
  const navigate = useNavigate();
  const [info, setInfo] = useState<InviteInfo | null>(null);
  const [loadError, setLoadError] = useState("");
  const [mode, setMode] = useState<"create" | "login">("create");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [password2, setPassword2] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    apiFetch<InviteInfo>(`/auth/invite/${encodeURIComponent(code)}`)
      .then((r) => { setInfo(r); if (r.email) setEmail(r.email); })
      .catch((e) => setLoadError(e.message));
  }, [code]);

  function finish(user: any, tokens: Tokens) {
    setToken(tokens.accessToken, tokens.refreshToken);
    setStoredUser(user);
    navigate("/dashboard");
  }

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (password !== password2) { setError("As duas senhas não são iguais."); return; }
    setBusy(true);
    try {
      const r = await apiFetch<{ user: any; tokens: Tokens }>("/auth/accept-invite", {
        method: "POST",
        body: JSON.stringify({ code, name, email, password }),
      });
      finish(r.user, r.tokens);
    } catch (err) {
      const msg = (err as Error).message;
      setError(msg);
      if (/já tem conta/i.test(msg)) setMode("login");
    } finally {
      setBusy(false);
    }
  }

  // Conta que já existe: entra e aplica o convite.
  async function loginAndJoin(e: React.FormEvent) {
    e.preventDefault();
    setError(""); setBusy(true);
    try {
      const login = await apiFetch<{ user: any; tokens: Tokens }>("/auth/login", {
        method: "POST", body: JSON.stringify({ email, password }),
      });
      setToken(login.tokens.accessToken, login.tokens.refreshToken);
      if (!login.user.teamId) {
        await apiFetch("/teams/join", { method: "POST", body: JSON.stringify({ inviteCode: code }) });
        // Token novo, já com o time.
        const fresh = await apiFetch<{ tokens: Tokens }>("/auth/refresh", {
          method: "POST", body: JSON.stringify({ refreshToken: login.tokens.refreshToken }),
        });
        setToken(fresh.tokens.accessToken, fresh.tokens.refreshToken);
        const me = await apiFetch<{ user: any }>("/auth/me");
        finish(me.user, fresh.tokens);
      } else {
        setError("Sua conta já faz parte de um time. Fale com o seu gestor para trocar de time.");
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-page">
      <div className="login-box" style={{ maxWidth: 440 }}>
        <div className="login-logo">
          <img src="/limo-mark.png" alt="" className="login-logo-img" /><span className="login-brand-name">Limo</span>
        </div>

        {!info && !loadError && (
          <div style={{ display: "flex", gap: 8, alignItems: "center", justifyContent: "center", color: "var(--text-muted)", fontSize: 13 }}>
            <Loader2 size={15} className="spin" /> Abrindo o convite…
          </div>
        )}

        {loadError && (
          <div style={{ textAlign: "center" }}>
            <p className="error-msg">{loadError}</p>
            <p style={{ marginTop: 16, fontSize: 13 }}><Link to="/login" style={{ color: "var(--green-dim)" }}>Ir para o login</Link></p>
          </div>
        )}

        {info && (
          <>
            <div style={{ textAlign: "center", marginBottom: 22 }}>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "3px 10px", borderRadius: 999, background: "var(--green-bg)", color: "var(--nav-active-color, var(--green-dim))", fontSize: 12, fontWeight: 600 }}>
                <Users size={12} /> Convite para o time
              </span>
              <h1 style={{ fontSize: 20, fontWeight: 600, margin: "12px 0 6px", color: "var(--text)" }}>
                {(() => {
                  const team = /^time\b/i.test(info.teamName) ? `o ${info.teamName}` : `o time ${info.teamName}`;
                  return info.inviterName ? `${info.inviterName.split(" ")[0]} chamou você para ${team}` : `Você foi convidado para ${team}`;
                })()}
              </h1>
              <p style={{ fontSize: 13.5, color: "var(--text-secondary)", margin: 0 }}>
                Você vai entrar como <strong>{ROLE_LABEL[info.role] ?? info.role}</strong>.
                {mode === "create" ? " Escolha sua senha para criar o acesso." : " Entre com sua senha para aceitar."}
              </p>
            </div>

            {mode === "create" ? (
              <form onSubmit={create}>
                <div className="form-group">
                  <label className="form-label">Seu nome</label>
                  <input className="form-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Nome e sobrenome" required autoFocus />
                </div>
                <div className="form-group">
                  <label className="form-label">E-mail</label>
                  <input className="form-input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required readOnly={Boolean(info.email)} style={info.email ? { background: "var(--bg-surface)" } : undefined} />
                </div>
                <div className="form-group">
                  <label className="form-label">Senha</label>
                  <input className="form-input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Pelo menos 8 caracteres" minLength={8} required />
                </div>
                <div className="form-group">
                  <label className="form-label">Repita a senha</label>
                  <input className="form-input" type="password" value={password2} onChange={(e) => setPassword2(e.target.value)} minLength={8} required />
                </div>
                {error && <p className="error-msg">{error}</p>}
                <button className="btn btn-primary" type="submit" disabled={busy} style={{ width: "100%", justifyContent: "center", marginTop: 8, padding: 11 }}>
                  {busy ? <><Loader2 size={14} className="spin" /> Criando acesso…</> : "Aceitar convite e entrar"}
                </button>
                {!info.email && (
                  <p style={{ textAlign: "center", marginTop: 16, fontSize: 13, color: "var(--text-muted)" }}>
                    Já tem conta no Limo?{" "}
                    <button type="button" onClick={() => { setMode("login"); setError(""); }} style={{ background: "none", border: "none", color: "var(--green-dim)", cursor: "pointer", fontSize: 13, padding: 0 }}>Entrar e aceitar</button>
                  </p>
                )}
              </form>
            ) : (
              <form onSubmit={loginAndJoin}>
                <div className="form-group">
                  <label className="form-label">E-mail</label>
                  <input className="form-input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
                </div>
                <div className="form-group">
                  <label className="form-label">Senha</label>
                  <input className="form-input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoFocus />
                </div>
                {error && <p className="error-msg">{error}</p>}
                <button className="btn btn-primary" type="submit" disabled={busy} style={{ width: "100%", justifyContent: "center", marginTop: 8, padding: 11 }}>
                  {busy ? <><Loader2 size={14} className="spin" /> Entrando…</> : "Entrar e aceitar convite"}
                </button>
                <p style={{ textAlign: "center", marginTop: 16, fontSize: 13, color: "var(--text-muted)" }}>
                  <button type="button" onClick={() => { setMode("create"); setError(""); }} style={{ background: "none", border: "none", color: "var(--green-dim)", cursor: "pointer", fontSize: 13, padding: 0 }}>Voltar e criar acesso</button>
                </p>
              </form>
            )}
          </>
        )}
      </div>
    </div>
  );
}
