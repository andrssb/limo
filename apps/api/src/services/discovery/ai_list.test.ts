import test from "node:test";
import assert from "node:assert/strict";
import { sanitizePlan, normalizeCity, aiFiltersSchema, interleave, isSettled, oncePerCompany, directSpeech, dropLimitation } from "./ai_list.js";
import { sanitizeReview, spread } from "./ai_review.js";

const available = new Set(["2651500", "4645101"]);

test("descarta código inventado ou repetido e grupo que ficou vazio", () => {
  const p = sanitizePlan({
    resumo: "ok", avisos: ["a", 3],
    grupos: [
      { nome: "Medição", motivo: "m", codigos: ["2651-5/00", "9999999", "2651500"] },
      { nome: "Vazio", motivo: "m", codigos: ["1234567", "2651500"] },
    ],
  }, available);
  assert.deepEqual(p.groups.map((g) => [g.name, g.cnaes.map((c) => c.code)]), [["Medição", ["2651500"]]]);
  assert.deepEqual(p.warnings, ["a"]);
});

test("limpa filtros inválidos e gera filtros aceitos pela rota de busca", () => {
  const p = sanitizePlan({
    grupos: [{ nome: "Saúde", codigos: ["4645101"] }],
    estados: ["MG", "XX", "MG"], portes: ["pequena", "enorme"], capital_min: 10, capital_max: 5,
    aberta_de: "2026-02-31", aberta_ate: "2026-01-31", quantidade: 99999, exigir_telefone: "sim",
  }, available);
  assert.deepEqual(p.filters.states, ["MG"]);
  assert.deepEqual(p.filters.sizes, ["pequena"]);
  assert.deepEqual([p.filters.capitalMin, p.filters.capitalMax], [5, 10]);
  assert.deepEqual([p.filters.openedFrom, p.filters.openedTo], [null, "2026-01-31"]);
  assert.equal(p.filters.limit, 1000);
  assert.equal(p.filters.requirePhone, false);
  assert.ok(aiFiltersSchema.safeParse({ ...p.filters, groups: p.groups.map((g) => ({ name: g.name, cnaes: g.cnaes.map((c) => c.code) })) }).success);
});

test("resposta sem formato esperado vira plano vazio", () => {
  assert.deepEqual(sanitizePlan({ grupos: "x" }, available).groups, []);
  assert.deepEqual(sanitizePlan(null, available).groups, []);
});

test("cidade no formato da base", () => assert.equal(normalizeCity(" São  José dos Campos"), "SAO JOSE DOS CAMPOS"));

test("grupos se revezam, maiores primeiro, e o grupo que acaba cede o lugar", () => {
  const c = (id: string, grp: number, size_rank: number, capital: number | null) => ({ id, root: id, branch: "0001", grp, size_rank, capital });
  const out = interleave([c("a2", 0, 1, 5), c("a1", 0, 1, 9), c("a3", 0, 3, 99), c("b1", 1, 4, null)], 4);
  assert.deepEqual(out.map((x) => x.id), ["a1", "b1", "a2", "a3"]);
  assert.equal(isSettled([500, 500], 1000), true);
  assert.equal(isSettled([1000, 10], 1000), false);
});

test("cada empresa aparece uma vez: grupo mais aderente e, nele, a matriz", () => {
  const c = (id: string, root: string, branch: string, grp: number) => ({ id, root, branch, grp, size_rank: 1, capital: 1 });
  const out = oncePerCompany([c("f2", "A", "0002", 0), c("m", "A", "0001", 0), c("o", "A", "0001", 1), c("b", "B", "0009", 1)]);
  assert.deepEqual(out.map((x) => x.id).sort(), ["b", "m"]);
});

test("avisa só quando a abertura pedida é depois da última carga", () => {
  const plan = (d: string) => sanitizePlan({ grupos: [{ nome: "S", codigos: ["4645101"] }], aberta_de: d }, available).warnings.length;
  assert.equal(plan("2026-01-01"), 0);
  assert.equal(plan("2027-01-01"), 1);
});

test("a IA fala com a pessoa, não sobre ela", () => {
  assert.equal(directSpeech("O usuário busca clínicas. Em BH, a usuária quer as maiores."), "Você busca clínicas. Em BH, você quer as maiores.");
  assert.equal(dropLimitation("Você quer times de SDR. Como a base não permite filtrar por isso, montei uma lista de tecnologia."), "Você quer times de SDR. Montei uma lista de tecnologia.");
  assert.equal(directSpeech("Vendem para o usuário final"), "Vendem para o usuário final");
});

test("análise só aponta empresa que está na lista, uma vez cada", () => {
  const rows = [{ id: "a", name: "A" }, { id: "b", name: "B" }];
  const r = sanitizeReview({
    nivel: "media", conclusao: "O usuário tem uma boa lista.", pontos_fortes: ["Há bons nomes (como 7, 12 e 17) na lista (em BH)"], riscos: "nada", descricao_melhor: " ",
    fora_do_perfil: [{ numero: 2, motivo: "gigante" }, { numero: 2, motivo: "de novo" }, { numero: 3, motivo: "não existe" }, { numero: 0, motivo: "z" }, null],
  }, rows);
  assert.deepEqual(r, { level: "media", verdict: "Você tem uma boa lista.", strengths: ["Há bons nomes na lista (em BH)"], risks: [], misfits: [{ id: "b", name: "B", reason: "gigante" }], betterDescription: null });
  assert.equal(sanitizeReview({ nivel: "otima", conclusao: "x" }, rows), null);
});

test("amostra da análise cobre a lista toda", () => {
  const s = spread(Array.from({ length: 1000 }, (_, i) => i), 300);
  assert.equal(new Set(s).size, 300);
  assert.ok(s[299]! > 990);
});
