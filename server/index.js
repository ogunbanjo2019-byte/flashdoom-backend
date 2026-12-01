import "dotenv/config";
import express from "express";
import { registerAuthRoutes } from "./auth-routes.js";
import { registerDataRoutes } from "./data-routes.js";
import { isSmtpConfigured } from "./mailer.js";
import { getDatabaseUrl } from "./app-db.js";

const app = express();
const port = Number(process.env.PORT || 3000);

app.disable("x-powered-by");

const allowedOrigins = new Set(
  (process.env.FRONTEND_ORIGIN || "")
    .split(",")
    .map((origin) => origin.trim().replace(/\/$/, ""))
    .filter(Boolean),
);

app.use((req, res, next) => {
  const origin = req.get("origin");

  if (origin && allowedOrigins.has(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader(
      "Access-Control-Allow-Headers",
      "Content-Type, X-CSRF-Token",
    );
    res.setHeader(
      "Access-Control-Allow-Methods",
      "GET, POST, PUT, DELETE, OPTIONS",
    );
    res.vary("Origin");
  }

  if (req.method === "OPTIONS") {
    if (origin && !allowedOrigins.has(origin)) {
      return res.sendStatus(403);
    }

    return res.sendStatus(204);
  }

  next();
});

app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ limit: "2mb", extended: false }));

app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=()",
  );
  next();
});

app.get("/api/health", (_req, res) => {
  res.json({
    status: "ok",
    databaseConfigured: Boolean(getDatabaseUrl()),
    databaseProvider: process.env.SUPABASE_DB_URL ? "supabase" : "postgresql",
    emailConfigured: isSmtpConfigured(),
  });
});

app.get("/", (_req, res) => {
  res.json({
    service: "Flashdoom API",
    status: "ok",
    health: "/api/health",
  });
});

registerAuthRoutes(app);
registerDataRoutes(app);

app.use("/api", (_req, res) => {
  res.status(404).json({
    ok: false,
    code: "NOT_FOUND",
    message: "API route not found.",
  });
});

app.listen(port, "0.0.0.0", () => {
  console.log(`Flashdoom API listening on port ${port}`);
});
