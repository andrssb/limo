import test from "node:test";
import assert from "node:assert/strict";
import { brandName, companyKeys, roleAtCompany } from "./company_brand.js";
import { scoreAdherence } from "./persona_finder.js";
import { generateEmailCandidates } from "../email.js";
import { extractRawPhones, extractWhatsAppLinks, normalisePhone } from "./phone_extractor.js";
import { renderMode } from "../../crawler/render.js";
import { rootDomain, siteIsBrandExactly } from "../../discovery/site_finder.js";

const tokens = companyKeys("ACME SOLUCOES TECNOLOGICAS S.A.");
const person = (jobTitle: string, snippet = "", company?: string, linkedinUrl = "https://br.linkedin.com/in/x") =>
  roleAtCompany({ firstName: "Ana", lastName: "Souza", jobTitle, snippet, company, linkedinUrl }, tokens);

test("marca curta sai da razão social e o nome fantasia tem prioridade", () => {
  assert.equal(brandName("ACME SOLUCOES TECNOLOGICAS S.A."), "Acme");
  assert.equal(brandName("ROCHA AZUL SERVICOS DE MIDIA LTDA"), "Rocha Azul");
  assert.equal(brandName("XPTO PARTICIPACOES LTDA", "Loja Boa Ltda"), "Loja Boa");
  assert.equal(brandName("TECNOLOGIA LTDA"), "Tecnologia");
});

test("cargo só vale quando a pessoa está nesta empresa", () => {
  assert.equal(person("Diretor Comercial", "", "Acme"), "Diretor Comercial");
  assert.equal(person("Diretora Comercial na Acme"), "Diretora Comercial");
  assert.equal(person("Gerente Comercial na Outra Locadora", "Antes: Acme"), null);
  assert.equal(person("Gerente Comercial", "Antes: Acme", "Outra Empresa"), null);
  assert.equal(person("Acme", "Diretora Comercial na Acme · 500 conexões"), "Diretora Comercial");
  assert.equal(person("Diretor Comercial", "", "Acme", "https://no.linkedin.com/in/x"), null);
});

test("aderência compara palavras inteiras, área e nível", () => {
  const roles = ["Diretor Comercial", "Diretor de Vendas", "CCO", "CIO", "CTO"];
  assert.equal(scoreAdherence("Diretor Comercial", roles), 100);
  assert.equal(scoreAdherence("Diretor Comercial e Marketing", roles), 85);
  assert.ok(scoreAdherence("Coordenador Comercial", roles) >= 40);
  for (const t of ["", "Diretor", "Diretor de Negócios Sociais", "Assistente Comercial", "Assistente do Diretor Comercial", "Arquitecto"])
    assert.ok(scoreAdherence(t, roles) < 40, t);
  assert.equal(scoreAdherence("Analista de Compras", ["Analista de Compras"]), 100);
});

test("e-mail deduzido usa o último sobrenome", () => {
  assert.equal(generateEmailCandidates("Ana", "Teixeira da Costa Filho", "acme.com")[0], "ana.costa@acme.com");
  assert.equal(generateEmailCandidates("Ana", "Neto", "acme.com")[0], "ana.neto@acme.com");
  assert.deepEqual(generateEmailCandidates("Ana", "", "acme.com"), ["ana@acme.com"]);
});

test("busca pela marca solta recusa homônimos", () => {
  const names = ["ROCK CONTENT SERVICOS LTDA"];
  assert.ok(siteIsBrandExactly("rockcontent.com", names));
  assert.ok(!siteIsBrandExactly("rockinrio.com", names));
  assert.ok(siteIsBrandExactly("acme.com.br", ["ACME SOLUCOES S.A."]));
});

test("só citar a empresa não prova vínculo atual", () => {
  assert.equal(person("Gerente Comercial", "Gerente Comercial ... Acme. Emitido em nov. de 2020. Ver credencial"), null);
  assert.equal(person("Gerente Comercial", "Acme. mar. de 2012 - mai. de 2014 2 anos"), null);
  assert.equal(person("Gerente de Relacionamento", "Experiência ; Gerente comercial. Acme. jun. de 2020 ; Supervisor. Acme. jan. de 2019 ;"), "Gerente comercial");
  assert.equal(person("Coordenadora de Projetos", "Coordenadora de Projetos · Experiência: Acme - Tecnologia · Localidade: Belo Horizonte"), "Coordenadora de Projetos");
  assert.equal(roleAtCompany({ firstName: "drogaria", lastName: "bem do povo bem do povo", jobTitle: "Gerente", snippet: "Experiência: Acme ·", company: "Acme" }, tokens), null);
});

test("palavra curta ou comum só identifica a empresa junto da segunda", () => {
  assert.deepEqual(companyKeys("ROCK CONTENT SERVICOS DE MIDIA LTDA"), ["rock content"]);
  assert.deepEqual(companyKeys("GERENCIANET PAGAMENTOS DO BRASIL LTDA"), ["gerencianet"]);
});

test("telefone vem de texto ou link, nunca de ID no código da página", () => {
  const html = `<script>var id=2817986504,x="17 98637-6644"</script><img src="/a/28179865051.png"><p>Ligue (31) 3333-4567 ou 31 98888-7766</p><a href="tel:+553132221100">x</a> pedido 5517986376644 em 2026-12-30`;
  assert.deepEqual(extractRawPhones(html), ["+553132221100", "+553133334567", "+5531988887766"]);
  assert.deepEqual(extractWhatsAppLinks(`<a href="https://api.whatsapp.com/send?text=oi&amp;phone=5531988887766">`), ["+5531988887766"]);
  for (const bad of ["0000000000", "(20) 3333-4444", "31 1234-5678", "12345"]) assert.equal(normalisePhone(bad), null, bad);
  assert.equal(normalisePhone("55 3333-4444"), "+555533334444");
});

test("subdomínio vira domínio principal", () => {
  assert.equal(rootDomain("loja.acme.com.br"), "acme.com.br");
  assert.equal(rootDomain("app.acme.com"), "acme.com");
  assert.equal(rootDomain("acme.com.br"), "acme.com.br");
});

test("render pago só para página que abriu vazia ou foi bloqueada", () => {
  assert.equal(renderMode(200, true), "render");
  assert.equal(renderMode(200, false), "none");
  assert.equal(renderMode(403, true), "antibot");
  for (const s of [0, 404, 500]) assert.equal(renderMode(s, true), "none");
});
