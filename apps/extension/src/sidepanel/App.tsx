import React, { useEffect, useRef, useState } from "react";
import { Compass, Search, LogOut, ExternalLink } from "lucide-react";
import { useStore, type PageContext } from "../store.js";
import { openInLimo } from "../lib/api.js";
import { LoginView } from "./views/LoginView.js";
import { PageView } from "./views/PageView.js";
import { SearchView } from "./views/SearchView.js";
import { CoachBar } from "./components/CoachBar.js";
import { track } from "../lib/telemetry.js";

function vanityOf(url?: string | null): string | undefined {
  return url?.match(/linkedin\.com\/in\/([^/?#]+)/)?.[1];
}

// Sites que não são de uma empresa a prospectar: o painel nem tenta ler.
const SKIP_HOST = /(^|\.)(google\.[a-z.]+|gmail\.com|youtube\.com|facebook\.com|instagram\.com|whatsapp\.com|x\.com|twitter\.com|tiktok\.com|bing\.com|duckduckgo\.com|chatgpt\.com|openai\.com|claude\.ai|github\.com|wikipedia\.org|mercadolivre\.com\.br|amazon\.com(\.br)?|localhost)$/i;

function contextFromTab(url: string, title: string): PageContext {
  let u: URL;
  try { u = new URL(url); } catch { return { kind: "none" }; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return { kind: "none" };
  const host = u.hostname.replace(/^www\./, "").toLowerCase();

  if (/(^|\.)linkedin\.com$/.test(host)) {
    const vanity = vanityOf(url);
    if (vanity) return { kind: "linkedin-person", vanity };
    const slug = u.pathname.match(/^\/company\/([^/?#]+)/)?.[1];
    if (slug) {
      // Título da aba: "(3) Transcourier: Visão geral | LinkedIn"
      const name = title.replace(/^\(\d+\)\s*/, "").split(/\s*[|:]\s*/)[0]!.trim() || slug.replace(/-/g, " ");
      return { kind: "linkedin-company", name, url: `https://www.linkedin.com/company/${slug}` };
    }
    return { kind: "none" };
  }
  if (/(^|\.)limoapp\.com\.br$/.test(host)) {
    const key = u.pathname.match(/^\/discovery\/company\/([^/?#]+)/)?.[1];
    return key ? { kind: "limo-company", key: decodeURIComponent(key) } : { kind: "none" };
  }
  if (SKIP_HOST.test(host) || /^\d+\.\d+\.\d+\.\d+$/.test(host) || !host.includes(".")) return { kind: "none" };
  return { kind: "site", domain: host, title };
}

function sameContext(a: PageContext, b: PageContext): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function App() {
  const { accessToken, user, tab, setTab, setAuth } = useStore();
  const [loading, setLoading] = useState(true);
  const pendingVanityRef = useRef<string | null>(null);

  useEffect(() => {
    track("app_open");

    async function syncToActiveTab() {
      let t: chrome.tabs.Tab | undefined;
      try { [t] = await chrome.tabs.query({ active: true, currentWindow: true }); } catch { return; }
      if (!t?.url) return;
      const store = useStore.getState();
      const ctx = contextFromTab(t.url, t.title ?? "");
      if (!sameContext(ctx, store.page)) store.setPage(ctx);

      if (ctx.kind !== "linkedin-person") return;
      // Perfil do LinkedIn: o content script lê a página; reaproveita o que já leu.
      const shown = vanityOf(store.linkedInData?.linkedinUrl);
      if (shown === ctx.vanity && store.linkedInData) { pendingVanityRef.current = null; return; }
      const stored = await chrome.storage.local.get(["linkedin_data"]).catch(() => ({} as any));
      if (vanityOf(stored.linkedin_data?.linkedinUrl) === ctx.vanity && stored.linkedin_data) {
        pendingVanityRef.current = null;
        store.setLinkedInData({ ...stored.linkedin_data, enriching: false });
      } else {
        store.setLinkedInData(null);
        if (pendingVanityRef.current !== ctx.vanity) {
          pendingVanityRef.current = ctx.vanity;
          chrome.runtime.sendMessage({ type: "TRIGGER_LINKEDIN_SCRAPE" }).catch(() => {});
        }
      }
    }

    chrome.storage.local.get(["accessToken", "user"], async (r) => {
      if (r.accessToken && r.user) setAuth(r.accessToken, r.user);
      await syncToActiveTab();
      setLoading(false);
    });

    const onMessage = (msg: any) => {
      const store = useStore.getState();
      if (msg.type === "LINKEDIN_PROFILE_STARTED") {
        pendingVanityRef.current = null;
        store.setLinkedInData({
          ...msg.payload, company: null, allDomains: [], email: null, phone: null, twitter: null,
          website: null, emailCandidates: [], emailConfidence: null, enriching: true,
        });
      }
      if (msg.type === "LINKEDIN_PROFILE_DONE") {
        pendingVanityRef.current = null;
        store.setLinkedInData({ ...msg.payload, enriching: false });
      }
    };
    chrome.runtime.onMessage.addListener(onMessage);

    // Login vindo do cadastro na web (handoff) ou sessão encerrada pela API.
    const onStorage = (changes: { [k: string]: chrome.storage.StorageChange }, area: string) => {
      if (area !== "local" || !changes.accessToken) return;
      if (!changes.accessToken.newValue) { useStore.setState({ accessToken: null, user: null }); return; }
      chrome.storage.local.get(["accessToken", "user"], (r) => { if (r.accessToken && r.user) setAuth(r.accessToken, r.user); });
    };
    chrome.storage.onChanged.addListener(onStorage);

    const onUpdated = (_id: number, info: chrome.tabs.TabChangeInfo, t: chrome.tabs.Tab) => {
      if (t?.active && (info.url || info.status === "complete" || info.title)) syncToActiveTab();
    };
    const onActivated = () => syncToActiveTab();
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onActivated.addListener(onActivated);

    return () => {
      chrome.runtime.onMessage.removeListener(onMessage);
      chrome.storage.onChanged.removeListener(onStorage);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onActivated.removeListener(onActivated);
    };
  }, []);

  if (loading) return <div className="loading" style={{ justifyContent: "center", height: "100vh" }}>Carregando…</div>;
  if (!accessToken || !user) return <LoginView />;

  return (
    <div className="app">
      <Header />
      <CoachBar />
      <div className="tabs" style={{ background: "#fff", borderBottom: "1px solid var(--border)" }}>
        <button className={`tab ${tab === "page" ? "on" : ""}`} onClick={() => setTab("page")}><Compass size={13} /> Nesta página</button>
        <button className={`tab ${tab === "search" ? "on" : ""}`} onClick={() => setTab("search")}><Search size={13} /> Buscar empresa</button>
      </div>
      <main className="main">
        {tab === "page" ? <PageView /> : <SearchView />}
      </main>
      <div className="foot">
        <button className="btn ghost sm" onClick={() => openInLimo("/discovery")}>Descobrir</button>
        <button className="btn ghost sm" onClick={() => openInLimo("/lists")}>Listas</button>
        <button className="btn ghost sm" onClick={() => openInLimo("/garimpo")}>Garimpo</button>
        <button className="btn ghost sm" onClick={() => openInLimo("/contacts")}>Contatos</button>
      </div>
    </div>
  );
}

function Header() {
  const { user, logout } = useStore();
  return (
    <div className="hdr" style={{ position: "static", borderBottom: "none" }}>
      <div className="hdr-top">
        <div className="brand">
          <img src={chrome.runtime.getURL("icons/icon128.png")} alt="" />
          Limo
        </div>
        <div className="hdr-user">
          <button className="link-btn" onClick={() => openInLimo("/dashboard")} title="Abrir o painel do Limo"><ExternalLink size={12} /> Painel</button>
          <span>{user?.name?.split(" ")[0]}</span>
          <button className="link-btn" onClick={logout} title="Sair"><LogOut size={12} /></button>
        </div>
      </div>
    </div>
  );
}
