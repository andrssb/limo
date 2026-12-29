// Ponte universal do coach — lado da PÁGINA (world: MAIN, document_start).
//
// Todo discador que roda no navegador (VoIP web, discador de CRM, softphone
// WebRTC) usa as mesmas duas APIs: getUserMedia (microfone do SDR) e
// RTCPeerConnection (voz do cliente). Envolvendo as duas, percebemos a ligação
// em QUALQUER provedor, sem integração específica, e temos as duas vozes em
// trilhas separadas (diarização real, sem chute).
//
// Este script NÃO fala com o Limo: só conversa com o call-bridge (content script
// isolado) por window.postMessage. Ele só grava quando o bridge avisa que o coach
// está ativado neste site (o SDR autoriza uma vez por site).
//
// página → bridge:  { __limoTap: 1, type: "detected" }
//                   { __limoTap: 1, type: "started" }
//                   { __limoTap: 1, type: "live",  speaker, b64, mimeType }   (trecho avulso, p/ dicas)
//                   { __limoTap: 1, type: "part",  speaker, b64, mimeType }   (pedaço da gravação inteira)
//                   { __limoTap: 1, type: "stream", speaker, buf, mimeType } (250 ms, transcrição contínua)
//                   { __limoTap: 1, type: "ended", durationMs }
// bridge → página:  { __limoBridge: 1, type: "config", enabled: boolean }
//                   { __limoBridge: 1, type: "stop" }   (o SDR parou o coach nesta ligação)

