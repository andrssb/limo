import React, { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { CheckCircle2, Building2, UserSearch, Mic2 } from "lucide-react";

// Página de destino do Google Ads (/demo). Formulário curto: o lead pede a
// demonstração e o Google conta a conversão no envio. Grava pelo mesmo endpoint
// público do cadastro (POST /signup/survey, outcome "demo"), que já manda o
// alerta por e-mail para o dono.

const API = import.meta.env.VITE_API_URL || "https://api.limoapp.com.br/v1";

// Tag do Google Ads: preencher quando a conta de anúncios existir.
// VITE_GADS_ID = "AW-XXXXXXXXX", VITE_GADS_LABEL = rótulo da conversão.
const GADS_ID    = import.meta.env.VITE_GADS_ID || "";
const GADS_LABEL = import.meta.env.VITE_GADS_LABEL || "";

// WhatsApp do Luís (número de exemplo).
const WHATSAPP_NUMERO = "5500000000000";

declare global {
  interface Window { dataLayer?: unknown[]; gtag?: (...args: unknown[]) => void }
}

// A tag do Google (GTM-TZMG8FL5) já vem do index.html em todas as páginas.
// Aqui só se acrescenta o destino do Ads, quando o AW- estiver configurado.
function loadGtag() {
  if (!GADS_ID) return;
  if (window.gtag) { window.gtag("config", GADS_ID); return; }
  const s = document.createElement("script");
  s.async = true;
  s.src = `https://www.googletagmanager.com/gtag/js?id=${GADS_ID}`;
  document.head.appendChild(s);
  window.dataLayer = window.dataLayer || [];
  window.gtag = function gtag() { window.dataLayer!.push(arguments); };
  window.gtag("js", new Date());
  window.gtag("config", GADS_ID);
}

const TEAM_SIZES = [
  { v: 1,  label: "Só eu" },
  { v: 3,  label: "2 a 5 pessoas" },
  { v: 10, label: "6 a 15 pessoas" },
  { v: 20, label: "Mais de 15" },
];

export default function Demo() {
  const [form, setForm] = useState({ name: "", company: "", phone: "", email: "", team: "" });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const location = useLocation();
  const navigate = useNavigate();
  // /demo/obrigado é a página de destino da conversão no Google Ads: só chega
  // nela quem enviou o formulário.
  const [done, setDone] = useState<{ calendlyUrl?: string } | null>(
    location.pathname.startsWith("/demo/obrigado") ? ((location.state as { calendlyUrl?: string } | null) || {}) : null,
  );

  useEffect(() => { loadGtag(); document.title = "Limo | Demonstração"; }, []);

  // Origem do clique (utm_* e gclid), guardada junto com o lead.
  const origin = useMemo(() => {
    const p = new URLSearchParams(window.location.search);
    const keys = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "gclid"];
    return keys.filter((k) => p.get(k)).map((k) => `${k}=${p.get(k)}`).join("; ").slice(0, 500);
  }, []);

  function digits(s: string) { return s.replace(/\D/g, ""); }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (form.name.trim().length < 2 || !form.company.trim() || !form.email.trim()) {
      setError("Preencha nome, empresa e e-mail.");
      return;
    }
    if (digits(form.phone).length < 10) {
      setError("Informe o WhatsApp com DDD.");
      return;
    }
    const size = Number(form.team) || undefined;
    setLoading(true);
    try {
      const res = await fetch(`${API}/signup/survey`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fullName:    form.name.trim(),
          company:     form.company.trim(),
          email:       form.email.trim(),
          phone:       form.phone.trim(),
          accessType:  size && size > 1 ? "team" : "individual",
          peopleCount: size,
          topFeature:  "demo-google-ads",
          peopleRoles: origin ? `origem: ${origin}` : "origem: pagina /demo",
          outcome:     "demo",
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError("Não foi possível enviar. Confira o e-mail e tente de novo.");
        return;
      }
      // Conversões otimizadas: a tag aplica o hash (SHA-256) antes de enviar.
      // Precisa ser aqui porque o formulário some em /demo/obrigado.
      if (window.gtag) {
        const tel = digits(form.phone);
        window.gtag("set", "user_data", {
          email: form.email.trim().toLowerCase(),
          phone_number: tel.length > 11 ? `+${tel}` : `+55${tel}`,
        });
      }
      // Evento padrão de lead: vira conversão no Google mesmo antes do AW-.
      if (window.gtag) window.gtag("event", "generate_lead", { form: "demo" });
      if (GADS_ID && GADS_LABEL && window.gtag) {
        window.gtag("event", "conversion", { send_to: `${GADS_ID}/${GADS_LABEL}` });
      }
      const result = { calendlyUrl: data.calendlyUrl || undefined };
      setDone(result);
      navigate(`/demo/obrigado${window.location.search}`, { state: result });
      // O page_view de /demo/obrigado sai sozinho: o container acompanha a troca de rota.
    } catch {
      setError("Erro de conexão. Verifique sua internet e tente de novo.");
    } finally {
      setLoading(false);
    }
  }

  const waText = `Oi, acabei de pedir a demonstração do Limo pelo site. Sou ${form.name.trim().split(" ")[0] || ""}, da ${form.company.trim()}.`;
  const waUrl = `https://wa.me/${WHATSAPP_NUMERO}?text=${encodeURIComponent(waText)}`;

  return (
    <div className="demo-page">
      <header className="container demo-top">
        <a href="/"><img src="/logo.png" alt="Limo" style={{ width: 140, height: 56, objectFit: "contain" }} /></a>
      </header>

      <main className="container demo-grid">
        <section className="demo-copy">
          <div className="hero-badge">Demonstração gratuita · 30 minutos</div>
          <h1>Saiba com quem falar antes de pegar o telefone.</h1>
          <p className="demo-sub">
            Na demonstração, montamos ao vivo uma lista de empresas do seu perfil de
            cliente, com quem decide em cada uma e o caminho para chegar nessa pessoa.
            Você sai com a lista, mesmo que não contrate.
          </p>

          <ul className="demo-points">
            <li>
              <Building2 size={20} />
              <div><strong>Empresas do seu perfil</strong><span>Filtre por setor, porte e região e veja só quem faz sentido para o seu time.</span></div>
            </li>
            <li>
              <UserSearch size={20} />
              <div><strong>Quem decide em cada uma</strong><span>Nome, cargo e contato de diretores, gerentes e coordenadores.</span></div>
            </li>
            <li>
              <Mic2 size={20} />
              <div><strong>Coach nas ligações</strong><span>Dicas durante a conversa e análise de cada ligação do seu time.</span></div>
            </li>
          </ul>
        </section>

        <section className="signup-card demo-card">
          {done ? (
            <div className="form-success">
              <div className="form-success-icon"><CheckCircle2 size={28} strokeWidth={2} /></div>
              <h3>Pedido recebido</h3>
              <p>Vamos te chamar no WhatsApp em até 1 dia útil para combinar o melhor horário.</p>
              <div className="demo-after">
                <a className="btn-primary" href={waUrl} target="_blank" rel="noopener noreferrer">Falar agora no WhatsApp</a>
                {done.calendlyUrl && (
                  <a className="btn-outline" href={done.calendlyUrl} target="_blank" rel="noopener noreferrer">Escolher um horário</a>
                )}
              </div>
            </div>
          ) : (
            <>
              <h2 className="demo-form-title">Pedir demonstração</h2>
              {error && <div className="form-error">{error}</div>}
              <form onSubmit={submit} noValidate>
                <div className="form-group">
                  <label className="form-label" htmlFor="d-name">Nome</label>
                  <input id="d-name" className="form-input" autoComplete="name" value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })} />
                </div>
                <div className="form-group">
                  <label className="form-label" htmlFor="d-company">Empresa</label>
                  <input id="d-company" className="form-input" autoComplete="organization" value={form.company}
                    onChange={(e) => setForm({ ...form, company: e.target.value })} />
                </div>
                <div className="form-group">
                  <label className="form-label" htmlFor="d-phone">WhatsApp</label>
                  <input id="d-phone" className="form-input" type="tel" inputMode="tel" autoComplete="tel" placeholder="(31) 99999-9999" value={form.phone}
                    onChange={(e) => setForm({ ...form, phone: e.target.value })} />
                </div>
                <div className="form-group">
                  <label className="form-label" htmlFor="d-email">E-mail de trabalho</label>
                  <input id="d-email" className="form-input" type="email" autoComplete="email" value={form.email}
                    onChange={(e) => setForm({ ...form, email: e.target.value })} />
                </div>
                <div className="form-group">
                  <label className="form-label" htmlFor="d-team">Tamanho do time comercial</label>
                  <select id="d-team" className="form-input" value={form.team}
                    onChange={(e) => setForm({ ...form, team: e.target.value })}>
                    <option value="">Selecione</option>
                    {TEAM_SIZES.map((t) => <option key={t.v} value={t.v}>{t.label}</option>)}
                  </select>
                </div>
                <button type="submit" className="btn-primary form-submit" disabled={loading}>
                  {loading ? "Enviando..." : "Quero a demonstração"}
                </button>
              </form>
              <p className="form-terms">
                Usamos seus dados só para combinar a demonstração. Veja a{" "}
                <a href="/privacidade">Política de Privacidade</a>.
              </p>
            </>
          )}
        </section>
      </main>
    </div>
  );
}
