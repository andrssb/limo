import type { ExtensionMessage, ExtensionResponse } from "@limo/types";
import { track } from "../lib/telemetry.js";
import { tryRefresh } from "../lib/api.js";

const API_BASE = "https://api.limoapp.com.br/v1";

chrome.runtime.onInstalled.addListener((details) => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  // A extensão é só para clientes: o acesso vem do convite do gestor, então a
  // instalação não abre mais a página de cadastro.
  if (details.reason === "install") track("install");
});

// ── Handoff de sessão do app web → extensão ──────────────────────────────────
// Quando alguém cria a conta no cadastro da web (app.limoapp.com.br/register),
// a página devolve os tokens pra cá. Assim a extensão fica logada SOZINHA, sem a
// pessoa ter que voltar e digitar e-mail/senha de novo (era o maior ponto de
// abandono do funil). Só aceita da origem oficial (garantido por
// externally_connectable no manifest, e revalidado aqui).
const WEB_ORIGIN = "https://app.limoapp.com.br";
chrome.runtime.onMessageExternal.addListener((message: any, sender, sendResponse) => {
  if (message?.type !== "LIMO_AUTH_HANDOFF") return;
  if (sender.origin !== WEB_ORIGIN) {
    sendResponse({ ok: false, error: "origem não autorizada" });
    return;
  }
  const { accessToken, refreshToken, user } = message;
  if (!accessToken || !user) {
    sendResponse({ ok: false, error: "payload incompleto" });
    return;
  }
  // Grava tudo numa tacada só: o painel escuta storage.onChanged e loga ao vivo.
  chrome.storage.local.set({ accessToken, refreshToken, user }, () => {
    sendResponse({ ok: true });
  });
  return true; // resposta assíncrona
});

