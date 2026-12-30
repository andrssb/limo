// Ponte universal do coach — lado da EXTENSÃO (content script isolado).
//
// Recebe do call-tap (página) os eventos e o áudio da ligação e repassa para o
// background, que fala com o Limo. Mostra na tela:
//   • na 1ª ligação num site novo: "Ligação detectada. Ativar o coach neste site?"
//   • durante a ligação: um botão vermelho pulsando (o coach está ouvindo) e, ao
//     lado, balões curtos com as orientações, que somem sozinhos. O botão tem
//     "Parar" (só esta ligação) e "Desativar neste site" (as próximas também).
//
// Sites autorizados ficam em chrome.storage.local "coach_sites" (lista de hosts).

import { SttStream, type SttToken } from "../lib/stt-stream.js";

const host = location.hostname;
// Transcrição contínua: uma conexão por voz, abertas quando a ligação começa.
let stt: Partial<Record<"sdr" | "lead", SttStream>> = {};
function getSttToken(): Promise<SttToken | null> {
  // Cada conexão precisa de token novo (vale 30 s só para abrir).
  return chrome.runtime.sendMessage({ type: "STT_TOKEN" })
    .then((r: any) => (r?.success && r.data?.token ? (r.data as SttToken) : null))
    .catch(() => null);
}
function sttFor(speaker: "sdr" | "lead"): SttStream {
  return (stt[speaker] ??= new SttStream(speaker, getSttToken, (sp, text) => {
    chrome.runtime.sendMessage({ type: "CALL_TAP_TEXT", speaker: sp, text }).catch(() => {});
  }));
}
let enabled = false;
let root: ShadowRoot | null = null;
let rec: HTMLElement | null = null;
let bubbles: HTMLElement | null = null;
let prompt: HTMLElement | null = null;
// O discador pode estar num iframe do CRM: só o frame onde a ligação aconteceu
// mostra os balões (as dicas chegam para todos os frames da aba).
let hadCall = false;
let stopped = false; // o SDR parou: dicas que ainda chegarem são ignoradas

const toPage = (msg: Record<string, unknown>) => window.postMessage({ __limoBridge: 1, ...msg }, "*");

async function loadEnabled() {
  const { coach_sites, accessToken } = await chrome.storage.local.get(["coach_sites", "accessToken"]);
  // Sem login no Limo o coach não liga (o áudio não teria para onde ir).
  enabled = !!accessToken && Array.isArray(coach_sites) && coach_sites.includes(host);
  if (!enabled && hadCall) stopped = true; // desativado (ou saiu da conta) no meio da ligação
  toPage({ type: "config", enabled });
}

chrome.storage.onChanged.addListener((ch) => {
  if (ch.coach_sites || ch.accessToken) loadEnabled();
});

window.addEventListener("message", (e) => {
  if (e.source !== window || !e.data?.__limoTap) return;
  const m = e.data;
  switch (m.type) {
    case "detected":
      if (!enabled) offerCoach().catch(() => {});
      break;
    case "started":
      hadCall = true;
      stopped = false;
      Object.values(stt).forEach((x) => x?.close());
      stt = {};
      chrome.runtime.sendMessage({ type: "CALL_TAP_STARTED", url: location.href }).catch(() => {});
      showRec("Coach ouvindo", "tap");
      break;
    case "stream":
      if (m.buf instanceof ArrayBuffer) sttFor(m.speaker).send(m.buf);
      break;
    case "live":
      // Com a transcrição contínua valendo, o trecho de 10 s não é mandado
      // (evita pagar duas vezes). Se ela falhar, volta o modo antigo sozinho.
      if (stt[m.speaker as "sdr" | "lead"]?.active) break;
      chrome.runtime.sendMessage({ type: "CALL_TAP_LIVE", speaker: m.speaker, b64: m.b64, mimeType: m.mimeType }).catch(() => {});
      break;
    case "part":
      chrome.runtime.sendMessage({ type: "CALL_TAP_PART", speaker: m.speaker, b64: m.b64, mimeType: m.mimeType }).catch(() => {});
      break;
    case "ended":
      Object.values(stt).forEach((x) => x?.close());
      stt = {};
      chrome.runtime.sendMessage({ type: "CALL_TAP_ENDED", durationMs: m.durationMs }).catch(() => {});
      hideRec();
      break;
  }
});

