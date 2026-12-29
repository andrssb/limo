// Transcrição contínua (Deepgram) de UMA voz. Abre um WebSocket direto com o
// Deepgram usando o token de 30 s que a API do Limo emite (/coaching/stt-token)
// e recebe as frases prontas em ~1-2 s. Cada voz (SDR e cliente) tem a sua
// conexão, então sabemos quem falou sem adivinhar.
//
// O áudio chega em pedaços de 250 ms de um MediaRecorder (webm/opus). O 1º
// pedaço tem o cabeçalho do arquivo, por isso tudo que chega antes de a conexão
// abrir fica na fila e sai na ordem.

export interface SttToken { token: string; url: string }

export class SttStream {
  private ws: WebSocket | null = null;
  private queue: ArrayBuffer[] = [];
  private keepAlive: ReturnType<typeof setInterval> | null = null;
  state: "idle" | "opening" | "open" | "failed" | "closed" = "idle";

  constructor(
    private speaker: "sdr" | "lead",
    private getToken: () => Promise<SttToken | null>,
    private onFinal: (speaker: "sdr" | "lead", text: string) => void,
  ) {}

  /** true enquanto a transcrição contínua está valendo para esta voz. */
  get active(): boolean {
    return this.state === "opening" || this.state === "open";
  }

  send(buf: ArrayBuffer): void {
    if (this.state === "failed" || this.state === "closed") return;
    if (this.state === "idle") void this.open();
    if (this.state === "open" && this.ws?.readyState === WebSocket.OPEN) this.ws.send(buf);
    else this.queue.push(buf);
  }

  private async open(): Promise<void> {
    this.state = "opening";
    const tk = await this.getToken().catch(() => null);
    if (!tk || this.state !== "opening") { this.fail(); return; }
    try {
      this.ws = new WebSocket(tk.url, ["bearer", tk.token]);
    } catch { this.fail(); return; }
    this.ws.binaryType = "arraybuffer";
    this.ws.onopen = () => {
      this.state = "open";
      for (const b of this.queue) this.ws!.send(b);
      this.queue = [];
      this.keepAlive = setInterval(() => {
        try { this.ws?.send(JSON.stringify({ type: "KeepAlive" })); } catch { /* ignore */ }
      }, 8_000);
    };
    this.ws.onmessage = (e) => {
      try {
        const j = JSON.parse(typeof e.data === "string" ? e.data : "");
        if (j?.type !== "Results" || !j.is_final) return;
        const text = String(j.channel?.alternatives?.[0]?.transcript ?? "").trim();
        if (text) this.onFinal(this.speaker, text);
      } catch { /* ignore */ }
    };
    this.ws.onerror = () => { if (this.state !== "closed") this.fail(); };
    this.ws.onclose = () => { if (this.state === "open" || this.state === "opening") this.fail(); };
  }

  private fail(): void {
    this.state = "failed";
    this.cleanup();
  }

  close(): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      try { this.ws.send(JSON.stringify({ type: "CloseStream" })); } catch { /* ignore */ }
    }
    this.state = "closed";
    this.cleanup();
  }

  private cleanup(): void {
    if (this.keepAlive) clearInterval(this.keepAlive);
    this.keepAlive = null;
    this.queue = [];
    const ws = this.ws;
    this.ws = null;
    if (ws) setTimeout(() => { try { ws.close(); } catch { /* ignore */ } }, 1_500);
  }
}