chrome.runtime.onMessage.addListener(
  (message: any, sender, sendResponse: (r: any) => void) => {
    // ── Coaching ao vivo: widget (content script) inicia a captura ─────────
    // Arma o tabCapture (áudio do lead) + abre offscreen (mic do SDR + aba) e
    // cria a sessão. Degrada pra mic-only se o Chrome negar o gesto do tabCapture.
    if (message.type === "COACHING_WIDGET_START") {
      startWidgetCoaching(sender.tab?.id)
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ error: err.message }));
      return true;
    }
    if (message.type === "COACHING_WIDGET_STOP") {
      chrome.runtime.sendMessage({ type: "COACHING_STOP_RECORDING" }).catch(() => {});
      endWidgetCoaching()
        .then(() => sendResponse({ success: true }))
        .catch(() => sendResponse({ success: true }));
      return true;
    }

    // ── Chunk de áudio (offscreen → API) ───────────────────────────────────
    // Cada chunk já vem rotulado (sdr/lead). Transcreve+gera tips na API e
    // devolve as sugestões pro widget na aba da chamada.
    if (message.type === "COACHING_AUDIO_CHUNK") {
      handleAudioChunk(message).catch(() => {});
      sendResponse({ ok: true });
      return true;
    }

    // ── Gravações completas (offscreen → API) ──────────────────────────────
    // Ao encerrar, cria a call com as trilhas → análise PÓS-CALL (Fase 0).
    if (message.type === "COACHING_FULL_TRACKS") {
      finalizeIngest(message).catch(() => {});
      sendResponse({ ok: true });
      return true;
    }

    // ── Status da gravação (offscreen → widget) ────────────────────────────
    if (message.type === "COACHING_RECORDING_STARTED") {
      relayToCoachingTab(message).catch(() => {});
      sendResponse({ ok: true });
      return true;
    }
    // Erro de microfone → quase sempre é permissão ausente (offscreen não pode
    // exibir o prompt). Abrimos a página visível de permissão e orientamos.
    if (message.type === "COACHING_MIC_ERROR") {
      handleMicError().catch(() => {});
      sendResponse({ ok: true });
      return true;
    }
    // Permissão concedida na página → avisa o widget que pode tentar de novo.
    if (message.type === "COACHING_MIC_PERMISSION_GRANTED") {
      relayToCoachingTab({ type: "COACHING_MIC_ERROR", error: "Microfone liberado! Toque em Ativar coaching novamente." }).catch(() => {});
      sendResponse({ ok: true });
      return true;
    }

    // ── Ponte de eventos (offscreen → background): ligação pelo VoIP ──────
    if (message.type === "COACHING_TEXT") {
      sendCoachingText(message.speaker, message.text).catch(() => {});
      sendResponse({ ok: true });
      return true;
    }
    // O plano do time inclui o coach ao vivo?
    if (message.type === "COACH_ACCESS") {
      apiFetch("/coaching/access")
        .then((data) => sendResponse({ success: true, data }))
        .catch(() => sendResponse({ success: false }));
      return true;
    }
    // "Parar" na etiqueta do VoIP ou no painel lateral.
    if (message.type === "COACH_STOP") {
      stopCoachByUser()
        .then(() => sendResponse({ ok: true }))
        .catch(() => sendResponse({ ok: false }));
      return true;
    }
    if (message.type === "VOIP_CALL_EVENT") {
      handleVoipEvent(message.ev).catch(() => {});
      sendResponse({ ok: true });
      return true;
    }

    // ── Ponte universal do coach (call-bridge → Limo) ─────────────────────
    // Qualquer discador no navegador: a página avisa início/fim e manda o áudio
    // das duas vozes; aqui viram sessão de coaching (dicas) + call (pós-ligação).
    if (typeof message.type === "string" && message.type.startsWith("CALL_TAP_")) {
      handleCallTap(message, sender.tab?.id).catch(() => {});
      sendResponse({ ok: true });
      return true;
    }

    // ── LinkedIn scraping relay (content script → storage + side panel) ────
    if (
      message.type === "LINKEDIN_PROFILE_STARTED" ||
      message.type === "LINKEDIN_PROFILE_DONE"
    ) {
      chrome.storage.local.set({ linkedin_data: message.payload }).catch(() => {});
      chrome.runtime.sendMessage(message).catch(() => {});
      sendResponse({ ok: true });
      return true;
    }

    // ── Manual LinkedIn scrape trigger from side panel ────────────────────
    if (message.type === "TRIGGER_LINKEDIN_SCRAPE") {
      chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
        if (tab?.id) {
          chrome.tabs.sendMessage(tab.id, { type: "TRIGGER_LINKEDIN_SCRAPE" }).catch(() => {});
        }
      });
      sendResponse({ ok: true });
      return true;
    }

    handleMessage(message as ExtensionMessage)
      .then((data) => sendResponse({ success: true, data }))
      .catch((err) => sendResponse({ success: false, error: (err as Error).message }));
    return true;
  }
);