chrome.runtime.onMessage.addListener((msg) => {
  const top = window.top === window;
  if (msg?.type === "COACHING_TIPS" && Array.isArray(msg.tips)) {
    // Ligação pelo VoIP (fora do navegador): mostra na aba que o SDR está olhando.
    if (msg.voip) { if (top) { showRec("Coach ouvindo (VoIP)", "voip"); msg.tips.forEach(showTip); } }
    else if (hadCall && !stopped) msg.tips.forEach(showTip);
  }
  // O servidor recusou (plano sem coach ao vivo): para de captar e explica.
  if (msg?.type === "COACH_BLOCKED" && hadCall && !stopped) {
    stopTap();
    showTip({ label: "Coach indisponível", content: msg.message });
  }
  if (msg?.type === "COACH_STOP_TAP") stopTap(); // "Parar" clicado no painel lateral
  if (msg?.type === "VOIP_CALL_STARTED" && top) showRec("Coach ouvindo (VoIP)", "voip");
  if (msg?.type === "VOIP_CALL_ENDED" && top) hideRec();
});

// ── Interface (Shadow DOM, não mexe no CSS do discador) ─────────────────────
function ensureRoot(): ShadowRoot {
  if (root) return root;
  const holder = document.createElement("div");
  holder.id = "limo-coach-bridge";
  holder.style.cssText = "position:fixed;right:18px;bottom:18px;z-index:2147483647;";
  (document.body ?? document.documentElement).appendChild(holder);
  root = holder.attachShadow({ mode: "open" });
  root.innerHTML = `
    <style>
      *{box-sizing:border-box;font-family:Inter,system-ui,sans-serif}
      .wrap{display:flex;flex-direction:column;align-items:flex-end;gap:8px}
      .bubbles{display:flex;flex-direction:column;align-items:flex-end;gap:6px;max-width:280px}
      .bubble{background:#fff;color:#111827;border:1px solid #e5e7eb;border-left:3px solid #84cc16;border-radius:10px;
        padding:8px 10px;font-size:12px;line-height:1.4;box-shadow:0 4px 14px rgba(0,0,0,.12);animation:in .2s ease-out}
      .bubble b{display:block;font-size:10px;text-transform:uppercase;letter-spacing:.04em;color:#6b7280;margin-bottom:2px}
      .rec{display:flex;align-items:center;gap:6px;background:#111827;color:#fff;border-radius:999px;padding:6px 10px 6px 8px;
        font-size:11px;font-weight:600;box-shadow:0 4px 14px rgba(0,0,0,.2)}
      .rec button{padding:3px 8px;font-size:11px;border-radius:999px;background:#374151;color:#fff}
      .rec button.stop{background:#ef4444}
      .dot{width:10px;height:10px;border-radius:50%;background:#ef4444;animation:pulse 1.4s infinite}
      .prompt{background:#fff;border:1px solid #e5e7eb;border-radius:12px;padding:12px;width:250px;font-size:12px;color:#111827;
        box-shadow:0 6px 18px rgba(0,0,0,.15)}
      .prompt p{margin:0 0 10px;line-height:1.45}
      .row{display:flex;gap:6px;justify-content:flex-end}
      button{border:0;border-radius:8px;padding:6px 10px;font-size:12px;font-weight:600;cursor:pointer}
      .yes{background:#84cc16;color:#111827}.no{background:#f3f4f6;color:#374151}
      @keyframes pulse{0%{box-shadow:0 0 0 0 rgba(239,68,68,.6)}70%{box-shadow:0 0 0 8px rgba(239,68,68,0)}100%{box-shadow:0 0 0 0 rgba(239,68,68,0)}}
      @keyframes in{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}
    </style>
    <div class="wrap"><div class="bubbles"></div></div>`;
  bubbles = root.querySelector(".bubbles");
  return root;
}

