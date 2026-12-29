// Offscreen recorder — captura os DOIS lados da conversa em trilhas separadas:
//   • SDR  = microfone (getUserMedia)
//   • lead = áudio da aba (tabCapture, via streamId entregue pelo background)
// Faz DUAS coisas com cada trilha:
//   1) envia chunks de 10s rotulados → coaching AO VIVO (tips em tempo real)
//   2) ACUMULA a gravação inteira → ao encerrar, sobe as trilhas completas e
//      manda as URLs pro background, que cria a call (/calls/ingest) p/ a
//      ANÁLISE PÓS-CALL com diarização real (Fase 0 + item 5).
//
// Mensagens:
//   background → offscreen: { type: "COACHING_START_RECORDING", tabStreamId }
//                           { type: "COACHING_STOP_RECORDING" }
//   offscreen → background: { type: "COACHING_AUDIO_CHUNK", speaker, data, mimeType }  (ao vivo)
//                           { type: "COACHING_RECORDING_STARTED" }
//                           { type: "COACHING_MIC_ERROR", error }
//                           { type: "COACHING_FULL_TRACKS", sdrAudioUrl, leadAudioUrl?, durationMs }

import { SttStream, type SttToken } from "../lib/stt-stream.js";

const API_BASE = "https://api.limoapp.com.br/v1";

async function getSttToken(): Promise<SttToken | null> {
  const r = await chrome.runtime.sendMessage({ type: "STT_TOKEN" }).catch(() => null);
  return r?.success && r.data?.token ? (r.data as SttToken) : null;
}

interface Track {
  recorder: MediaRecorder;
  stream: MediaStream;
  speaker: "sdr" | "lead";
  mimeType: string;
  chunks: Blob[]; // gravação completa acumulada
  fast?: MediaRecorder; // pedaços de 250 ms para a transcrição contínua
  stt?: SttStream;
}

let micTrack: Track | null = null;
let tabTrack: Track | null = null;
let audioCtx: AudioContext | null = null;
let startedAt = 0;
let run = 0; // muda a cada início/parada: um início lento não grava depois do "Parar"

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === "COACHING_START_RECORDING") startRecording(msg.tabStreamId);
  if (msg.type === "COACHING_STOP_RECORDING") stopRecording();
});

function pickMime(): string {
  return MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
    ? "audio/webm;codecs=opus"
    : "audio/webm";
}

function makeTrack(stream: MediaStream, speaker: "sdr" | "lead", mimeType: string): Track {
  const recorder = new MediaRecorder(stream, { mimeType });
  const chunks: Blob[] = [];
  recorder.ondataavailable = async (e) => {
    if (e.data.size === 0) return;
    chunks.push(e.data); // acumula p/ a gravação completa
    if (e.data.size < 500) return;
    // Com a transcrição contínua valendo, o trecho de 10 s não vai (evita pagar
    // duas vezes); se ela falhar, volta este modo sozinho.
    if (stt.active) return;
    // chunk ao vivo (tips em tempo real)
    const buffer = await e.data.arrayBuffer();
    chrome.runtime.sendMessage({
      type: "COACHING_AUDIO_CHUNK",
      speaker,
      data: Array.from(new Uint8Array(buffer)),
      mimeType,
    });
  };
  recorder.start(10000); // chunks de 10s

  const stt = new SttStream(speaker, getSttToken, (sp, text) => {
    chrome.runtime.sendMessage({ type: "COACHING_TEXT", speaker: sp, text }).catch(() => {});
  });
  const fast = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 32_000 });
  fast.ondataavailable = async (e) => { if (e.data.size) stt.send(await e.data.arrayBuffer()); };
  fast.start(250);
  return { recorder, stream, speaker, mimeType, chunks, fast, stt };
}

async function startRecording(tabStreamId?: string) {
  const mimeType = pickMime();
  startedAt = Date.now();
  const mine = ++run;
  try {
    // ── SDR: microfone ──────────────────────────────────────────────────────
    const micStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    if (mine !== run) { micStream.getTracks().forEach((t) => t.stop()); return; }
    micTrack = makeTrack(micStream, "sdr", mimeType);

    // ── Lead: áudio da aba (se o background mandou um streamId) ──────────────
    if (tabStreamId) {
      const tabStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: tabStreamId },
        },
      } as any);
      if (mine !== run) { tabStream.getTracks().forEach((t) => t.stop()); return; }

      // tabCapture silencia a aba por padrão — repassamos o áudio de volta pros
      // alto-falantes pra que o usuário continue ouvindo a chamada normalmente.
      audioCtx = new AudioContext();
      audioCtx.createMediaStreamSource(tabStream).connect(audioCtx.destination);

      tabTrack = makeTrack(tabStream, "lead", mimeType);
    }

    chrome.runtime.sendMessage({ type: "COACHING_RECORDING_STARTED" });
  } catch (err: any) {
    if (mine !== run) return;
    await stopRecording(false);
    chrome.runtime.sendMessage({ type: "COACHING_MIC_ERROR", error: err?.message ?? String(err) });
  }
}

