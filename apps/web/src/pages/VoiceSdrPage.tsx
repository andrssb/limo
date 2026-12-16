import React, { useEffect, useMemo, useState } from "react";
import { Bot, GitBranch, MessageSquareQuote, PhoneCall } from "lucide-react";
import { apiFetch } from "../lib/api";

// Prospecção Automática: o que o SDR IA (Luís) faz, em três partes. Lista de exemplo de quem ele liga,
// o discurso que ele usa e a árvore de aprendizado da ligação. As falas são as do prompt publicado
// (apps/api/src/prompts/voice-sdr.ts): ao mudar o prompt, atualizar aqui também.

const EXEMPLO_LISTA = [
  { nome: "Mariana Lopes", cargo: "Coordenadora Comercial", empresa: "Nuvem Sul Tecnologia", cidade: "Porto Alegre/RS", telefone: "(51) 90000-0001", motivo: "vaga de SDR aberta" },
  { nome: "Rafael Antunes", cargo: "Gerente de Vendas", empresa: "Datacenter Minas", cidade: "Belo Horizonte/MG", telefone: "(31) 90000-0002", motivo: "vaga de BDR aberta" },
  { nome: "Juliana Prado", cargo: "Head de Growth", empresa: "Orbita Cloud", cidade: "São Paulo/SP", telefone: "(11) 90000-0003", motivo: "time de pré-vendas novo" },
  { nome: "Carlos Menezes", cargo: "Diretor Comercial", empresa: "InfraLink Telecom", cidade: "Curitiba/PR", telefone: "(41) 90000-0004", motivo: "vaga de SDR aberta" },
  { nome: "Patrícia Ramos", cargo: "Supervisora de Inside Sales", empresa: "Sigma Logística", cidade: "Campinas/SP", telefone: "(19) 90000-0005", motivo: "expansão do outbound" },
  { nome: "Bruno Teixeira", cargo: "Sócio", empresa: "Vértice Software", cidade: "Recife/PE", telefone: "(81) 90000-0006", motivo: "vaga de BDR aberta" },
];

const DISCURSO: { etapa: string; objetivo: string; falas: string[] }[] = [
  {
    etapa: "1. Abertura",
    objetivo: "Confirmar a pessoa e ganhar 10 segundos de atenção. Cada pergunta espera a resposta.",
    falas: [
      "Alô, eu falo com {primeiro nome}?",
      "Oi, {primeiro nome}, aqui é o Luís, do time comercial do Limo. Tudo bem?",
      "Eu estava dando uma olhada e vi que vocês estão com uma vaga de {cargo da vaga} em aberto. Hoje é você quem lida com essa parte aí na {empresa}?",
    ],
  },
  {
    etapa: "2. Descoberta",
    objetivo: "Três a cinco perguntas, cada uma nascendo da resposta anterior: processo, dor e impacto.",
    falas: [
      "Hoje, como funciona a aquisição de novos clientes para vocês?",
      "E como tem sido essa estruturação?",
      "É o próprio BDR que monta a lista?",
      "Vocês usam alguma ferramenta? O que fez vocês pararem de usar?",
    ],
  },
  {
    etapa: "3. O que é o Limo",
    objetivo: "Sem texto pronto: no máximo duas frases, com as palavras do lead, e só o que responde à dor dele.",
    falas: [
      "Reclamou de número que não atende: fala de validação do contato antes da ligação.",
      "Reclamou de montar lista na mão: fala da lista pronta, com a persona certa.",
      "Depois da apresentação, uma pergunta e para.",
    ],
  },
  {
    etapa: "4. Agendamento",
    objetivo: "Demonstração de 45 minutos, hoje ou amanhã, sempre em hora cheia, até as 17h.",
    falas: [
      "Oferece um horário de hoje; se não der, dois horários de amanhã (\"dez horas da manhã\", \"três da tarde\").",
      "Você consegue me confirmar um e-mail atualizado para eu te enviar o convite da reunião?",
      "Ouviu o e-mail: diz só \"anotado\" e marca na agenda na hora.",
      "Esse número também tem WhatsApp?",
    ],
  },
  {
    etapa: "5. Encerramento",
    objetivo: "Uma frase curta, sem recapitular o combinado. Despede e desliga.",
    falas: [
      "Eu te mandei um oi no WhatsApp, aí a gente continua a conversa por lá, combinado?",
      "Espera a resposta. Depois: \"Perfeito então, até mais, {primeiro nome}\".",
    ],
  },
];