async function handleMessage(message: ExtensionMessage): Promise<unknown> {
  switch (message.type) {
    case "GET_AUTH_TOKEN": {
      const token = await getStoredToken();
      return { accessToken: token };
    }

    case "STT_TOKEN": {
      // Token de 30 s do Deepgram (transcrição contínua). Erro = sem transcrição
      // contínua; o coach cai sozinho no modo de trechos de 10 s.
      return apiFetch("/coaching/stt-token");
    }

    case "GET_FRESH_TOKEN": {
      const token = (await tryRefresh()) ?? (await getStoredToken());
      return { accessToken: token };
    }

    case "ENRICH_CONTACT": {
      return apiFetch("/contacts/enrich", {
        method: "POST",
        body: JSON.stringify(message.payload),
      });
    }

    case "ENRICH_LOOKUP": {
      return apiFetch(`/contacts/enrich/lookup?linkedinUrl=${encodeURIComponent(message.payload.linkedinUrl)}`);
    }

    case "SAVE_CONTACT": {
      return apiFetch("/contacts", {
        method: "POST",
        body: JSON.stringify(message.payload),
      });
    }

    case "GENERATE_CONTENT": {
      return apiFetch("/content/generate", {
        method: "POST",
        body: JSON.stringify(message.payload),
      });
    }

    case "CALL_STARTED": {
      return apiFetch("/calls", {
        method: "POST",
        body: JSON.stringify({
          contactId: message.payload.contactId,
          type: "manual",
          direction: "outbound",
          startedAt: new Date().toISOString(),
        }),
      });
    }

    case "CALL_ENDED": {
      const { callId, audioBlob } = message.payload;
      if (audioBlob) {
        const blob = dataURLToBlob(audioBlob);
        const formData = new FormData();
        formData.append("audio", blob, "call.webm");
        const token = await getStoredToken();
        await fetch(`${API_BASE}/calls/${callId}/audio`, {
          method: "POST",
          headers: token ? { Authorization: `Bearer ${token}` } : {},
          body: formData,
        });
      }
      return { success: true };
    }

    case "OPEN_SIDE_PANEL": {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab?.id && tab?.windowId) {
        await chrome.sidePanel.open({ tabId: tab.id, windowId: tab.windowId });
      }
      return { success: true };
    }

    case "GET_TAB_CONTEXT": {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const tabUrl = tab?.url ?? "";
      const stored = await chrome.storage.local.get(["linkedin_data"]);

      if (tabUrl.match(/linkedin\.com\/in\/[^/?]+/)) {
        const tabVanity    = tabUrl.match(/linkedin\.com\/in\/([^/?]+)/)?.[1];
        const storedVanity = (stored.linkedin_data?.linkedinUrl as string | undefined)
          ?.match(/linkedin\.com\/in\/([^/?]+)/)?.[1];
        const data = tabVanity === storedVanity ? (stored.linkedin_data ?? null) : null;
        return { context: "linkedin", data };
      }

      return { context: null, data: null };
    }

    default:
      throw new Error(`Unknown message type: ${(message as any).type}`);
  }
}

async function apiFetch(path: string, options: RequestInit = {}): Promise<unknown> {
  const token = await getStoredToken();
  const response = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers ?? {}),
    },
  });
  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw Object.assign(new Error((err as any).message ?? `HTTP ${response.status}`), { code: (err as any).code });
  }
  return response.json();
}

async function getStoredToken(): Promise<string | null> {
  return new Promise((resolve) => {
    chrome.storage.local.get(["accessToken"], (result) => resolve(result.accessToken ?? null));
  });
}

// ─── Offscreen document for microphone capture ───────────────────────────────

async function setupOffscreenDocument(): Promise<void> {
  const offscreenUrl = chrome.runtime.getURL("offscreen/index.html");
  const existing = await (chrome as any).runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"],
    documentUrls: [offscreenUrl],
  }).catch(() => []);
  if (existing.length > 0) return;
  await (chrome as any).offscreen.createDocument({
    url: offscreenUrl,
    reasons: ["USER_MEDIA"],
    justification: "Captura de áudio (microfone + aba) para coaching ao vivo de vendas",
  });
}

// ─── Coaching ao vivo via widget (Fase 1) ────────────────────────────────────

interface ActiveCoaching {
  sessionId: string;
  tabId: number;
  mode?: "widget" | "tap" | "voip";
  externalId?: string;
  provider?: string;
  stopped?: boolean; // parado: a sessão só espera a gravação subir
}

// A sessão ainda está ouvindo? Dica que chega depois do "Parar" não aparece.
async function stillListening(sessionId: string): Promise<boolean> {
  const now = await getActiveCoaching();
  return now?.sessionId === sessionId && !now.stopped;
}

async function getActiveCoaching(): Promise<ActiveCoaching | null> {
  const { coaching_session } = await chrome.storage.local.get(["coaching_session"]);
  return coaching_session ?? null;
}

