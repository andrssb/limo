// Envio de e-mail do produto com dois caminhos:
//   1) SMTP (ex.: caixa contato@limoapp.com.br na Hostinger), quando SMTP_HOST,
//      SMTP_USER e SMTP_PASS estão configurados. O domínio já tem SPF e DKIM da
//      Hostinger, então chega na caixa de entrada.
//   2) Resend, quando há RESEND_API_KEY.
// Tenta na ordem acima e devolve o que aconteceu, sem esconder o erro: convite
// que não saiu precisa aparecer na tela, não só no log.

import nodemailer from "nodemailer";
import { Resend } from "resend";
import { config } from "../config.js";

export interface MailResult {
  sent: boolean;
  provider: "smtp" | "resend" | null;
  error?: string;
}

export interface MailInput {
  to: string;
  subject: string;
  html: string;
  text: string;
  replyTo?: string;
}

function smtpConfigured(): boolean {
  return Boolean(config.SMTP_HOST && config.SMTP_USER && config.SMTP_PASS);
}

async function viaSmtp(m: MailInput): Promise<MailResult> {
  const transport = nodemailer.createTransport({
    host: config.SMTP_HOST,
    port: config.SMTP_PORT,
    secure: config.SMTP_PORT === 465,
    auth: { user: config.SMTP_USER, pass: config.SMTP_PASS },
    connectionTimeout: 15_000,
  });
  await transport.sendMail({
    from: config.SMTP_FROM || `Limo <${config.SMTP_USER}>`,
    to: m.to,
    subject: m.subject,
    html: m.html,
    text: m.text,
    replyTo: m.replyTo,
  });
  return { sent: true, provider: "smtp" };
}

async function viaResend(m: MailInput): Promise<MailResult> {
  const resend = new Resend(config.RESEND_API_KEY);
  const { error } = await resend.emails.send({
    from: config.EMAIL_FROM,
    to: m.to,
    subject: m.subject,
    html: m.html,
    text: m.text,
    reply_to: m.replyTo,
  });
  if (error) return { sent: false, provider: "resend", error: error.message };
  return { sent: true, provider: "resend" };
}

export async function sendMail(m: MailInput): Promise<MailResult> {
  const errors: string[] = [];
  if (smtpConfigured()) {
    try { return await viaSmtp(m); } catch (e) { errors.push(`SMTP: ${(e as Error).message}`); }
  }
  if (config.RESEND_API_KEY) {
    try {
      const r = await viaResend(m);
      if (r.sent) return r;
      errors.push(`Resend: ${r.error}`);
    } catch (e) { errors.push(`Resend: ${(e as Error).message}`); }
  }
  if (errors.length === 0) errors.push("nenhum envio de e-mail configurado");
  console.error("[mailer] e-mail não enviado:", m.to, errors.join(" | "));
  return { sent: false, provider: null, error: errors.join(" | ") };
}
