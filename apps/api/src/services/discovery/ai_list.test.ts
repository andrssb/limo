import test from "node:test";
import assert from "node:assert/strict";
import { sanitizePlan, normalizeCity, aiFiltersSchema, interleave, isSettled, oncePerCompany } from "./ai_list.js";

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