async function startWidgetCoaching(tabId?: number): Promise<{ sessionId?: string; error?: string }> {
  if (!tabId) return { error: "Aba da chamada não identificada." };

  // Tenta capturar o áudio da aba (lado do lead). Exige gesto do usuário — se o
  // Chrome negar, seguimos só com o microfone (degradação graciosa).
  let tabStreamId: string | undefined;
  try {
    tabStreamId = await new Promise<string>((resolve, reject) => {
      (chrome as any).tabCapture.getMediaStreamId({ targetTabId: tabId }, (id: string) => {
        const err = chrome.runtime.lastError;
        if (err || !id) reject(new Error(err?.message ?? "sem streamId"));
        else resolve(id);
      });
    });
  } catch {
    tabStreamId = undefined; // mic-only fallback
  }

  // Cria a sessão de coaching na API
  const { sessionId } = (await apiFetch("/coaching/start", {
    method: "POST",
    body: JSON.stringify({}),
  })) as { sessionId: string };

  await chrome.storage.local.set({ coaching_session: { sessionId, tabId } });

  // Abre o offscreen e inicia a gravação das trilhas
  await setupOffscreenDocument();
  await chrome.runtime.sendMessage({ type: "COACHING_START_RECORDING", tabStreamId }).catch(() => {});

  return { sessionId };
}

async function endWidgetCoaching(): Promise<void> {
  // Encerra a sessão AO VIVO, mas mantém o ponteiro em storage até a ingestão
  // das gravações completas (COACHING_FULL_TRACKS) acontecer.
  const active = await getActiveCoaching();
  if (active?.sessionId) {
    await apiFetch(`/coaching/${active.sessionId}/end`, { method: "POST", body: "{}" }).catch(() => {});
  }
}

// Recebe as trilhas completas do offscreen e cria a call p/ análise pós-call.
async function finalizeIngest(message: {
  sdrAudioUrl: string | null;
  leadAudioUrl: string | null;
  durationMs: number;
}): Promise<void> {
  const active = await getActiveCoaching();
  await chrome.storage.local.remove(["coaching_session"]);

  const { sdrAudioUrl, leadAudioUrl, durationMs } = message;
  if (!sdrAudioUrl && !leadAudioUrl) return;
  const durationSeconds = durationMs ? Math.round(durationMs / 1000) : undefined;

  // 2 trilhas → diarização real; 1 só (fallback mic-only) → áudio único.
  const body: Record<string, unknown> = {
    channel: active?.mode === "voip" ? "voip" : "browser",
    direction: "outbound",
    durationSeconds,
    sourceMeta: active?.sessionId ? {
      coachingSessionId: active.sessionId,
      // A gravação completa do VoIP (/voip/ingest) com este id substitui o áudio.
      ...(active.externalId ? { voipExternalId: active.externalId } : {}),
      ...(active.provider ? { provider: active.provider } : {}),
    } : undefined,
  };
  if (sdrAudioUrl && leadAudioUrl) {
    body.sdrAudioUrl = sdrAudioUrl;
    body.leadAudioUrl = leadAudioUrl;
  } else {
    body.audioUrl = sdrAudioUrl ?? leadAudioUrl;
  }

  await apiFetch("/calls/ingest", { method: "POST", body: JSON.stringify(body) }).catch(() => {});
}

async function handleAudioChunk(message: { speaker: "sdr" | "lead"; data: number[]; mimeType: string }): Promise<void> {
  const active = await getActiveCoaching();
  if (!active?.sessionId || active.stopped) return;

  const base64 = arrayToBase64(message.data);
  const res = (await apiFetch(`/coaching/${active.sessionId}/chunk`, {
    method: "POST",
    body: JSON.stringify({ audio: base64, mimeType: message.mimeType, speaker: message.speaker }),
  }).catch(() => null)) as { tips?: unknown[]; skipped?: boolean } | null;

  if (res && !res.skipped && res.tips?.length && await stillListening(active.sessionId)) {
    if (active.mode === "voip") {
      // Ligação pelo VoIP: as dicas vão para a aba que o SDR está olhando agora.
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      if (tab?.id) chrome.tabs.sendMessage(tab.id, { type: "COACHING_TIPS", tips: res.tips, voip: true }, { frameId: 0 }).catch(() => {});
    } else {
      chrome.tabs.sendMessage(active.tabId, { type: "COACHING_TIPS", tips: res.tips }).catch(() => {});
    }
  }
}