// Só oferece a quem tem o coach no plano. Se a consulta falhar, oferece: quem
// decide de verdade é o servidor, ao iniciar.
async function offerCoach() {
  if (prompt) return;
  const r: any = await chrome.runtime.sendMessage({ type: "COACH_ACCESS" }).catch(() => null);
  if (r?.success && r.data?.allowed === false) return;
  showPrompt();
}

function showPrompt() {
  if (prompt) return;
  const r = ensureRoot();
  prompt = document.createElement("div");
  prompt.className = "prompt";
  prompt.innerHTML = `<p><strong>Limo</strong>: ligação detectada. Ativar o coach neste site? Ele ouve as duas vozes e mostra orientações durante as próximas ligações.</p>
    <div class="row"><button class="no">Agora não</button><button class="yes">Ativar</button></div>`;
  r.querySelector(".wrap")!.appendChild(prompt);
  prompt.querySelector(".no")!.addEventListener("click", () => { prompt?.remove(); prompt = null; });
  prompt.querySelector(".yes")!.addEventListener("click", async () => {
    const { coach_sites } = await chrome.storage.local.get(["coach_sites"]);
    const list = Array.isArray(coach_sites) ? coach_sites : [];
    if (!list.includes(host)) list.push(host);
    await chrome.storage.local.set({ coach_sites: list });
    prompt?.remove(); prompt = null;
    await loadEnabled(); // a página começa a gravar se a ligação ainda estiver no ar
  });
}

// Para só nesta ligação. O que já foi gravado até aqui segue para a análise.
function stopTap() {
  if (!hadCall || stopped) return;
  stopped = true;
  toPage({ type: "stop" });
  hideRec();
}

async function disableSite() {
  const { coach_sites } = await chrome.storage.local.get(["coach_sites"]);
  const list = Array.isArray(coach_sites) ? coach_sites : [];
  stopTap();
  // O storage.onChanged avisa todas as abas e frames deste site.
  await chrome.storage.local.set({ coach_sites: list.filter((h) => h !== host) });
  showTip({ label: "Coach desativado", content: "O coach não liga mais sozinho neste site. Na próxima ligação, o Limo pergunta antes." });
}

function showRec(label: string, mode: "tap" | "voip") {
  const r = ensureRoot();
  if (rec) return;
  rec = document.createElement("div");
  rec.className = "rec";
  rec.title = "O coach do Limo está acompanhando esta ligação";
  rec.innerHTML = `<span class="dot"></span><span class="lbl"></span><button class="stop">Parar</button>${mode === "tap" ? `<button class="off">Desativar neste site</button>` : ""}`;
  rec.querySelector(".lbl")!.textContent = label;
  rec.querySelector(".stop")!.addEventListener("click", () => {
    if (mode === "tap") { stopTap(); return; }
    chrome.runtime.sendMessage({ type: "COACH_STOP" }).catch(() => {});
    hideRec();
  });
  rec.querySelector(".off")?.addEventListener("click", () => { disableSite().catch(() => {}); });
  r.querySelector(".wrap")!.appendChild(rec);
}

function hideRec() {
  rec?.remove(); rec = null;
}

const TIP_LABELS: Record<string, string> = {
  question: "Pergunta", technique: "Técnica", objection: "Objeção", mirror: "Espelhamento", close: "Próximo passo",
};

// Balão curto: título (ex.: "Espelhamento") + o que fazer agora. Some em 20 s.
function showTip(t: any) {
  ensureRoot();
  if (!bubbles) return;
  const text = String(t?.content ?? t?.text ?? "").trim();
  if (!text) return;
  const el = document.createElement("div");
  el.className = "bubble";
  if (t?.urgency === "high") el.style.borderLeftColor = "#ef4444";
  const title = String(t?.label ?? TIP_LABELS[t?.type] ?? "").trim();
  el.innerHTML = title ? `<b></b><span></span>` : `<span></span>`;
  if (title) el.querySelector("b")!.textContent = title;
  el.querySelector("span")!.textContent = text;
  bubbles.appendChild(el);
  while (bubbles.children.length > 3) bubbles.firstElementChild?.remove();
  setTimeout(() => el.remove(), 20_000);
}

loadEnabled();