/** Para o recorder e resolve quando o último chunk chegou (evento onstop). */
function stopTrack(track: Track | null): Promise<Track | null> {
  return new Promise((resolve) => {
    if (!track) return resolve(null);
    try { track.fast?.state === "recording" && track.fast.stop(); } catch { /* ignore */ }
    track.stt?.close();
    track.recorder.onstop = () => resolve(track);
    try {
      if (track.recorder.state !== "inactive") track.recorder.stop();
      else resolve(track);
    } catch {
      resolve(track);
    }
  });
}

async function stopRecording(notify = true) {
  run++;
  const durationMs = startedAt ? Date.now() - startedAt : 0;

  const [sdr, lead] = await Promise.all([stopTrack(micTrack), stopTrack(tabTrack)]);

  // Encerra as trilhas de mídia e o passthrough de áudio
  micTrack?.stream.getTracks().forEach((t) => t.stop());
  tabTrack?.stream.getTracks().forEach((t) => t.stop());
  try { await audioCtx?.close(); } catch { /* ignore */ }
  micTrack = null; tabTrack = null; audioCtx = null; startedAt = 0;

  // Sobe as gravações completas e avisa o background pra criar a call pós-call.
  await uploadFullTracks(sdr, lead, durationMs, notify);
}

async function uploadFullTracks(sdr: Track | null, lead: Track | null, durationMs: number, notify: boolean) {
  let sdrAudioUrl: string | null = null;
  let leadAudioUrl: string | null = null;
  try {
    sdrAudioUrl = sdr && sdr.chunks.length ? await uploadTrack(sdr) : null;
    leadAudioUrl = lead && lead.chunks.length ? await uploadTrack(lead) : null;
  } catch { /* upload best-effort: a sessão ao vivo já foi entregue */ }
  // Avisa mesmo sem gravação: o background precisa soltar a sessão, senão a
  // próxima ligação do VoIP não liga o coach.
  if (sdrAudioUrl || leadAudioUrl || (notify && durationMs)) {
    chrome.runtime.sendMessage({ type: "COACHING_FULL_TRACKS", sdrAudioUrl, leadAudioUrl, durationMs });
  }
}

async function uploadTrack(track: Track): Promise<string | null> {
  const blob = new Blob(track.chunks, { type: track.mimeType });
  if (blob.size < 1000) return null;

  const token = await getToken();
  const form = new FormData();
  form.append("audio", blob, `${track.speaker}.webm`);

  const res = await fetch(`${API_BASE}/calls/upload`, {
    method: "POST",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });
  if (!res.ok) return null;
  const data = (await res.json()) as { url?: string };
  return data.url ?? null;
}

// Documento offscreen só tem chrome.runtime: o token vem do background.
async function getToken(fresh = false): Promise<string | null> {
  const r = await chrome.runtime.sendMessage({ type: fresh ? "GET_FRESH_TOKEN" : "GET_AUTH_TOKEN" }).catch(() => null);
  return r?.data?.accessToken ?? null;
}

// ─── Ponte de eventos (parte 2): avisos do VoIP em tempo real ────────────────
// Fica conectado em /voip/live. Quando o VoIP/softphone do cliente avisa o Limo
// que uma ligação deste SDR começou ou terminou, o background liga/desliga o
// coach só com o microfone (a ligação não passa pelo navegador).
let live: EventSource | null = null;
let retryMs = 5_000;

async function connectLive(fresh = false): Promise<void> {
  live?.close(); live = null;
  const token = await getToken(fresh);
  if (!token) { setTimeout(() => connectLive(), 60_000); return; }
  live = new EventSource(`${API_BASE}/voip/live?token=${encodeURIComponent(token)}`);
  live.addEventListener("ready", () => { retryMs = 5_000; });
  live.addEventListener("call", (e) => {
    try { chrome.runtime.sendMessage({ type: "VOIP_CALL_EVENT", ev: JSON.parse((e as MessageEvent).data) }); } catch { /* ignore */ }
  });
  live.onerror = () => {
    live?.close(); live = null;
    setTimeout(() => connectLive(true), retryMs);
    retryMs = Math.min(retryMs * 2, 60_000);
  };
}

connectLive();
