function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[character] ?? character));
}

function getResendApiKey() {
  const key = (process.env.RESEND_API_KEY || process.env.SMTP_PASSWORD || "").trim();
  return key || null;
}

function getFromAddress() {
  const from = (process.env.RESEND_FROM || process.env.SMTP_FROM || "").trim();
  return from || null;
}

function isSmtpConfigured() {
  return Boolean(getResendApiKey() && getFromAddress());
}

async function sendAccountEmail(input) {
  const apiKey = getResendApiKey();
  const from = getFromAddress();
  if (!apiKey || !from) {
    throw new Error("EMAIL_NOT_CONFIGURED");
  }

  const safeName = escapeHtml(input.name);
  const safeMessage = escapeHtml(input.message);
  const safeLabel = escapeHtml(input.actionLabel);
  const safeUrl = escapeHtml(input.actionUrl);
  const safeExpires = escapeHtml(input.expiresIn);

  const text = `${input.message}

${input.actionLabel}: ${input.actionUrl}

This link expires in ${input.expiresIn}. If you did not request this, you can ignore this email.`;

  const html = `<!doctype html><html><body style="font-family:Arial,sans-serif;background:#f5f8f3;padding:32px;color:#142016"><div style="max-width:520px;margin:auto;background:#fff;border:1px solid #e5ebdf;border-radius:18px;padding:32px"><h1 style="color:#2b7b16;margin:0 0 20px">FLASHDOOM</h1><p>Hello ${safeName},</p><p>${safeMessage}</p><p style="margin:28px 0"><a href="${safeUrl}" style="background:#5baf10;color:white;text-decoration:none;border-radius:10px;padding:13px 20px;font-weight:bold">${safeLabel}</a></p><p style="font-size:13px;color:#697466">This link expires in ${safeExpires}. If you did not request this, you can ignore this email.</p></div></body></html>`;

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from,
      to: [input.to],
      subject: input.subject,
      text,
      html,
    }),
  });

  if (!response.ok) {
    const details = await response.text().catch(() => "");
    console.error("[Mailer] Resend API rejected email:",response.status, details);
    throw new Error(`RESEND_API_ERROR_${response.status}: ${details}`);
  }
}


export {
  isSmtpConfigured,
  sendAccountEmail,
};
