import test, { mock } from "node:test";
import assert from "node:assert/strict";

// O coach ao vivo não faz parte do Start: a API recusa a sessão e o token de
// transcrição, sem gravar nada no banco nem chamar a Deepgram.
let plan = "start";
let inserts = 0;
const db = {
  select: () => ({ from: () => ({ where: () => ({ limit: async () => [{ plan }] }) }) }),
  insert: () => ({ values: () => ({ returning: async () => { inserts++; return [{ id: "s1" }]; } }) }),
};
const real = await import("@limo/db");
mock.module("@limo/db", { namedExports: { ...real, getDb: () => db } });
mock.module("../middleware/auth.js", { namedExports: { requireAuth: async (r: any) => { r.user = { id: "u1", teamId: "t1", role: "sdr" }; } } });

const { default: Fastify } = await import("fastify");
const { coachingRoutes } = await import("./coaching.js");
const app = Fastify();
await app.register(coachingRoutes);

for (const [p, allowed] of [["start", false], ["metrics", true], ["business", true], ["trial", true], ["tester", true]] as const) {
  test(`plano ${p}: coach ao vivo ${allowed ? "liberado" : "bloqueado"}`, async () => {
    plan = p; inserts = 0;
    assert.equal((await app.inject({ url: "/coaching/access" })).json().allowed, allowed);
    const start = await app.inject({ method: "POST", url: "/coaching/start", payload: {} });
    assert.equal(start.statusCode, allowed ? 201 : 403);
    assert.equal(inserts, allowed ? 1 : 0);
    if (!allowed) {
      assert.equal(start.json().code, "COACH_NOT_IN_PLAN");
      assert.equal((await app.inject({ url: "/coaching/stt-token" })).statusCode, 403);
    }
  });
}
