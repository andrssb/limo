import React, { useEffect, useMemo, useRef, useState } from "react";
import { Outlet, NavLink, useNavigate, Navigate, useLocation } from "react-router-dom";
import { clearToken, getStoredUser, setStoredUser, apiFetch } from "../lib/api";
import {
  LayoutDashboard, Users, BookUser, PhoneCall,
  MailPlus, BarChart3, Settings, ListChecks,
  Search, Cpu, Trophy, GraduationCap, Mic, LogOut,
  LineChart, Sun, Moon, Filter, Bot, PhoneForwarded, ChevronRight,
} from "lucide-react";

type NavItem = { to: string; Icon: any; label: string; roles: string[] | null; section: string };

// Agrupado por momento do trabalho do SDR/BDR, como nas ferramentas de dados de vendas.
const NAV_BASE: NavItem[] = [
  { to: "/dashboard",        Icon: LayoutDashboard, label: "Início",       roles: null, section: "" },
  { to: "/discovery",        Icon: Search,          label: "Descobrir",    roles: null, section: "Prospecção" },
  { to: "/garimpo",          Icon: Cpu,             label: "Garimpo",      roles: null, section: "Prospecção" },
  { to: "/lists",            Icon: ListChecks,      label: "Listas",       roles: null, section: "Prospecção" },
  { to: "/contacts",         Icon: BookUser,        label: "Contatos",     roles: null, section: "Prospecção" },
  { to: "/calls",            Icon: PhoneCall,       label: "Ligações",     roles: null, section: "Ligações" },
  { to: "/sales-playbook",   Icon: Mic,             label: "Discurso",     roles: null, section: "Ligações" },
  { to: "/product-education",Icon: GraduationCap,   label: "Produto",      roles: null, section: "Ligações" },
  { to: "/goals",            Icon: Trophy,          label: "Metas",        roles: null, section: "Ligações" },
  { to: "/head-panel",       Icon: LineChart,       label: "Painel Head",  roles: ["manager","admin"], section: "Gestão" },
  { to: "/voice-sdr",        Icon: PhoneForwarded,  label: "Prospecção Automática", roles: ["manager","admin"], section: "Gestão" },
  { to: "/qualification",    Icon: Filter,          label: "Qualificação", roles: ["manager","admin"], section: "Gestão" },
  { to: "/reports",          Icon: BarChart3,       label: "Relatórios",   roles: ["manager","admin"], section: "Gestão" },
  { to: "/members",          Icon: Users,           label: "Membros",      roles: ["manager","admin"], section: "Gestão" },
  { to: "/invites",          Icon: MailPlus,        label: "Convites",     roles: ["manager","admin"], section: "Gestão" },
  { to: "/lia",              Icon: Bot,             label: "Lia",          roles: ["manager","admin"], section: "Gestão" },
  { to: "/settings",         Icon: Settings,        label: "Configurações", roles: null, section: "Conta" },
];

function useTheme() {
  const [theme, setTheme] = useState<"light" | "dark">(() =>
    document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light"
  );

  function toggle() {
    const next = theme === "dark" ? "light" : "dark";
    setTheme(next);
    if (next === "dark") {
      document.documentElement.setAttribute("data-theme", "dark");
    } else {
      document.documentElement.removeAttribute("data-theme");
    }
    localStorage.setItem("limo_theme", next);
  }

  return { theme, toggle };
}

const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