async function relayToCoachingTab(message: unknown): Promise<void> {
  const active = await getActiveCoaching();
  if (active?.tabId) {
    chrome.tabs.sendMessage(active.tabId, message).catch(() => {});
  }
}

// Erro de microfone (tipicamente permissão ausente): abre a página visível de
// permissão, orienta o widget e limpa a sessão órfã (a gravação não começou).
async function handleMicError(): Promise<void> {
  const active = await getActiveCoaching();
  await chrome.tabs.create({ url: chrome.runtime.getURL("permission/index.html") }).catch(() => {});
  if (active?.tabId) {
    chrome.tabs.sendMessage(active.tabId, {
      type: "COACHING_MIC_ERROR",
      error: "Abrimos uma aba pra liberar o microfone. Permita o acesso e toque em Ativar coaching novamente.",
    }).catch(() => {});
  }
  if (active?.sessionId) {
    await apiFetch(`/coaching/${active.sessionId}/end`, { method: "POST", body: "{}" }).catch(() => {});
  }
  await chrome.storage.local.remove(["coaching_session"]);
}

function arrayToBase64(arr: number[]): string {
  let binary = "";
  const bytes = new Uint8Array(arr);
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + chunk)));
  }
  return btoa(binary);
}

function dataURLToBlob(dataURL: string): Blob {
  const [header, data] = dataURL.split(",");
  const mime = header!.match(/:(.*?);/)![1];
  const binary = atob(data!);
  const array = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) array[i] = binary.charCodeAt(i);
  return new Blob([array], { type: mime });
}


// ─── Ponte universal do coach ────────────────────────────────────────────────
// Pedaços da gravação contínua de cada voz, juntados no fim da ligação. Ficam em
// memória: a ligação manda áudio a cada 10 s, o que mantém o service worker vivo.
const tapParts: Record<"sdr" | "lead", { mimeType: string; parts: Uint8Array[] }> = {
  sdr:  { mimeType: "audio/webm", parts: [] },
  lead: { mimeType: "audio/webm", parts: [] },
};

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// Início em andamento: parar logo no começo espera a sessão existir para fechá-la.
let tapStarting: Promise<unknown> = Promise.resolve();

async function handleCallTap(message: any, tabId?: number): Promise<void> {
  if (message.type === "CALL_TAP_STARTED") {
    const p = handleCallTapEvent(message, tabId);
    tapStarting = p.catch(() => {});
    return p;
  }
  if (message.type === "CALL_TAP_ENDED") await tapStarting;
  return handleCallTapEvent(message, tabId);
}

// Plano sem coach ao vivo: o que a página captou até a resposta é descartado.
let tapBlocked = false;

