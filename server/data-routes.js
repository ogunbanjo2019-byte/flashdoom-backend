import { Router } from "express";
import { execute, queryRows } from "./app-db.js";
import { authGuard, csrfGuard } from "./auth-routes.js";
const router = Router();
const providers = /* @__PURE__ */ new Set(["cash_app", "zelle", "paypal"]);
const paymentMethods = [
  { id: "cash_app", label: "Cash App", mark: "$", tone: "mint" },
  { id: "zelle", label: "Zelle", mark: "Z", tone: "violet" },
  { id: "paypal", label: "PayPal", mark: "P", tone: "blue" },
  { id: "chime", label: "Chime", mark: "c", tone: "green" },
  { id: "apple_pay", label: "Apple Pay", mark: "\uF8FF", tone: "dark" }
];
function fail(res, status, code, message) {
  return res.status(status).json({ ok: false, code, message });
}
router.get("/subscription", (_req, res) => {
  res.json({ name: "Free", monthlyPrice: 0, currency: "USD", features: ["Unlimited receipts", "All receipt templates", "Payment history views", "Email support"] });
});
router.get("/payment-methods", (_req, res) => {
  res.json({ methods: paymentMethods.map((method) => ({ ...method, connected: false })) });
});
router.get("/dashboard", authGuard, async (req, res) => {
  try {
    const id = req.account.id;
    const receiptRows = await queryRows(`SELECT COUNT(*) AS total FROM receipts WHERE account_id = ?`, [id]);
    const transactionRows = await queryRows(`SELECT COUNT(*) AS total, COALESCE(SUM(amount), 0) AS total_amount FROM payment_transactions WHERE account_id = ?`, [id]);
    return res.json({ receiptCount: Number(receiptRows[0]?.total ?? 0), mailCount: 0, transactionCount: Number(transactionRows[0]?.total ?? 0), walletBalance: Number(transactionRows[0]?.total_amount ?? 0), statusLevel: "Bronze", progress: 0, nextLevel: "Silver" });
  } catch {
    return fail(res, 503, "DATA_UNAVAILABLE", "Dashboard data is temporarily unavailable.");
  }
});
router.get("/receipts", authGuard, async (req, res) => {
  try {
    const rows = await queryRows(
      `SELECT id, title, customer_name, amount, payload, created_at FROM receipts WHERE account_id = ? ORDER BY created_at DESC LIMIT 100`,
      [req.account.id]
    );
    return res.json({ receipts: rows.map((row) => ({ id: row.id, title: row.title, customerName: row.customer_name, amount: Number(row.amount), payload: JSON.parse(row.payload), createdAt: row.created_at })) });
  } catch {
    return fail(res, 503, "DATA_UNAVAILABLE", "Receipts are temporarily unavailable.");
  }
});
router.post("/receipts", authGuard, csrfGuard, async (req, res) => {
  const title = typeof req.body?.title === "string" ? req.body.title.trim() : "";
  const customerName = typeof req.body?.customerName === "string" ? req.body.customerName.trim() : "";
  const amount = Number(req.body?.amount);
  const payload = req.body?.payload && typeof req.body.payload === "object" ? req.body.payload : {};
  if (!title || title.length > 160 || !customerName || customerName.length > 160 || !Number.isFinite(amount) || amount < 0 || amount > 1e9) {
    return fail(res, 400, "INVALID_RECEIPT", "Enter a receipt title, customer name, and a valid non-negative amount.");
  }
  try {
    const result = await execute(`INSERT INTO receipts (account_id, title, customer_name, amount, payload) VALUES (?, ?, ?, ?, ?) RETURNING id`, [req.account.id, title, customerName, amount.toFixed(2), JSON.stringify(payload)]);
    await execute(`INSERT INTO activities (account_id, event_type, title, detail) VALUES (?, 'receipt', 'Receipt saved', ?)`, [req.account.id, title]);
    return res.status(201).json({ ok: true, id: result.rows[0]?.id });
  } catch {
    return fail(res, 503, "DATA_UNAVAILABLE", "The receipt could not be saved. Please try again.");
  }
});
router.get("/transactions/:provider", authGuard, async (req, res) => {
  const provider = req.params.provider.replaceAll("-", "_");
  if (!providers.has(provider)) return fail(res, 404, "PROVIDER_NOT_FOUND", "This transaction provider is not available.");
  try {
    const rows = await queryRows(
      `SELECT id, amount, status, reference, created_at FROM payment_transactions WHERE account_id = ? AND provider = ? ORDER BY created_at DESC LIMIT 100`,
      [req.account.id, provider]
    );
    return res.json({ transactions: rows.map((row) => ({ id: row.id, amount: Number(row.amount), status: row.status, reference: row.reference, createdAt: row.created_at })) });
  } catch {
    return fail(res, 503, "DATA_UNAVAILABLE", "Transaction history is temporarily unavailable.");
  }
});
router.get("/activities", authGuard, async (req, res) => {
  try {
    const rows = await queryRows(
      `SELECT id, event_type, title, detail, created_at FROM activities WHERE account_id = ? ORDER BY created_at DESC LIMIT 50`,
      [req.account.id]
    );
    return res.json({ activities: rows.map((row) => ({ id: row.id, type: row.event_type, title: row.title, detail: row.detail, createdAt: row.created_at })) });
  } catch {
    return fail(res, 503, "DATA_UNAVAILABLE", "Activity history is temporarily unavailable.");
  }
});
router.put("/profile", authGuard, csrfGuard, async (req, res) => {
  const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
  if (name.length < 2 || name.length > 160) return fail(res, 400, "INVALID_NAME", "Enter a name between 2 and 160 characters.");
  try {
    await execute(`UPDATE email_accounts SET name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [name, req.account.id]);
    return res.json({ ok: true, name });
  } catch {
    return fail(res, 503, "DATA_UNAVAILABLE", "Your profile could not be saved.");
  }
});
function registerDataRoutes(app) {
  app.use("/api/data", router);
}
export {
  registerDataRoutes
};
