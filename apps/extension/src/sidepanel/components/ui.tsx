import React, { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { getLists, ensureList, type ListSummary } from "../../lib/api.js";

export function Spinner({ label }: { label: string }) {
  return <div className="loading"><Loader2 size={14} className="spin" /> {label}</div>;
}

export function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("");
}

// A Receita grava tudo em maiúsculas: mostra com inicial maiúscula.
export function nice(s: string | null | undefined): string {
  if (!s) return "";
  if (s !== s.toUpperCase()) return s;
  return s.toLowerCase().replace(/(^|[\s\-/(])(\p{L})/gu, (_m, sp, ch) => sp + ch.toUpperCase())
    .replace(/\s(De|Da|Do|Das|Dos|E|Em)\s/g, (m) => m.toLowerCase())
    .replace(/\b(Ltda|Sa|S\/a|Me|Epp|Eireli)\b\.?/g, (m) => m.toUpperCase());
}

export function fmtCnpj(c: string | null | undefined): string {
  if (!c) return "";
  const d = c.replace(/\D/g, "");
  if (d.length !== 14) return c;
  return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}`;
}

export const SIZE_LABEL: Record<string, string> = {
  MEI: "MEI", ME: "Microempresa", EPP: "Pequena (EPP)",
  DEMAIS: "Média ou grande", MEDIO: "Média", GRANDE: "Grande",
};

// Escolher (ou criar) a lista de destino e salvar. `onSave` recebe o id final.
export function ListPicker({ label, onSave, compact }: {
  label: string;
  onSave: (listId: string) => Promise<string>;
  compact?: boolean;
}) {
  const [lists, setLists] = useState<ListSummary[] | null>(null);
  const [listId, setListId] = useState("");
  const [newName, setNewName] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    getLists().then((l) => { setLists(l); chrome.storage.local.get("last_list").then((r) => {
      if (r.last_list && l.some((x) => x.id === r.last_list)) setListId(r.last_list);
    }); }).catch(() => setLists([]));
  }, []);

  async function save() {
    setBusy(true); setMsg(null);
    try {
      const id = await ensureList(listId, newName);
      const text = await onSave(id);
      chrome.storage.local.set({ last_list: id });
      if (listId === "__new__") {
        setLists(await getLists().catch(() => lists ?? []));
        setListId(id); setNewName("");
      }
      setMsg({ ok: true, text });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  const disabled = busy || !listId || (listId === "__new__" && !newName.trim());
  return (
    <div className="col" style={{ gap: 6 }}>
      <div className="row" style={{ gap: 6 }}>
        <select className="input grow" value={listId} onChange={(e) => setListId(e.target.value)} style={compact ? { minHeight: 30 } : undefined}>
          <option value="">{lists === null ? "Carregando listas…" : "Escolha a lista…"}</option>
          {(lists ?? []).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          <option value="__new__">+ Nova lista…</option>
        </select>
        <button className="btn primary" disabled={disabled} onClick={save}>
          {busy ? <Loader2 size={13} className="spin" /> : null} {label}
        </button>
      </div>
      {listId === "__new__" && (
        <input className="input" placeholder="Nome da nova lista" value={newName} onChange={(e) => setNewName(e.target.value)} />
      )}
      {msg && <div className={msg.ok ? "ok" : "err"}>{msg.text}</div>}
    </div>
  );
}
