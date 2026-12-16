import React, { useEffect, useState } from "react";
import { Mail, Link2, Copy, Check, Send, Trash2, Loader2 } from "lucide-react";
import { apiFetch, cachedGet } from "../lib/api";

interface Invite {
  id: string;
  code: string;
  link: string;
  email: string | null;
  role: string;
  uses: number;
  maxUses: number | null;
  expiresAt: string;
  createdAt: string;
  emailSentAt: string | null;
}

interface EmailResult { sent: boolean; provider: string | null; error?: string }

const ROLE_LABEL: Record<string, string> = { sdr: "SDR", bdr: "BDR", manager: "Gestor", admin: "Administrador" };

export function InvitesPage() {
  const [invites, setInvites] = useState<Invite[]>([]);
  const [loading, setLoading] = useState(true);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("bdr");
  const [days, setDays] = useState("7");
  const [busy, setBusy] = useState<"" | "email" | "link">("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [sending, setSending] = useState<string | null>(null);

  async function load() {
    try {
      const res = await cachedGet<{ invites: Invite[] }>("/teams/invites", 0);
      setInvites(res.invites);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(); }, []);

  async function create(kind: "email" | "link") {
    setBusy(kind); setMsg(null);
    try {
      const body: Record<string, unknown> = { role, expiresInDays: Number(days) || 7 };
      if (kind === "email") body.email = email.trim(); else body.maxUses = 1;
      const res = await apiFetch<{ invite: Invite; email: EmailResult | null }>("/teams/invites", {
        method: "POST", body: JSON.stringify(body),
      });
      if (kind === "email") {
        setMsg(res.email?.sent
          ? { ok: true, text: `Convite enviado para ${email.trim()}.` }
          : { ok: false, text: `Convite criado, mas o e-mail não saiu (${res.email?.error ?? "erro"}). Copie o link na lista abaixo e mande pelo WhatsApp.` });
        if (res.email?.sent) setEmail("");
      } else {
        await navigator.clipboard.writeText(res.invite.link).catch(() => {});
        setMsg({ ok: true, text: "Link criado e copiado. Cole no WhatsApp ou onde quiser." });
      }
      await load();
    } catch (err) {
      setMsg({ ok: false, text: (err as Error).message });
    } finally {
      setBusy("");
    }
  }

  async function resend(inv: Invite) {
    setSending(inv.code); setMsg(null);
    try {
      const r = await apiFetch<{ email: EmailResult }>(`/teams/invites/${inv.code}/send`, { method: "POST" });
      setMsg(r.email.sent ? { ok: true, text: `E-mail reenviado para ${inv.email}.` } : { ok: false, text: `O e-mail não saiu: ${r.email.error}` });
      await load();
    } catch (err) {
      setMsg({ ok: false, text: (err as Error).message });
    } finally {
      setSending(null);
    }
  }

  async function revoke(code: string) {
    if (!confirm("Cancelar este convite? O link deixa de funcionar.")) return;
    await apiFetch(`/teams/invites/${code}`, { method: "DELETE" });
    setInvites((inv) => inv.filter((i) => i.code !== code));
  }

  function copy(inv: Invite) {
    navigator.clipboard.writeText(inv.link);
    setCopied(inv.code);
    setTimeout(() => setCopied(null), 2000);
  }

  function daysLeft(expiresAt: string) {
    const d = Math.ceil((new Date(expiresAt).getTime() - Date.now()) / 86400000);
    return d <= 1 ? "expira hoje" : `${d} dias`;
  }

  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());

  return (
    <>
      <div className="topbar">
        <div>
          <div className="page-title">Convites</div>
          <div className="page-subtitle">Chame pessoas para o seu time por e-mail ou por link</div>
        </div>
      </div>

      <div className="content">
        <div className="grid-2" style={{ marginBottom: 20 }}>
          <div className="card">
            <div className="card-title">Novo convite</div>
            <div className="form-group">
              <label className="form-label">E-mail da pessoa</label>
              <input className="form-input" type="email" placeholder="nome@empresa.com.br" value={email} onChange={(e) => setEmail(e.target.value)} />
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
              <div className="form-group">
                <label className="form-label">Papel no time</label>
                <select className="form-input" value={role} onChange={(e) => setRole(e.target.value)}>
                  <option value="bdr">BDR</option>
                  <option value="sdr">SDR</option>
                  <option value="manager">Gestor</option>
                </select>
              </div>
              <div className="form-group">
                <label className="form-label">Vale por (dias)</label>
                <input className="form-input" type="number" min={1} max={30} value={days} onChange={(e) => setDays(e.target.value)} />
              </div>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <button className="btn btn-primary" style={{ flex: 1, justifyContent: "center" }} disabled={!!busy || !emailOk} onClick={() => create("email")}>
                {busy === "email" ? <Loader2 size={14} className="spin" /> : <Send size={14} />} Enviar convite por e-mail
              </button>
              <button className="btn btn-secondary" style={{ justifyContent: "center" }} disabled={!!busy} onClick={() => create("link")} title="Cria um link que você manda por onde quiser">
                {busy === "link" ? <Loader2 size={14} className="spin" /> : <Link2 size={14} />} Só o link
              </button>
            </div>
            {msg && <p style={{ marginTop: 10, fontSize: 13, color: msg.ok ? "var(--green-dim)" : "var(--red)" }}>{msg.text}</p>}
          </div>

          <div className="card">
            <div className="card-title">Como funciona</div>
            <ol style={{ paddingLeft: 18, fontSize: 13, color: "var(--text-secondary)", lineHeight: 1.9, margin: 0 }}>
              <li><b>Por e-mail:</b> a pessoa recebe um convite com o botão <i>Aceitar convite</i>. Só esse e-mail consegue usar.</li>
              <li><b>Só o link:</b> o link é copiado e você manda pelo WhatsApp. Vale para uma pessoa.</li>
              <li>Ela abre o link, escolhe a senha e já entra no painel, no seu time, com o papel escolhido.</li>
              <li>Na extensão do Chrome, ela entra com o mesmo e-mail e senha.</li>
            </ol>
          </div>
        </div>

        <div className="card">
          <div className="card-title">Convites em aberto ({invites.length})</div>
          {loading ? (
            <div className="loading">Carregando...</div>
          ) : invites.length === 0 ? (
            <div className="empty">Nenhum convite em aberto.</div>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Para</th>
                    <th>Papel</th>
                    <th>Situação</th>
                    <th>Vale por</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {invites.map((inv) => {
                    const used = inv.maxUses !== null && inv.uses >= inv.maxUses;
                    return (
                      <tr key={inv.id}>
                        <td>
                          {inv.email
                            ? <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><Mail size={13} style={{ color: "var(--text-muted)" }} /> {inv.email}</span>
                            : <span style={{ display: "inline-flex", alignItems: "center", gap: 6, color: "var(--text-muted)" }}><Link2 size={13} /> Link</span>}
                        </td>
                        <td>{ROLE_LABEL[inv.role] ?? inv.role}</td>
                        <td style={{ fontSize: 12.5 }}>
                          {used ? <span style={{ color: "var(--green-dim)" }}>Aceito</span>
                            : inv.email ? (inv.emailSentAt ? <span>E-mail enviado</span> : <span style={{ color: "var(--yellow)" }}>E-mail não enviado</span>)
                            : <span>Aguardando</span>}
                          {inv.maxUses === null && <span style={{ color: "var(--text-muted)" }}> · {inv.uses} uso(s)</span>}
                        </td>
                        <td><span style={{ fontSize: 12, color: "var(--text-muted)" }}>{daysLeft(inv.expiresAt)}</span></td>
                        <td style={{ textAlign: "right" }}>
                          <div style={{ display: "flex", gap: 6, justifyContent: "flex-end" }}>
                            {!used && (
                              <button className="btn btn-ghost btn-sm" onClick={() => copy(inv)} title={inv.link}>
                                {copied === inv.code ? <><Check size={13} /> Copiado</> : <><Copy size={13} /> Copiar link</>}
                              </button>
                            )}
                            {!used && inv.email && (
                              <button className="btn btn-ghost btn-sm" disabled={sending === inv.code} onClick={() => resend(inv)}>
                                {sending === inv.code ? <Loader2 size={13} className="spin" /> : <Send size={13} />} Reenviar
                              </button>
                            )}
                            <button className="btn btn-ghost btn-sm" onClick={() => revoke(inv.code)} title="Cancelar convite">
                              <Trash2 size={13} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
