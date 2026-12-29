import React, { useEffect, useState } from "react";
import { Mic, Square } from "lucide-react";

// Controle do coach no painel. No VoIP a pessoa pode estar numa aba sem a
// etiqueta "Coach ouvindo" (LinkedIn, por exemplo); aqui sempre dá para parar.
interface Session { mode?: "widget" | "tap" | "voip"; stopped?: boolean }

export function CoachBar() {
  const [session, setSession] = useState<Session | null>(null);
  const [sites, setSites] = useState<string[]>([]);

  useEffect(() => {
    const load = () => chrome.storage.local.get(["coaching_session", "coach_sites"], (r) => {
      setSession(r.coaching_session ?? null);
      setSites(Array.isArray(r.coach_sites) ? r.coach_sites : []);
    });
    load();
    const onChange = (ch: { [k: string]: chrome.storage.StorageChange }, area: string) => {
      if (area === "local" && (ch.coaching_session || ch.coach_sites)) load();
    };
    chrome.storage.onChanged.addListener(onChange);
    return () => chrome.storage.onChanged.removeListener(onChange);
  }, []);

  // No Meet/Teams quem encerra é o botão do próprio widget.
  const listening = !!session && !session.stopped && (session.mode === "tap" || session.mode === "voip");
  if (!listening && !sites.length) return null;

  async function disable(site: string) {
    const { coach_sites } = await chrome.storage.local.get(["coach_sites"]);
    const list: string[] = Array.isArray(coach_sites) ? coach_sites : [];
    await chrome.storage.local.set({ coach_sites: list.filter((h) => h !== site) });
  }

  return (
    <div style={{ padding: "8px 12px", background: "#fff", borderBottom: "1px solid var(--border)", fontSize: 12 }}>
      {listening && (
        <div className="row" style={{ justifyContent: "space-between" }}>
          <span className="row" style={{ gap: 6 }}><Mic size={13} color="#ef4444" /> Coach ouvindo esta ligação</span>
          <button className="btn sm" onClick={() => { chrome.runtime.sendMessage({ type: "COACH_STOP" }).catch(() => {}); }}>
            <Square size={11} /> Parar
          </button>
        </div>
      )}
      {sites.length > 0 && (
        <details>
          <summary className="muted" style={{ cursor: "pointer" }}>Coach automático em {sites.length} {sites.length === 1 ? "site" : "sites"}</summary>
          {sites.map((s) => (
            <div key={s} className="row" style={{ justifyContent: "space-between", marginTop: 4 }}>
              <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{s}</span>
              <button className="btn ghost sm" onClick={() => disable(s)}>Desativar</button>
            </div>
          ))}
        </details>
      )}
    </div>
  );
}
