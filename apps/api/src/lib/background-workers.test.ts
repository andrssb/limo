import test from "node:test";
import assert from "node:assert/strict";
import { parseBackgroundWorkers } from "./background-workers.js";

Object.assign(process.env, {
  STORAGE_ENDPOINT: "http://minio:9000", STORAGE_BUCKET: "limo-audio",
  STORAGE_ACCESS_KEY: "k", STORAGE_SECRET_KEY: "s",
});
const { readableAudioUrl } = await import("./storage.js");
const base = "http://minio:9000/limo-audio/calls";

test("sem configuração nenhum worker liga", () => {
  assert.deepEqual(parseBackgroundWorkers(undefined), { enabled: [], unknown: [] });
});

test("liga só os pedidos e aponta nome errado", () => {
  assert.deepEqual(parseBackgroundWorkers(" garimpo, call-process,crm-sync"),
    { enabled: ["garimpo", "call-process"], unknown: ["crm-sync"] });
});

test("gravação do próprio usuário recebe URL assinada", async () => {
  assert.match(await readableAudioUrl(`${base}/u1/recordings/a.webm`, "u1"), /X-Amz-Signature=/);
});

test("gravação de outro usuário e URL externa não são assinadas", async () => {
  for (const url of [`${base}/u2/recordings/a.webm`, `${base}/u1/../u2/a.webm`, `${base}/u1/%2e%2e/u2/a.webm`, "https://voip.exemplo.com/a.mp3"]) {
    assert.equal(await readableAudioUrl(url, "u1"), url);
  }
});
