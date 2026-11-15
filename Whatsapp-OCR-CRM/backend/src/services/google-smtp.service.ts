import tls from "tls";
import { env } from "../config/env";
import { logger } from "../utils/logger";

const SMTP_TIMEOUT_MS = 15000;

function b64(s: string): string {
  return Buffer.from(s, "utf-8").toString("base64");
}

function buildMessage(opts: {
  from: string;
  fromName: string;
  to: string;
  subject: string;
  text: string;
  html: string;
}): string {
  const boundary = `----=_Part_${Date.now()}_${Math.random().toString(16).slice(2)}`;
  const headers = [
    `From: ${opts.fromName} <${opts.from}>`,
    `To: <${opts.to}>`,
    `Subject: ${opts.subject}`,
    `MIME-Version: 1.0`,
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    `Date: ${new Date().toUTCString()}`,
    ``,
  ].join("\r\n");

  const body = [
    `--${boundary}`,
    `Content-Type: text/plain; charset=UTF-8`,
    `Content-Transfer-Encoding: 7bit`,
    ``,
    opts.text,
    ``,
    `--${boundary}`,
    `Content-Type: text/html; charset=UTF-8`,
    `Content-Transfer-Encoding: 7bit`,
    ``,
    opts.html,
    ``,
    `--${boundary}--`,
  ].join("\r\n");

  return headers + body;
}

async function smtpSendDirect(to: string, subject: string, text: string, html: string): Promise<void> {
  const host = env.SMTP_HOST || "smtp.gmail.com";
  const port = env.SMTP_PORT || 465;
  const user = env.GMAIL_USER?.trim();
  const pass = env.GMAIL_APP_PASSWORD?.replace(/\s+/g, "");
  const from = (env.EMAIL_FROM?.trim() || user || "").trim();
  const fromName = env.EMAIL_FROM_NAME || "Retail OS";

  if (!user || !pass || !from) {
    logger.warn(`[google-smtp] GMAIL_USER/APP_PASSWORD/EMAIL_FROM not configured — mock send to ${to}: ${subject}`);
    logger.info(`[google-smtp] MOCK OTP EMAIL to ${to}: ${text}`);
    return;
  }

  const message = buildMessage({ from, fromName, to, subject, text, html });

  await new Promise<void>((resolve, reject) => {
    const socket = tls.connect(port, host, { servername: host }, () => {
      // connected — wait for 220
    });

    let buf = "";
    let step = 0;
    let done = false;
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        socket.destroy();
        reject(new Error("SMTP timeout"));
      }
    }, SMTP_TIMEOUT_MS);

    const finish = (err?: Error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        socket.end();
      } catch {}
      if (err) reject(err);
      else resolve();
    };

    const send = (cmd: string) => {
      socket.write(cmd + "\r\n");
    };

    const handleLine = (line: string) => {
      const code = parseInt(line.slice(0, 3), 10);
      // console.debug("[smtp] S:", line);
      if (step === 0) {
        // expect 220
        if (code !== 220) return finish(new Error(`SMTP greeting failed: ${line}`));
        send(`EHLO ${host}`);
        step = 1;
      } else if (step === 1) {
        // EHLO multiline ends with 250<space>
        if (line.startsWith("250 ")) {
          send("AUTH LOGIN");
          step = 2;
        } else if (line.startsWith("250-")) {
          // keep waiting for final 250
        } else {
          return finish(new Error(`EHLO failed: ${line}`));
        }
      } else if (step === 2) {
        if (code !== 334) return finish(new Error(`AUTH LOGIN failed: ${line}`));
        send(b64(user));
        step = 3;
      } else if (step === 3) {
        if (code !== 334) return finish(new Error(`AUTH user failed: ${line}`));
        send(b64(pass));
        step = 4;
      } else if (step === 4) {
        if (code !== 235) return finish(new Error(`AUTH password failed: ${line}`));
        send(`MAIL FROM:<${from}>`);
        step = 5;
      } else if (step === 5) {
        if (code !== 250) return finish(new Error(`MAIL FROM failed: ${line}`));
        send(`RCPT TO:<${to}>`);
        step = 6;
      } else if (step === 6) {
        if (code !== 250) return finish(new Error(`RCPT TO failed: ${line}`));
        send("DATA");
        step = 7;
      } else if (step === 7) {
        if (code !== 354) return finish(new Error(`DATA failed: ${line}`));
        // send message terminated by \r\n.\r\n
        socket.write(message + "\r\n.\r\n");
        step = 8;
      } else if (step === 8) {
        if (code !== 250) return finish(new Error(`Message rejected: ${line}`));
        send("QUIT");
        step = 9;
      } else if (step === 9) {
        // 221 bye
        finish();
      }
    };

    socket.setEncoding("utf-8");
    socket.on("data", (chunk: string) => {
      buf += chunk;
      let idx: number;
      while ((idx = buf.indexOf("\r\n")) !== -1) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        if (!line) continue;
        // EHLO multiline: accumulate but handle each line
        handleLine(line.trim());
      }
    });

    socket.on("error", (err) => finish(err));
    socket.on("close", () => {
      if (!done && step < 9) finish(new Error("SMTP connection closed prematurely"));
    });
  });

  logger.info(`[google-smtp] Sent "${subject}" to ${to} via ${host}:${port} as ${from}`);
}