const SEM_REGRA = "Ainda sem regra: o Luís aprende este caminho nas próximas ligações.";

type No = { titulo: string; aprendizado?: string; resultado?: string[]; filhos?: No[] };

// Caminhos da ligação. "aprendizado" é a regra que o Luís ganhou depois das ligações de teste;
// "resultado" liga a folha às contagens reais das tentativas.
const ARVORE: No = {
  titulo: "Ligação",
  filhos: [
    { titulo: "Não atendeu", resultado: ["no_answer"], aprendizado: "Nova tentativa só depois de 48 h, no máximo 2 por lead." },
    { titulo: "Caixa postal", resultado: ["voicemail"], aprendizado: "Não deixa recado: desliga na hora." },
    { titulo: "Número errado", resultado: ["wrong_number"], aprendizado: SEM_REGRA },
    {
      titulo: "Atendeu",
      filhos: [
        { titulo: "Barreira (não é a pessoa)", resultado: ["gatekeeper"], aprendizado: SEM_REGRA },
        {
          titulo: "É a pessoa certa",
          aprendizado: "Espera o \"alô\" antes de falar e chama só pelo primeiro nome.",
          filhos: [
            { titulo: "Sem interesse", resultado: ["not_interested", "do_not_call"], aprendizado: "Respeita a recusa e encerra; pedido de não ligar entra na lista de bloqueio." },
            { titulo: "Pede para ligar depois", resultado: ["callback"], aprendizado: SEM_REGRA },
            {
              titulo: "Tem dor",
              aprendizado: "Falas de no máximo duas frases; nunca repete o que o lead disse nem elogia a estratégia dele.",
              filhos: [
                { titulo: "Pergunta o preço", aprendizado: "Nunca ignora: \"depende do tamanho da operação, te mostro na demo\". Não inventa valor." },
                { titulo: "Pergunta o que o Limo faz", aprendizado: "Responde com o caso que ele contou; nunca repete o mesmo parágrafo." },
                { titulo: "Interessado, sem horário", resultado: ["interested"], aprendizado: SEM_REGRA },
                {
                  titulo: "Aceita a demonstração",
                  aprendizado: "Horário antes do e-mail; e-mail só o que ele ditou, sem soletrar de volta.",
                  filhos: [
                    { titulo: "Reunião marcada", resultado: ["meeting_booked"], aprendizado: "Só diz \"marcada\" quando a agenda confirma; nunca desliga na mesma fala do \"combinado?\"." },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
    { titulo: "Falha técnica", resultado: ["failed"], aprendizado: "Nunca fala de erro ou sistema para o lead; confirma pelo WhatsApp." },
  ],
};

type Campaign = { outcomes: Record<string, number> };

export function VoiceSdrPage() {
  const [outcomes, setOutcomes] = useState<Record<string, number>>({});

  useEffect(() => {
    apiFetch<{ campaigns: Campaign[] }>("/voice-sdr/campaigns")
      .then(({ campaigns }) => {
        const total: Record<string, number> = {};
        for (const c of campaigns) for (const [k, v] of Object.entries(c.outcomes ?? {})) total[k] = (total[k] ?? 0) + v;
        setOutcomes(total);
      })
      .catch(() => undefined);
  }, []);

  const totalLigacoes = useMemo(() => Object.values(outcomes).reduce((a, b) => a + b, 0), [outcomes]);

  return (
    <>
      <div className="topbar">
        <div className="topbar-row">
          <div>
            <div className="page-title">Prospecção Automática</div>
            <div className="page-subtitle">O SDR IA liga para a lista, conversa com o discurso abaixo e aprende com cada ligação</div>
          </div>
        </div>
      </div>

      <div className="content" style={{ display: "flex", flexDirection: "column", gap: 18 }}>
        <section className="card">
          <SectionTitle icon={<PhoneCall size={16} />} title="Lista de exemplo para ligar" note="Dados fictícios, só para mostrar o formato" />
          <div className="table-wrap">
            <table>
              <thead><tr><th>Nome</th><th>Cargo</th><th>Empresa</th><th>Cidade</th><th>Telefone</th><th>Por que ligar</th></tr></thead>
              <tbody>
                {EXEMPLO_LISTA.map((l) => (
                  <tr key={l.telefone}>
                    <td style={{ fontWeight: 600 }}>{l.nome}</td>
                    <td>{l.cargo}</td>
                    <td>{l.empresa}</td>
                    <td>{l.cidade}</td>
                    <td style={{ fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>{l.telefone}</td>
                    <td><span className="badge badge-gray">{l.motivo}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="card">
          <SectionTitle icon={<MessageSquareQuote size={16} />} title="Discurso do SDR IA" note="Uma pergunta por vez, sempre esperando a resposta" />
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 12 }}>
            {DISCURSO.map((d) => (
              <div key={d.etapa} style={{ padding: 14, borderRadius: 9, background: "var(--bg-surface)", border: "1px solid var(--border)" }}>
                <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 4 }}>{d.etapa}</div>
                <div style={{ fontSize: 11.5, color: "var(--text-muted)", marginBottom: 10, lineHeight: 1.5 }}>{d.objetivo}</div>
                <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
                  {d.falas.map((f) => (
                    <div key={f} style={{ fontSize: 12.5, lineHeight: 1.5, paddingLeft: 10, borderLeft: "2px solid var(--green-dim)" }}>{f}</div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="card">
          <SectionTitle
            icon={<GitBranch size={16} />}
            title="Árvore de aprendizado"
            note={totalLigacoes ? `${totalLigacoes} ligação(ões) contadas nos caminhos` : "Os números aparecem conforme as ligações acontecem"}
          />
          <Arvore no={ARVORE} outcomes={outcomes} raiz />
        </section>
      </div>
    </>
  );
}

function SectionTitle({ icon, title, note }: { icon: React.ReactNode; title: string; note?: string }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 12, flexWrap: "wrap", marginBottom: 14 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 15, fontWeight: 600 }}>
        <span style={{ color: "var(--green-dim)", display: "inline-flex" }}>{icon}</span>{title}
      </div>
      {note && <div style={{ fontSize: 11, color: "var(--text-muted)" }}>{note}</div>}
    </div>
  );
}

function contagem(no: No, outcomes: Record<string, number>): number {
  const propria = (no.resultado ?? []).reduce((s, k) => s + (outcomes[k] ?? 0), 0);
  return propria + (no.filhos ?? []).reduce((s, f) => s + contagem(f, outcomes), 0);
}

function Arvore({ no, outcomes, raiz = false }: { no: No; outcomes: Record<string, number>; raiz?: boolean }) {
  const n = contagem(no, outcomes);
  return (
    <div style={{ position: "relative", paddingLeft: raiz ? 0 : 22, marginTop: raiz ? 0 : 8 }}>
      {!raiz && <span style={{ position: "absolute", left: 0, top: 18, width: 18, borderTop: "1px solid var(--border-light)" }} />}
      <div style={{ display: "inline-flex", flexDirection: "column", gap: 3, padding: "8px 12px", borderRadius: 8, background: "var(--bg-surface)", border: "1px solid var(--border)", maxWidth: 560 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          {raiz && <Bot size={14} style={{ color: "var(--green-dim)" }} />}
          <span style={{ fontSize: 12.5, fontWeight: 600 }}>{no.titulo}</span>
          {n > 0 && <span className="badge badge-green" style={{ fontSize: 10 }}>{n}</span>}
        </div>
        {no.aprendizado && <div style={{ fontSize: 11.5, color: "var(--text-muted)", lineHeight: 1.5, fontStyle: no.aprendizado === SEM_REGRA ? "italic" : "normal" }}>{no.aprendizado}</div>}
      </div>
      {no.filhos && (
        <div style={{ borderLeft: "1px solid var(--border-light)", marginLeft: raiz ? 6 : 28, paddingBottom: 2 }}>
          {no.filhos.map((f) => <Arvore key={f.titulo} no={f} outcomes={outcomes} />)}
        </div>
      )}
    </div>
  );
}
