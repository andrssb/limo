// E-mail de convite para o time. Visual do painel e do site: fundo cinza claro,
// cartão branco com borda fina, Inter/sistema, verde-limão só no botão.
// Feito com tabelas e estilos inline porque Gmail/Outlook ignoram <style> e flex.

import { sendMail, type MailResult } from "./mailer.js";

const ROLE_LABEL: Record<string, string> = {
  sdr: "SDR", bdr: "BDR", manager: "Gestor", admin: "Administrador",
};

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function inviteEmail(p: {
  link: string;
  teamName: string;
  inviterName: string;
  role: string;
  expiresAt: Date;
}): { subject: string; html: string; text: string } {
  const role = ROLE_LABEL[p.role] ?? p.role.toUpperCase();
  const inviter = p.inviterName.split(" ")[0] || p.inviterName;
  const until = p.expiresAt.toLocaleDateString("pt-BR", { day: "2-digit", month: "long", timeZone: "America/Sao_Paulo" });
  const font = "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

  // "Time de Qualificação 1" já começa com "Time": evita "o time Time de...".
  const team = /^time\b/i.test(p.teamName.trim()) ? `o ${p.teamName.trim()}` : `o time ${p.teamName.trim()}`;
  const subject = `${inviter} convidou você para ${team} no Limo`;

  const step = (n: number, title: string, body: string) => `
    <tr>
      <td valign="top" style="padding:0 12px 14px 0;width:26px;">
        <div style="width:24px;height:24px;border-radius:12px;background:#f2f4f7;border:1px solid #e4e7ec;color:#475467;font:600 12px/24px ${font};text-align:center;">${n}</div>
      </td>
      <td valign="top" style="padding:0 0 14px 0;font:14px/1.5 ${font};color:#475467;">
        <strong style="color:#101828;font-weight:600;">${title}</strong><br>${body}
      </td>
    </tr>`;

  const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="color-scheme" content="light">
<title>${esc(subject)}</title>
</head>
<body style="margin:0;padding:0;background:#f6f7f9;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">Crie seu acesso de ${role} e entre direto em ${esc(team)}.</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f6f7f9;">
  <tr><td align="center" style="padding:36px 16px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;">
      <tr><td style="padding:0 4px 20px 4px;">
        <img src="https://app.limoapp.com.br/logo.png" width="104" alt="Limo" style="display:block;border:0;height:auto;">
      </td></tr>
      <tr><td style="background:#ffffff;border:1px solid #e4e7ec;border-radius:12px;padding:32px 32px 28px 32px;">
        <div style="display:inline-block;padding:3px 10px;border-radius:999px;background:rgba(163,230,53,0.18);color:#3f6212;font:600 12px/18px ${font};">Convite para o time</div>
        <h1 style="margin:16px 0 8px 0;font:600 22px/1.3 ${font};color:#101828;letter-spacing:-0.01em;">
          ${esc(inviter)} chamou você para ${esc(team)}
        </h1>
        <p style="margin:0 0 24px 0;font:15px/1.6 ${font};color:#475467;">
          Você vai entrar como <strong style="color:#101828;font-weight:600;">${role}</strong>. No Limo você descobre empresas,
          vê as pessoas com cargo e as tecnologias de cada uma, monta suas listas e acompanha as ligações.
        </p>
        <table role="presentation" cellpadding="0" cellspacing="0"><tr><td style="border-radius:8px;background:#a3e635;border:1px solid #84cc16;">
          <a href="${esc(p.link)}" style="display:inline-block;padding:12px 22px;font:600 15px/1 ${font};color:#0c111d;text-decoration:none;border-radius:8px;">Aceitar convite e criar acesso</a>
        </td></tr></table>
        <p style="margin:12px 0 0 0;font:12px/1.5 ${font};color:#8a94a6;">O convite vale até ${until}.</p>

        <div style="height:1px;background:#e4e7ec;margin:28px 0 22px 0;"></div>
        <div style="font:600 11px/1 ${font};color:#8a94a6;text-transform:uppercase;letter-spacing:0.05em;margin-bottom:14px;">Como começar</div>
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
          ${step(1, "Aceite o convite", "Escolha sua senha. Você já entra no painel, dentro do time.")}
          ${step(2, "Instale a extensão do Limo no Chrome", "Entre com o mesmo e-mail e senha. Em qualquer site ou perfil do LinkedIn ela mostra a empresa, as pessoas e as tecnologias.")}
          ${step(3, "Comece pelo Descobrir", "Busque empresas por nome ou setor e salve nas suas listas.")}
        </table>
      </td></tr>
      <tr><td style="padding:18px 8px 0 8px;font:12px/1.6 ${font};color:#8a94a6;">
        Se o botão não abrir, copie este endereço no navegador:<br>
        <a href="${esc(p.link)}" style="color:#1570ef;text-decoration:none;word-break:break-all;">${esc(p.link)}</a>
      </td></tr>
      <tr><td style="padding:18px 8px 0 8px;font:12px/1.6 ${font};color:#98a2b3;">
        Você recebeu este e-mail porque ${esc(p.inviterName)} convidou este endereço para o Limo. Se não esperava o convite, pode ignorar.<br>
        Limo · limoapp.com.br
      </td></tr>
    </table>
  </td></tr>
</table>
</body>
</html>`;

  const text = [
    `${inviter} chamou você para ${team} no Limo.`,
    `Você vai entrar como ${role}.`,
    "",
    `Aceite o convite e crie seu acesso: ${p.link}`,
    `O convite vale até ${until}.`,
    "",
    "Como começar:",
    "1. Aceite o convite e escolha sua senha.",
    "2. Instale a extensão do Limo no Chrome e entre com o mesmo e-mail e senha.",
    "3. Comece pelo Descobrir: busque empresas por nome ou setor e salve nas suas listas.",
  ].join("\n");

  return { subject, html, text };
}

export async function sendInviteEmail(p: {
  to: string;
  link: string;
  teamName: string;
  inviterName: string;
  inviterEmail?: string;
  role: string;
  expiresAt: Date;
}): Promise<MailResult> {
  const m = inviteEmail(p);
  return sendMail({ to: p.to, subject: m.subject, html: m.html, text: m.text, replyTo: p.inviterEmail });
}
