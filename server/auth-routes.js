import { randomBytes, createHash, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { Router } from "express";
import { parse as parseCookies } from "cookie";
import { execute, queryRows, withConnection } from "./app-db.js";
import { isSmtpConfigured, sendAccountEmail } from "./mailer.js";
const router = Router();
const scrypt = promisify(scryptCallback);
const SESSION_COOKIE = "flashdoom_session";
const CSRF_COOKIE = "flashdoom_csrf";
const SESSION_DAYS = 30;
const LOGIN_LINK_HOURS = 24;
const hash = (value) => createHash("sha256").update(value).digest("hex");
const token = () => randomBytes(32).toString("base64url");
const validEmail = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) && value.length <= 320;
const emailVerificationDisabled = () => String(process.env.DISABLE_EMAIL_VERIFICATION || "").toLowerCase() === "true";
const cookieOptions = { secure: true, sameSite: "none", path: "/" };
function readCookies(req) {
  return parseCookies(req.headers.cookie ?? "");
}
function setCsrfCookie(res, value) {
  res.cookie(CSRF_COOKIE, value, { ...cookieOptions, httpOnly: false, maxAge: 24 * 60 * 60 * 1e3 });
}
function getAppOrigin(req) {
  const candidate = req.get("origin") || req.get("referer");
  if (!candidate) return null;
  try {
    const url = new URL(candidate);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.origin;
  } catch {
    return null;
  }
}
function sendError(res, status, code, message) {
  return res.status(status).json({ ok: false, code, message });
}
async function makePasswordHash(password) {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, 64);
  return `scrypt$${salt.toString("hex")}$${key.toString("hex")}`;
}
async function passwordMatches(password, saved) {
  const [algorithm, saltHex, keyHex] = saved.split("$");
  if (algorithm !== "scrypt" || !saltHex || !keyHex) return false;
  const expected = Buffer.from(keyHex, "hex");
  const actual = await scrypt(password, Buffer.from(saltHex, "hex"), expected.length);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
async function findCurrentSession(req) {
  const sessionToken = readCookies(req)[SESSION_COOKIE];
  if (!sessionToken) return null;
  const rows = await queryRows(
    `SELECT s.id, s.account_id, s.csrf_hash, a.name, a.email, a.email_verified_at
     FROM app_sessions s JOIN email_accounts a ON a.id = s.account_id
     WHERE s.token_hash = ? AND s.expires_at > CURRENT_TIMESTAMP LIMIT 1`,
    [hash(sessionToken)]
  );
  return rows[0] ?? null;
}
async function authGuard(req, res, next) {
  try {
    const session = await findCurrentSession(req);
    if (!session || !session.email_verified_at) return sendError(res, 401, "UNAUTHORIZED", "Please sign in to continue.");
    req.account = {
      id: session.account_id,
      name: session.name,
      email: session.email,
      emailVerified: true
    };
    next();
  } catch (error) {
    console.error("[Auth] Session lookup failed.");
    return sendError(res, 503, "AUTH_UNAVAILABLE", "Authentication is temporarily unavailable.");
  }
}
async function csrfGuard(req, res, next) {
  const cookies = readCookies(req);
  const cookieToken = cookies[CSRF_COOKIE];
  const headerToken = req.get("x-csrf-token");
  if (!cookieToken || !headerToken || cookieToken.length < 32 || cookieToken !== headerToken) {
    return sendError(res, 403, "CSRF_FAILED", "Refresh the page and try again.");
  }
  try {
    const session = await findCurrentSession(req);
    if (session && hash(cookieToken) !== session.csrf_hash) {
      return sendError(res, 403, "CSRF_FAILED", "Refresh the page and try again.");
    }
    next();
  } catch {
    return sendError(res, 503, "AUTH_UNAVAILABLE", "Authentication is temporarily unavailable.");
  }
}
async function createEmailToken(accountId, tokenType, lifetimeHours) {
  const raw = token();
  const expiresAt = new Date(Date.now() + lifetimeHours * 60 * 60 * 1e3);
  await execute(
    `INSERT INTO email_tokens (account_id, token_hash, token_type, expires_at) VALUES (?, ?, ?, ?)`,
    [accountId, hash(raw), tokenType, expiresAt]
  );
  return raw;
}
async function sendLink(req, email, name, action, rawToken) {
  const origin = getAppOrigin(req);
  if (!origin) throw new Error("FRONTEND_ORIGIN_MISSING");
  const url = new URL("/", origin);
  url.hash = `auth=${action}&token=${encodeURIComponent(rawToken)}`;
  await sendAccountEmail({
    to: email,
    name,
    subject: action === "verify" ? "Verify your Flashdoom email" : "Reset your Flashdoom password",
    message: action === "verify" ? "Confirm your email address to activate your Flashdoom account." : "We received a request to reset your Flashdoom password.",
    actionLabel: action === "verify" ? "Verify email" : "Reset password",
    actionUrl: url.toString(),
    expiresIn: action === "verify" ? "24 hours" : "1 hour"
  });
}
router.get("/csrf", (req, res) => {
  const existing = readCookies(req)[CSRF_COOKIE];
  const csrfToken = existing && existing.length >= 32 ? existing : token();
  setCsrfCookie(res, csrfToken);
  res.set("Cache-Control", "no-store").json({ csrfToken });
});
router.get("/email-status", (_req, res) => {
  res.set("Cache-Control", "no-store").json({
    configured: isSmtpConfigured() || emailVerificationDisabled(),
    verificationRequired: !emailVerificationDisabled(),
  });
});
router.get("/me", async (req, res) => {
  try {
    const session = await findCurrentSession(req);
    if (!session || !session.email_verified_at) return res.json({ user: null });
    res.json({ user: { id: session.account_id, name: session.name, email: session.email, emailVerified: true } });
  } catch {
    return sendError(res, 503, "AUTH_UNAVAILABLE", "Authentication is temporarily unavailable.");
  }
});
router.post("/register", csrfGuard, async (req, res) => {
  const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
  const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  if (name.length < 2 || name.length > 160 || !validEmail(email) || password.length < 10 || password.length > 200) {
    return sendError(res, 400, "INVALID_INPUT", "Enter your name, a valid email address, and a password of at least 10 characters.");
  }
  if (emailVerificationDisabled()) {
    try {
      await execute(
        `INSERT INTO email_accounts (email, name, password_hash, email_verified_at) VALUES (?, ?, ?, CURRENT_TIMESTAMP)`,
        [email, name, await makePasswordHash(password)]
      );
      return res.status(201).json({ ok: true, message: "Account created. You can sign in now." });
    } catch (error) {
      if (error?.code === "23505" || error?.code === "ER_DUP_ENTRY") return sendError(res, 409, "EMAIL_EXISTS", "An account already uses this email. Try signing in instead.");
      console.error("[Auth] Account creation failed while email verification is disabled:", error?.message || error);
      return sendError(res, 503, "ACCOUNT_CREATION_FAILED", "The account could not be created. Check the database settings and try again.");
    }
  }
  if (!isSmtpConfigured()) return sendError(res, 503, "EMAIL_NOT_CONFIGURED", "Email delivery is not configured yet. Add your SMTP settings to enable registration and verification.");
  try {
    await withConnection(async (connection) => {
      await connection.query("BEGIN");
      try {
        const passwordHash = await makePasswordHash(password);
        const result = emailVerificationDisabled()
          ? await connection.execute(
              `INSERT INTO email_accounts (email, name, password_hash, email_verified_at) VALUES (?, ?, ?, CURRENT_TIMESTAMP) RETURNING id`,
              [email, name, passwordHash]
            )
          : await connection.execute(
              `INSERT INTO email_accounts (email, name, password_hash) VALUES (?, ?, ?) RETURNING id`,
              [email, name, passwordHash]
            );
        const accountId = result.rows[0]?.id;
        if (!emailVerificationDisabled()) {
          const origin = getAppOrigin(req);
          if (!origin) throw new Error("FRONTEND_ORIGIN_MISSING");
          const rawToken = token();
          await connection.execute(
            `INSERT INTO email_tokens (account_id, token_hash, token_type, expires_at) VALUES (?, ?, 'verify', ?)`,
            [accountId, hash(rawToken), new Date(Date.now() + LOGIN_LINK_HOURS * 60 * 60 * 1e3)]
          );
          await sendLink(req, email, name, "verify", rawToken);
        }
        await connection.query("COMMIT");
      } catch (error) {
        await connection.query("ROLLBACK");
        throw error;
      }
    });
    return res.status(201).json({
      ok: true,
      message: emailVerificationDisabled() ? "Account created. You can sign in now." : "Check your inbox for a verification link.",
    });
  } catch (error) {
    if (error?.code === "ER_DUP_ENTRY") return sendError(res, 409, "EMAIL_EXISTS", "An account already uses this email. Try signing in instead.");
    console.warn("[Auth] Registration email could not be delivered.");
    return sendError(res, 503, "EMAIL_DELIVERY_FAILED", "The verification email could not be sent. Check the email service settings and try again.");
  }
});
router.post("/verify", csrfGuard, async (req, res) => {
  const rawToken = typeof req.body?.token === "string" ? req.body.token : "";
  if (!rawToken || rawToken.length > 256) return sendError(res, 400, "INVALID_TOKEN", "This verification link is invalid or expired.");
  try {
    const tokens = await queryRows(
      `SELECT id, account_id FROM email_tokens WHERE token_hash = ? AND token_type = 'verify' AND used_at IS NULL AND expires_at > CURRENT_TIMESTAMP LIMIT 1`,
      [hash(rawToken)]
    );
    const record = tokens[0];
    if (!record) return sendError(res, 400, "INVALID_TOKEN", "This verification link is invalid or expired.");
    await withConnection(async (connection) => {
      await connection.query("BEGIN");
      try {
        await connection.execute(`UPDATE email_accounts SET email_verified_at = CURRENT_TIMESTAMP WHERE id = ?`, [record.account_id]);
        await connection.execute(`UPDATE email_tokens SET used_at = CURRENT_TIMESTAMP WHERE id = ? AND used_at IS NULL`, [record.id]);
        await connection.query("COMMIT");
      } catch (error) {
        await connection.query("ROLLBACK");
        throw error;
      }
    });
    return res.json({ ok: true, message: "Your email is verified. You can now sign in." });
  } catch {
    return sendError(res, 503, "AUTH_UNAVAILABLE", "Verification is temporarily unavailable.");
  }
});
router.post("/login", csrfGuard, async (req, res) => {
  const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  if (!validEmail(email) || !password || password.length > 200) return sendError(res, 400, "INVALID_INPUT", "Enter a valid email address and password.");
  try {
    const rows = await queryRows(`SELECT id, email, name, password_hash, email_verified_at FROM email_accounts WHERE email = ? LIMIT 1`, [email]);
    const account = rows[0];
    if (!account || !await passwordMatches(password, account.password_hash)) return sendError(res, 401, "INVALID_CREDENTIALS", "Email or password is incorrect.");
    if (!account.email_verified_at && !emailVerificationDisabled()) return sendError(res, 403, "EMAIL_UNVERIFIED", "Verify your email before signing in.");
    if (!account.email_verified_at && emailVerificationDisabled()) {
      await execute(`UPDATE email_accounts SET email_verified_at = CURRENT_TIMESTAMP WHERE id = ?`, [account.id]);
    }
    const sessionToken = token();
    const csrfToken = token();
    const expiresAt = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1e3);
    await execute(`INSERT INTO app_sessions (account_id, token_hash, csrf_hash, expires_at) VALUES (?, ?, ?, ?)`, [account.id, hash(sessionToken), hash(csrfToken), expiresAt]);
    res.cookie(SESSION_COOKIE, sessionToken, { ...cookieOptions, httpOnly: true, maxAge: SESSION_DAYS * 24 * 60 * 60 * 1e3 });
    setCsrfCookie(res, csrfToken);
    return res.json({ ok: true, csrfToken, user: { id: account.id, name: account.name, email: account.email, emailVerified: true } });
  } catch {
    return sendError(res, 503, "AUTH_UNAVAILABLE", "Authentication is temporarily unavailable.");
  }
});
router.post("/logout", csrfGuard, async (req, res) => {
  try {
    const sessionToken = readCookies(req)[SESSION_COOKIE];
    if (sessionToken) await execute(`DELETE FROM app_sessions WHERE token_hash = ?`, [hash(sessionToken)]);
    res.clearCookie(SESSION_COOKIE, { ...cookieOptions, httpOnly: true });
    res.clearCookie(CSRF_COOKIE, { ...cookieOptions, httpOnly: false });
    return res.json({ ok: true });
  } catch {
    return sendError(res, 503, "AUTH_UNAVAILABLE", "Could not sign out. Please try again.");
  }
});
router.post("/forgot-password", csrfGuard, async (req, res) => {
  const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
  if (!validEmail(email)) return sendError(res, 400, "INVALID_INPUT", "Enter a valid email address.");
  if (!isSmtpConfigured()) return sendError(res, 503, "EMAIL_NOT_CONFIGURED", "Email delivery is not configured yet. Add your SMTP settings to enable password reset.");
  try {
    const accounts = await queryRows(`SELECT id, email, name, password_hash, email_verified_at FROM email_accounts WHERE email = ? LIMIT 1`, [email]);
    if (accounts[0]) {
      const rawToken = await createEmailToken(accounts[0].id, "reset", 1);
      await sendLink(req, email, accounts[0].name, "reset", rawToken);
    }
    return res.json({ ok: true, message: "If an account matches that email, a reset link is on its way." });
  } catch {
    console.warn("[Auth] Password-reset email could not be delivered.");
    return sendError(res, 503, "EMAIL_DELIVERY_FAILED", "The reset email could not be sent. Check the email service settings and try again.");
  }
});
router.post("/reset-password", csrfGuard, async (req, res) => {
  const rawToken = typeof req.body?.token === "string" ? req.body.token : "";
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  if (!rawToken || rawToken.length > 256 || password.length < 10 || password.length > 200) return sendError(res, 400, "INVALID_INPUT", "Use a valid reset link and a password of at least 10 characters.");
  try {
    const tokens = await queryRows(
      `SELECT id, account_id FROM email_tokens WHERE token_hash = ? AND token_type = 'reset' AND used_at IS NULL AND expires_at > CURRENT_TIMESTAMP LIMIT 1`,
      [hash(rawToken)]
    );
    const record = tokens[0];
    if (!record) return sendError(res, 400, "INVALID_TOKEN", "This reset link is invalid or expired.");
    await withConnection(async (connection) => {
      await connection.query("BEGIN");
      try {
        await connection.execute(`UPDATE email_accounts SET password_hash = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [await makePasswordHash(password), record.account_id]);
        await connection.execute(`UPDATE email_tokens SET used_at = CURRENT_TIMESTAMP WHERE id = ? AND used_at IS NULL`, [record.id]);
        await connection.execute(`DELETE FROM app_sessions WHERE account_id = ?`, [record.account_id]);
        await connection.query("COMMIT");
      } catch (error) {
        await connection.query("ROLLBACK");
        throw error;
      }
    });
    return res.json({ ok: true, message: "Password updated. Sign in with your new password." });
  } catch {
    return sendError(res, 503, "AUTH_UNAVAILABLE", "Password reset is temporarily unavailable.");
  }
});
router.post("/resend-verification", csrfGuard, async (req, res) => {
  const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
  if (!validEmail(email)) return sendError(res, 400, "INVALID_INPUT", "Enter a valid email address.");
  if (!isSmtpConfigured()) return sendError(res, 503, "EMAIL_NOT_CONFIGURED", "Email delivery is not configured yet. Add your SMTP settings to resend verification.");
  try {
    const account = (await queryRows(`SELECT id, email, name, password_hash, email_verified_at FROM email_accounts WHERE email = ? LIMIT 1`, [email]))[0];
    if (account && !account.email_verified_at) {
      const rawToken = await createEmailToken(account.id, "verify", LOGIN_LINK_HOURS);
      await sendLink(req, email, account.name, "verify", rawToken);
    }
    return res.json({ ok: true, message: "If the account needs verification, a new link is on its way." });
  } catch {
    console.warn("[Auth] Verification email could not be delivered.");
    return sendError(res, 503, "EMAIL_DELIVERY_FAILED", "The verification email could not be sent. Check the email service settings and try again.");
  }
});
function registerAuthRoutes(app) {
  app.use("/api/auth", router);
}
export {
  authGuard,
  csrfGuard,
  registerAuthRoutes
};
