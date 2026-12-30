import test from "node:test";
import assert from "node:assert/strict";
import { PgDialect } from "drizzle-orm/pg-core";
import { samePerson } from "./garimpo.js";

test("contato é reconhecido por empresa e nome, não por cargo", () => {
  const { sql, params } = new PgDialect().sqlToQuery(samePerson("t1", "ACME LTDA", "ANA", "Souza")!);
  assert.deepEqual(params, ["t1", "ACME LTDA", "ana souza"]);
  assert.doesNotMatch(sql, /job_title/);
});