async function handleCallTapEvent(message: any, tabId?: number): Promise<void> {
  switch (message.type) {
    case "CALL_TAP_STARTED": {
      if (!tabId) return;
      tapParts.sdr.parts = []; tapParts.lead.parts = [];
      tapBlocked = false;
      const { sessionId } = (await apiFetch("/coaching/start", {
        method: "POST",
        body: JSON.stringify({}),
      }).catch((err) => {
        if (err?.code === "COACH_NOT_IN_PLAN") {
          tapBlocked = true;
          chrome.tabs.sendMessage(tabId, { type: "COACH_BLOCKED", message: err.message }).catch(() => {});
        }
        throw err;
      })) as { sessionId: string };
      await chrome.storage.local.set({ coaching_session: { sessionId, tabId, mode: "tap", url: message.url } });
      return;
    }
    case "CALL_TAP_LIVE": {
      const active = await getActiveCoaching();
      if (!active?.sessionId) return;
      const res = (await apiFetch(`/coaching/${active.sessionId}/chunk`, {
        method: "POST",
        body: JSON.stringify({ audio: message.b64, mimeType: message.mimeType, speaker: message.speaker }),
      }).catch(() => null)) as { tips?: unknown[]; skipped?: boolean } | null;
      if (res && !res.skipped && res.tips?.length) {
        chrome.tabs.sendMessage(active.tabId, { type: "COACHING_TIPS", tips: res.tips }).catch(() => {});
      }
      return;
    }
    case "CALL_TAP_TEXT": {
      await sendCoachingText(message.speaker, message.text);
      return;
    }
    case "CALL_TAP_PART": {
      const t = tapParts[message.speaker as "sdr" | "lead"];
      if (!t) return;
      t.mimeType = message.mimeType || t.mimeType;
      t.parts.push(b64ToBytes(message.b64));
      return;
    }
    case "CALL_TAP_ENDED": {
      if (tapBlocked) { tapParts.sdr.parts = []; tapParts.lead.parts = []; return; }
      const active = await getActiveCoaching();
      if (active?.sessionId) {
        await chrome.storage.local.set({ coaching_session: { ...active, stopped: true } });
        await apiFetch(`/coaching/${active.sessionId}/end`, { method: "POST", body: "{}" }).catch(() => {});
      }
      const upload = async (speaker: "sdr" | "lead") => {
        const t = tapParts[speaker];
        if (!t.parts.length) return null;
        const blob = new Blob(t.parts as BlobPart[], { type: t.mimeType });
        t.parts = [];
        if (blob.size < 1000) return null;
        const token = await getStoredToken();
        const form = new FormData();
        form.append("audio", blob, `${speaker}.webm`);
        const res = await fetch(`${API_BASE}/calls/upload`, {
          method: "POST",
          headers: token ? { Authorization: `Bearer ${token}` } : {},
          body: form,
        }).catch(() => null);
        if (!res?.ok) return null;
        return ((await res.json()) as { url?: string }).url ?? null;
      };
      const [sdrAudioUrl, leadAudioUrl] = await Promise.all([upload("sdr"), upload("lead")]);
      if (!sdrAudioUrl && !leadAudioUrl) { await chrome.storage.local.remove(["coaching_session"]); return; }
      await finalizeIngest({ sdrAudioUrl, leadAudioUrl, durationMs: message.durationMs ?? 0 });
      return;
    }
  }
}


// ─── Ponte de eventos (parte 2) ───────────────────────────────────────────────
// O offscreen precisa ficar aberto para receber os avisos do VoIP. Reabre no
// início do Chrome, ao instalar, ao logar e a cada minuto (se o Chrome fechar).
async function ensureLiveListener(): Promise<void> {
  const token = await getStoredToken();
  if (!token) return;
  await setupOffscreenDocument().catch(() => {});
}

chrome.runtime.onStartup.addListener(() => { ensureLiveListener(); });
chrome.runtime.onInstalled.addListener(() => { ensureLiveListener(); });
chrome.storage.onChanged.addListener((ch) => { if (ch.accessToken?.newValue) ensureLiveListener(); });
chrome.alarms?.create("limo-live", { periodInMinutes: 1 });
chrome.alarms?.onAlarm.addListener((a) => { if (a.name === "limo-live") ensureLiveListener(); });

// O SDR parou o coach numa ligação do VoIP. Os avisos repetidos da mesma ligação
// (call_answered depois de call_started) não podem religar o microfone.
const VOIP_STOP_MAX_MS = 2 * 60 * 60_000;

