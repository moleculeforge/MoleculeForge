/** Outgoing mail: SMTP or Resend when configured. In development, mail stays in an outbox on this machine. */
import nodemailer from "nodemailer";
import type { Config } from "../config.ts";

export interface Mail {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
}
export interface Mailer {
  readonly kind: "smtp" | "resend" | "outbox";
  send(mail: Mail): Promise<void>;
}

export class DevOutbox implements Mailer {
  readonly kind = "outbox";
  readonly messages: (Mail & { at: string })[] = [];
  async send(mail: Mail): Promise<void> {
    this.messages.unshift({ ...mail, at: new Date().toISOString() });
    this.messages.length = Math.min(this.messages.length, 100);
  }
}

/** A sign-up waits for its letter, and nodemailer's own limits for a mail server that says nothing are minutes. */
const PATIENCE_MS = 15_000;

/** null in production without a mail service: sign-up by email is then switched off instead of silently failing. */
export function createMailer(config: Config, patience = PATIENCE_MS): Mailer | null {
  if (config.smtpUrl) {
    // Limits written into the address itself (?socketTimeout=60000) come before these.
    const transport = nodemailer.createTransport({ url: config.smtpUrl, connectionTimeout: patience, greetingTimeout: patience, socketTimeout: patience });
    return { kind: "smtp", send: async (mail) => void (await transport.sendMail({ from: config.mailFrom, ...mail })) };
  }
  if (config.resendApiKey) {
    return {
      kind: "resend",
      send: async (mail) => {
        const response = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: { Authorization: `Bearer ${config.resendApiKey}`, "Content-Type": "application/json" },
          body: JSON.stringify({ from: config.mailFrom, ...mail, to: [mail.to] }),
          signal: AbortSignal.timeout(patience),
        });
        if (!response.ok) throw new Error(`Resend answered ${response.status}`);
      },
    };
  }
  return config.production ? null : new DevOutbox();
}