(() => {
  const w = window as any;
  if (w.__limoCallTap) return;
  w.__limoCallTap = true;

  const LIVE_MS = 10_000;
  const END_GRACE_MS = 4_000;

  let enabled = false;
  // O SDR parou o coach nesta ligação: não religa nem pergunta até ela acabar.
  let stopped = false;
  // O site foi desativado no meio da ligação: só não pergunta de novo nela.
  let quiet = false;
  let localStream: MediaStream | null = null;
  const remoteTracks = new Set<MediaStreamTrack>();
  const peers = new Set<RTCPeerConnection>();

  let inCall = false;
  let startedAt = 0;
  let endTimer: ReturnType<typeof setTimeout> | null = null;
  let recorders: { stop: () => void }[] = [];

  const post = (msg: Record<string, unknown>) => window.postMessage({ __limoTap: 1, ...msg }, "*");

  window.addEventListener("message", (e) => {
    if (e.source !== window || !e.data?.__limoBridge) return;
    if (e.data.type === "config") {
      enabled = !!e.data.enabled;
      if (enabled && !inCall && !stopped && callLooksLive()) startCall();
      if (!enabled && inCall) { quiet = true; endCall(); scheduleEndCheck(); }
    }
    if (e.data.type === "stop" && inCall) { stopped = true; endCall(); scheduleEndCheck(); }
  });

  // ── Hooks ────────────────────────────────────────────────────────────────
  const md = navigator.mediaDevices;
  if (md?.getUserMedia) {
    const orig = md.getUserMedia.bind(md);
    md.getUserMedia = async (constraints?: MediaStreamConstraints) => {
      const stream = await orig(constraints);
      if (constraints?.audio && stream.getAudioTracks().length) localStream = stream;
      return stream;
    };
  }

  const OrigPC = w.RTCPeerConnection as typeof RTCPeerConnection | undefined;
  if (OrigPC) {
    const Wrapped = function (this: any, ...args: any[]) {
      const pc: RTCPeerConnection = new (OrigPC as any)(...args);
      peers.add(pc);
      pc.addEventListener("track", (ev: RTCTrackEvent) => {
        if (ev.track.kind !== "audio") return;
        remoteTracks.add(ev.track);
        ev.track.addEventListener("ended", () => { remoteTracks.delete(ev.track); scheduleEndCheck(); });
        maybeStart();
      });
      pc.addEventListener("connectionstatechange", () => {
        if (pc.connectionState === "connected") maybeStart();
        if (["closed", "failed", "disconnected"].includes(pc.connectionState)) {
          if (pc.connectionState === "closed") peers.delete(pc);
          scheduleEndCheck();
        }
      });
      // Discador que encerra com pc.close() sem disparar connectionstatechange.
      const origClose = pc.close.bind(pc);
      pc.close = () => { origClose(); peers.delete(pc); scheduleEndCheck(); };
      return pc;
    } as any;
    Wrapped.prototype = OrigPC.prototype;
    Object.setPrototypeOf(Wrapped, OrigPC);
    w.RTCPeerConnection = Wrapped;
    if (w.webkitRTCPeerConnection) w.webkitRTCPeerConnection = Wrapped;
  }

  // ── Estado da ligação ────────────────────────────────────────────────────
  function liveRemote(): MediaStreamTrack[] {
    return [...remoteTracks].filter((t) => t.readyState === "live");
  }
  function callLooksLive(): boolean {
    const connected = [...peers].some((p) => p.connectionState === "connected" || p.iceConnectionState === "connected" || p.iceConnectionState === "completed");
    return connected && liveRemote().length > 0;
  }

  function maybeStart() {
    if (inCall || stopped || !callLooksLive()) return;
    if (!enabled) { if (!quiet) post({ type: "detected" }); return; }
    startCall();
  }

  function scheduleEndCheck() {
    if (!inCall && !stopped && !quiet) return;
    if (endTimer) clearTimeout(endTimer);
    endTimer = setTimeout(() => {
      if (callLooksLive()) return;
      endCall();
      stopped = false; quiet = false; // a próxima ligação começa do zero
    }, END_GRACE_MS);
  }

  function pickMime(): string {
    return MediaRecorder.isTypeSupported("audio/webm;codecs=opus") ? "audio/webm;codecs=opus" : "audio/webm";
  }

  function toB64(buf: ArrayBuffer): string {
    const bytes = new Uint8Array(buf);
    let s = "";
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }

  // Duas gravações por voz: uma contínua (vira o arquivo da análise pós-ligação)
  // e uma que reinicia a cada 10 s (cada trecho é um arquivo completo, que a
  // transcrição consegue ler sozinho, para as dicas ao vivo).
  function tapStream(stream: MediaStream, speaker: "sdr" | "lead") {
    const mimeType = pickMime();
    const full = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 32_000 });
    full.ondataavailable = async (e) => {
      if (e.data.size) post({ type: "part", speaker, mimeType, b64: toB64(await e.data.arrayBuffer()) });
    };
    full.start(LIVE_MS);

    let live: MediaRecorder | null = null;
    let stopped = false;
    const cycle = () => {
      if (stopped) return;
      live = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 32_000 });
      live.ondataavailable = async (e) => {
        if (e.data.size > 2000) post({ type: "live", speaker, mimeType, b64: toB64(await e.data.arrayBuffer()) });
      };
      live.onstop = () => cycle();
      live.start();
      setTimeout(() => { try { live?.state === "recording" && live.stop(); } catch { /* ignore */ } }, LIVE_MS);
    };
    cycle();

    // Terceira gravação: pedaços de 250 ms para a transcrição contínua (o bridge
    // manda direto para o Deepgram; se não houver, ele simplesmente ignora).
    const fast = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 32_000 });
    fast.ondataavailable = async (e) => {
      if (!e.data.size) return;
      const buf = await e.data.arrayBuffer();
      window.postMessage({ __limoTap: 1, type: "stream", speaker, mimeType, buf }, "*", [buf]);
    };
    fast.start(250);

    recorders.push({
      stop: () => {
        stopped = true;
        try { fast.state === "recording" && fast.stop(); } catch { /* ignore */ }
        try { live?.state === "recording" && live.stop(); } catch { /* ignore */ }
        try { full.state === "recording" && full.stop(); } catch { /* ignore */ }
      },
    });
  }

  function startCall() {
    inCall = true;
    startedAt = Date.now();
    post({ type: "started" });
    const remote = liveRemote();
    if (remote.length) tapStream(new MediaStream(remote), "lead");
    const mic = localStream?.getAudioTracks().filter((t) => t.readyState === "live") ?? [];
    if (mic.length) tapStream(new MediaStream(mic), "sdr");
  }

  function endCall() {
    if (!inCall) return;
    inCall = false;
    recorders.forEach((r) => r.stop());
    recorders = [];
    // Espera o último pedaço da gravação contínua sair antes de avisar o fim.
    const durationMs = Date.now() - startedAt;
    setTimeout(() => post({ type: "ended", durationMs }), 800);
  }
})();
