import OpenAI from "openai";
import { config } from "../config.js";

// Groq is OpenAI-compatible — same SDK, different baseURL + key
export const groq = new OpenAI({
  apiKey:  config.GROQ_API_KEY,
  baseURL: "https://api.groq.com/openai/v1",
});

// gpt-oss é modelo de raciocínio: sem reasoning_effort baixo ele gasta o
// max_tokens pensando e devolve content vazio. Aplicado a TODA chamada do
// cliente (inclusive as diretas em lists/companies/company_site/persona_finder).
const rawCreate = groq.chat.completions.create.bind(groq.chat.completions);
(groq.chat.completions as any).create = (body: any, options?: any) =>
  rawCreate(
    String(body?.model ?? "").startsWith("openai/gpt-oss") && body.reasoning_effort == null
      ? { ...body, reasoning_effort: "low" }
      : body,
    options,
  );

// Model aliases. Os Llama 3.1-8b/3.3-70b foram retirados da Groq (404 em 12/2026).
export const MODELS = {
  fast:    "openai/gpt-oss-20b",         // fast, cheap — coaching tips, summaries
  smart:   "openai/gpt-oss-120b",        // best — call analysis, reports, chat
  whisper: "whisper-large-v3-turbo",     // transcription
} as const;