async function stoppedByUser(externalId?: string): Promise<boolean> {
  const { voip_stopped } = await chrome.storage.local.get(["voip_stopped"]);
  if (!voip_stopped) return false;
  const otherCall = externalId && voip_stopped.externalId && externalId !== voip_stopped.externalId;
  if (!otherCall && Date.now() - voip_stopped.at < VOIP_STOP_MAX_MS) return true;
  await chrome.storage.local.remove(["voip_stopped"]);
  return false;
}

async function stopVoipCoach(active: ActiveCoaching): Promise<void> {
  await chrome.storage.local.set({ coaching_session: { ...active, stopped: true } });
  // A etiqueta pode ter aparecido em mais de uma aba.
  const tabs = await chrome.tabs.query({});
  for (const t of tabs) if (t.id) chrome.tabs.sendMessage(t.id, { type: "VOIP_CALL_ENDED" }, { frameId: 0 }).catch(() => {});
  chrome.runtime.sendMessage({ type: "COACHING_STOP_RECORDING" }).catch(() => {});
  await apiFetch(`/coaching/${active.sessionId}/end`, { method: "POST", body: "{}" }).catch(() => {});
}

async function stopCoachByUser(): Promise<void> {
  const active = await getActiveCoaching();
  if (!active || active.stopped) return;
  if (active.mode === "voip") {
    await chrome.storage.local.set({ voip_stopped: { externalId: active.externalId ?? null, at: Date.now() } });
    await stopVoipCoach(active);
  } else if (active.mode === "tap") {
    await chrome.tabs.sendMessage(active.tabId, { type: "COACH_STOP_TAP" }).catch(() => {});
  }
}

async function handleVoipEvent(ev: { event: string; externalId?: string; contactPhone?: string; provider?: string }): Promise<void> {
  const active = await getActiveCoaching();

  if (ev.event === "call_started" || ev.event === "call_answered") {
    if (await stoppedByUser(ev.externalId)) return;
    if (active) return; // já tem coach rodando (ligação no navegador ou aviso repetido)
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    const { sessionId } = (await apiFetch("/coaching/start", { method: "POST", body: "{}" })) as { sessionId: string };
    await chrome.storage.local.set({
      coaching_session: { sessionId, tabId: tab?.id ?? -1, mode: "voip", externalId: ev.externalId, provider: ev.provider },
    });
    await setupOffscreenDocument();
    // Sem streamId da aba: o recorder grava só o microfone do SDR.
    await chrome.runtime.sendMessage({ type: "COACHING_START_RECORDING" }).catch(() => {});
    if (tab?.id) chrome.tabs.sendMessage(tab.id, { type: "VOIP_CALL_STARTED" }, { frameId: 0 }).catch(() => {});
    return;
  }

  if (ev.event === "call_ended") {
    if (await stoppedByUser(ev.externalId)) { await chrome.storage.local.remove(["voip_stopped"]); return; }
    if (active?.mode !== "voip") return;
    if (ev.externalId && active.externalId && ev.externalId !== active.externalId) return;
    await stopVoipCoach(active);
  }
}


// Frase pronta da transcrição contínua → Limo gera dicas (no máx. a cada 4 s) →
// balões na aba certa (a da ligação, ou a que o SDR está olhando se for VoIP).
async function sendCoachingText(speaker: "sdr" | "lead", text: string): Promise<void> {
  const active = await getActiveCoaching();
  if (!active?.sessionId || active.stopped || !text) return;
  const res = (await apiFetch(`/coaching/${active.sessionId}/text`, {
    method: "POST",
    body: JSON.stringify({ speaker, text }),
  }).catch(() => null)) as { tips?: unknown[] } | null;
  if (!res?.tips?.length || !(await stillListening(active.sessionId))) return;
  if (active.mode === "voip") {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (tab?.id) chrome.tabs.sendMessage(tab.id, { type: "COACHING_TIPS", tips: res.tips, voip: true }, { frameId: 0 }).catch(() => {});
  } else {
    chrome.tabs.sendMessage(active.tabId, { type: "COACHING_TIPS", tips: res.tips }).catch(() => {});
  }
}
