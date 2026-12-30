// Nome de marca e leitura de cargo a partir do que o Google mostra do LinkedIn.
// Perfis citam "Axxiom", quase nunca "AXXIOM SOLUCOES TECNOLOGICAS S.A.".

const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

const LEGAL = /^(ltda|eireli|s\/?a|me|epp|ltd|mei)$/;
const PARTICLE = /^(do|da|de|dos|das|e|em|the)$/;
// Palavras de ramo: descrevem o negócio, não a marca.
const TRADE_WORD = /^(brasil|brasileir[ao]|industrias?|industrial|comercio|comercial|importacao|exportacao|servicos?|participacoes|grupo|cia|companhia|empresa|sociedade|solucoes|tecnologias?|tecnologicas?|informatica|sistemas?|consultoria|assessoria|desenvolvimento|software|pagamentos|veiculacao|divulgacao|marketing|publicidade|distribuidora|distribuicao|transportes?|transportadora|logistica|construtora|construcoes|engenharia|empreendimentos|alimentos|equipamentos|produtos|gestao|negocios|holding|it)$/;

export function titleCase(s: string): string {
  return s.toLowerCase().replace(/(^|\s)(\p{L})/gu, (_m, sp, ch) => sp + ch.toUpperCase())
    .replace(/\s(De|Da|Do|Das|Dos|E)(?=\s)/g, (m) => m.toLowerCase());
}

export function stripLegalSuffix(n: string): string {
  return n.replace(/(^|\s)(ltda|eireli|s\/a|s\.\s?a\.?|sa|me|epp|ltd)\.?(?=\s|$)/gi, " ")
    .replace(/\s{2,}/g, " ").replace(/[.,\s-]+$/, "").trim();
}

/** Marca curta: nome fantasia, ou o começo da razão social até a palavra de ramo (máx. 2). */
export function brandName(legalName: string, tradeName?: string | null): string {
  const pick = (name: string) => {
    const out: string[] = [];
    for (const w of name.replace(/\.(com|net|org)(\.br)?\b/gi, " ").replace(/\./g, "").replace(/,/g, " ").split(/\s+/).filter(Boolean)) {
      const f = fold(w);
      if (LEGAL.test(f) || PARTICLE.test(f) || TRADE_WORD.test(f) || f === "-") { if (out.length) break; else continue; }
      out.push(w);
      if (out.length === 2) break;
    }
    return out.join(" ");
  };
  const trade = stripLegalSuffix(tradeName ?? "");
  if (trade) return trade.split(/\s+/).length <= 3 ? trade : pick(trade) || trade;
  return titleCase(pick(legalName) || stripLegalSuffix(legalName) || legalName);
}

/**
 * Termos que provam que um texto fala desta empresa. Primeira palavra longa vale
 * sozinha ("Axxiom"); curta ou comum só com a segunda ("Rock Content", "Santa Rita").
 */
export function companyKeys(...names: Array<string | null | undefined>): string[] {
  const keys = names.filter((n): n is string => !!n?.trim()).map((n) => {
    const brand = fold(brandName(n)).replace(/[^a-z0-9]+/g, " ").trim();
    const first = brand.split(" ")[0] ?? "";
    if (first.length >= 6) return first;
    return brand.length >= 3 ? brand : fold(stripLegalSuffix(n)).replace(/[^a-z0-9]+/g, " ").trim();
  });
  return [...new Set(keys.filter((k) => k.length >= 3))];
}

// Conta de loja ou perfil de fantasia no lugar de uma pessoa.
const NOT_A_PERSON = /\b(drogaria|farmacia|loja|lojas|mercado|supermercado|ltda|eireli|oficial|vendas|comercial|empresa|grupo|vagas|rh|consultoria|servicos)\b/;
export function plausiblePerson(first: string, last: string): boolean {
  const w = fold(`${first} ${last}`).split(/\s+/).filter((x) => x.length > 2 && !PARTICLE.test(x));
  return w.length >= 2 && new Set(w).size === w.length && !NOT_A_PERSON.test(w.join(" "));
}

/** Palavra inteira, sem acento: "cto" não casa com "diretor". */
export function hasWord(text: string, words: string[]): boolean {
  const t = ` ${fold(text).replace(/[^a-z0-9]+/g, " ")} `;
  return words.some((w) => t.includes(` ${w} `));
}

const ROLE_WORD = /diretor|director|gerente|manager|head|coordenador|coordinator|supervisor|l[ií]der|lead|analista|analyst|assistente|assistant|auxiliar|t[eé]cnic|engenheir|engineer|comprador|buyer|vendedor|consultor|especialista|specialist|executiv|\bc[a-z]o\b|chief|\bvp\b|vice|president|s[oó]ci[oa]|fundador|founder|propriet|superintendente|encarregad|operador|estagi|trainee|representante|account|planejador|controller/i;

export interface SerpProfile {
  firstName: string; lastName: string; jobTitle: string; snippet: string;
  linkedinUrl?: string; company?: string;
}

/**
 * Cargo ATUAL da pessoa nesta empresa, ou null quando o resultado não prova o
 * vínculo. Citar a empresa não basta: o Google traz ex-funcionário, cliente e quem
 * só tem um certificado emitido por ela.
 */
export function roleAtCompany(p: SerpProfile, keys: string[]): string | null {
  if (keys.length === 0 || !plausiblePerson(p.firstName, p.lastName)) return null;
  // Perfil de outro país: a empresa é global, a pessoa não é da operação daqui.
  if (p.linkedinUrl && !/^https?:\/\/(www\.|br\.)?linkedin\.com\//i.test(p.linkedinUrl)) return null;

  const role = p.jobTitle.replace(/\s*(\.\.\.|…)$/, "").trim();
  const isRole = ROLE_WORD.test(role);

  // "Cargo na Empresa" ou "Cargo | Empresa" no título.
  const suffix = role.match(/^(.*?)\s+(?:at|na|no|em|@|\|)\s+(.+)$/i);
  if (suffix && ROLE_WORD.test(suffix[1]!) && hasWord(suffix[2]!, keys)) return suffix[1]!.trim();

  // "Nome - Cargo - Empresa".
  if (isRole && !suffix && p.company && hasWord(p.company, keys)) return role;

  // "Experiência ; Cargo. Empresa. mai. de 2020 ;" — o 1º item é o emprego atual
  // e, sem data de fim, segue ativo.
  const list = p.snippet.match(/Experi[êe]ncia\s*;\s*([^.;]{3,80})\.\s*([^.;]{2,80})\.\s*[a-zç]{3}\.? de \d{4}\s*(?:;|$)/i);
  if (list && ROLE_WORD.test(list[1]!) && hasWord(list[2]!, keys)) return list[1]!.trim();

  // "Experiência: Empresa ·" — o resumo do LinkedIn mostra a empresa atual.
  const current = p.snippet.match(/Experi[êe]ncia:\s*([^·]{2,80})/i);
  if (current && hasWord(current[1]!, keys)) {
    if (isRole && !suffix) return role;
    const own = p.snippet.split("·")[0]!.replace(/\s+(?:na|no|at|em)\s+.*$/i, "").trim();
    return own.length <= 80 && ROLE_WORD.test(own) ? own : null;
  }

  // "Diretor Comercial na Empresa · 500 conexões" abrindo o resumo.
  const lead = p.snippet.match(/^([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ/&\- ]{2,60}?)\s+(?:na|no|at|em)\s+([^.·|,;]{2,60})/);
  return lead && ROLE_WORD.test(lead[1]!) && hasWord(lead[2]!, keys) ? lead[1]!.trim() : null;
}