export function generateOtp(): string {
  return String(Math.floor(100000 + Math.random() * 900000));
}

export async function sendVerificationOtp(to: string, otp: string): Promise<void> {
  const subject = "Your Retail OS verification code";
  const text = `Your verification code is ${otp}\n\nIt expires in 10 minutes. If you didn't request this, ignore this email.\n\n— Retail OS`;
  const html = `<div style="font-family:Inter,system-ui,Arial,sans-serif;line-height:1.6;color:#141b2c;max-width:480px;margin:auto"><h2 style="color:#00328a;margin:0 0 8px">Verify your email</h2><p>Your verification code is</p><div style="font-size:32px;letter-spacing:8px;font-weight:800;text-align:center;background:#f9f9ff;border:1px solid #c3c6d6;border-radius:12px;padding:16px 12px;margin:16px 0">${otp}</div><p style="color:#434653;font-size:13px">Expires in 10 minutes. If you didn't request this, you can safely ignore this email.</p><p style="color:#737685;font-size:12px;margin-top:24px">— Retail OS</p></div>`;
  await smtpSendDirect(to, subject, text, html);
}

export async function sendPasswordResetOtp(to: string, otp: string): Promise<void> {
  const subject = "Your Retail OS password reset code";
  const text = `Your password reset code is ${otp}\n\nIt expires in 10 minutes. If you didn't request this, ignore this email.\n\n— Retail OS`;
  const html = `<div style="font-family:Inter,system-ui,Arial,sans-serif;line-height:1.6;color:#141b2c;max-width:480px;margin:auto"><h2 style="color:#00328a;margin:0 0 8px">Reset your password</h2><p>Your password reset code is</p><div style="font-size:32px;letter-spacing:8px;font-weight:800;text-align:center;background:#fff4f4;border:1px solid #fecaca;border-radius:12px;padding:16px 12px;margin:16px 0">${otp}</div><p style="color:#434653;font-size:13px">Expires in 10 minutes. If you didn't request this, you can safely ignore this email.</p><p style="color:#737685;font-size:12px;margin-top:24px">— Retail OS</p></div>`;
  await smtpSendDirect(to, subject, text, html);
}

export async function sendAccountDeletionOtp(to: string, otp: string): Promise<void> {
  const subject = "Confirm account deletion — Retail OS";
  const text = `Your account deletion code is ${otp}\n\nIt expires in 10 minutes. This will permanently delete your tenant, customers, enquiries, inventory, quotations and files. If you didn't request this, ignore this email.\n\n— Retail OS`;
  const html = `<div style="font-family:Inter,system-ui,Arial,sans-serif;line-height:1.6;color:#141b2c;max-width:480px;margin:auto"><h2 style="color:#991b1b;margin:0 0 8px">Confirm account deletion</h2><p>Your deletion code is</p><div style="font-size:32px;letter-spacing:8px;font-weight:800;text-align:center;background:#fef2f2;border:1px solid #fecaca;border-radius:12px;padding:16px 12px;margin:16px 0">${otp}</div><p style="color:#991b1b;font-size:13px;font-weight:600">This will permanently delete your account, customers, enquiries, inventory, quotations and files. Cannot be undone.</p><p style="color:#434653;font-size:13px">Expires in 10 minutes. If you didn't request this, you can safely ignore this email.</p><p style="color:#737685;font-size:12px;margin-top:24px">— Retail OS</p></div>`;
  await smtpSendDirect(to, subject, text, html);
}