// Busca de páginas (Ctrl+K): digita e vai direto para a tela.
function CommandSearch({ items }: { items: NavItem[] }) {
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [sel, setSel] = useState(0);
  const ref = useRef<HTMLInputElement>(null);

  const results = useMemo(() => {
    const t = norm(q.trim());
    return t ? items.filter((i) => norm(`${i.label} ${i.section}`).includes(t)) : items;
  }, [q, items]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        ref.current?.focus();
        setOpen(true);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => setSel(0), [q]);

  function go(item?: NavItem) {
    if (!item) return;
    navigate(item.to);
    setQ("");
    setOpen(false);
    ref.current?.blur();
  }

  return (
    <div className="cmd">
      <Search size={15} className="cmd-icon" />
      <input
        ref={ref}
        className="cmd-input"
        placeholder="Buscar telas: listas, ligações, descobrir..."
        value={q}
        onChange={(e) => { setQ(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 120)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") { e.preventDefault(); setSel((s) => Math.min(s + 1, results.length - 1)); }
          else if (e.key === "ArrowUp") { e.preventDefault(); setSel((s) => Math.max(s - 1, 0)); }
          else if (e.key === "Enter") go(results[sel]);
          else if (e.key === "Escape") { setOpen(false); ref.current?.blur(); }
        }}
      />
      <span className="kbd">Ctrl K</span>
      {open && (
        <div className="cmd-menu">
          {results.length === 0 && <div className="cmd-empty">Nenhuma tela com "{q}"</div>}
          {results.map((item, i) => (
            <button
              key={item.to}
              className={`cmd-item${i === sel ? " on" : ""}`}
              onMouseDown={(e) => { e.preventDefault(); go(item); }}
              onMouseEnter={() => setSel(i)}
            >
              <item.Icon size={15} />
              {item.label}
              {item.section && <small>{item.section}</small>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function Layout() {
  const navigate = useNavigate();
  const location = useLocation();
  const [user, setUser] = useState(getStoredUser());
  const [trialExpired, setTrialExpired] = useState(false);
  const { theme, toggle } = useTheme();
  const NAV = NAV_BASE.filter((item) => (!item.roles || item.roles.includes(user?.role)) && item.to !== "/lia");

  useEffect(() => {
    apiFetch<{ user: any }>("/auth/me").then((res) => {
      setStoredUser(res.user);
      setUser(res.user);
      const isPaid = res.user.teamPlan && res.user.teamPlan !== "trial";
      if (!isPaid && res.user.trialEndsAt && new Date(res.user.trialEndsAt) < new Date()) {
        setTrialExpired(true);
      }
    }).catch(() => {});
  }, []);

  if (trialExpired) return <Navigate to="/trial-expired" replace />;

  function logout() {
    clearToken();
    navigate("/login");
  }

  const initials = user?.name
    ? user.name.split(" ").map((w: string) => w[0]).slice(0, 2).join("").toUpperCase()
    : "?";

  const current = NAV.find((n) => location.pathname === n.to || location.pathname.startsWith(n.to + "/"));

  // Cabeçalhos de seção só aparecem quando a seção tem algum item visível.
  let lastSection = "__";

  return (
    <div className="layout">
      <aside className="sidebar">
        <div className="sidebar-logo">
          <div className="brand">
            <img src="/limo-mark.png" alt="" className="brand-mark" />
            <span className="brand-name">Limo</span>
            <span className="brand-tag">BDR</span>
          </div>
        </div>

        <nav className="sidebar-nav">
          {NAV.map(({ to, Icon, label, section }) => {
            const header = section !== lastSection && section ? <div className="nav-section">{section}</div> : null;
            lastSection = section;
            return (
              <React.Fragment key={to}>
                {header}
                <NavLink
                  to={to}
                  className={({ isActive }) => `nav-item${isActive ? " active" : ""}`}
                >
                  <Icon size={16} strokeWidth={2} style={{ flexShrink: 0 }} />
                  {label}
                </NavLink>
              </React.Fragment>
            );
          })}
        </nav>

        <div className="sidebar-footer">
          <div className="user-chip">
            <div className="user-avatar">{initials}</div>
            <div className="user-info">
              <div className="name">{user?.name ?? "—"}</div>
              <div className="role">{user?.role ?? "—"}</div>
            </div>
          </div>
          <div className="sidebar-footer-actions">
            <button className="logout-btn" onClick={logout}>
              <LogOut size={13} style={{ marginRight: 4 }} />
              Sair da conta
            </button>
          </div>
        </div>
      </aside>

      <main className="main">
        <header className="appbar">
          <div className="crumbs">
            {current?.section || "Limo"}
            {current && <><ChevronRight size={13} /><b>{current.label}</b></>}
          </div>
          <CommandSearch items={NAV} />
          <div className="appbar-right">
            <button
              className="theme-toggle"
              onClick={toggle}
              title={theme === "dark" ? "Modo claro" : "Modo escuro"}
            >
              {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
            </button>
          </div>
        </header>
        <Outlet />
      </main>
    </div>
  );
}
