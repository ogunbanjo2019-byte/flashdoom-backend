# Flashdoom — Node.js + Supabase

This is a plain JavaScript Node.js/Express application. It does not use TypeScript, Drizzle, React, Vite, or an ORM. Supabase provides the PostgreSQL database; the app accesses it directly through the `pg` package and SQL in `database/schema.sql`.

## Quick start

Requirements: Node.js 22+ and a Supabase project. Configure `SUPABASE_DB_URL` in `.env`, then run:

```bash
cp .env.example .env
npm install
npm run db:setup
npm run dev
```

Open <http://localhost:3000>. Health check: <http://localhost:3000/api/health>.

For production:

```bash
npm install --omit=dev
npm start
```

## Supabase database setup

1. Create a Supabase project.
2. In Supabase, open **Project Settings → Database → Connect**.
3. Copy the **Session pooler** connection string for Node.js. Use the session pooler connection for this backend because it uses transactions and long-lived database work.
4. Set it as `SUPABASE_DB_URL` in your local `.env` file and in Render's environment variables.
5. Run `npm run db:setup` once against the Supabase database. This executes `database/schema.sql` and creates the application tables.

The app is still using PostgreSQL SQL through `pg`; moving from Render PostgreSQL to Supabase does not require rewriting the authentication or data routes. `DATABASE_URL` remains supported as a fallback.

## Environment variables

Copy `.env.example` to `.env` for local development. On Render, add the variables in the service's Environment settings instead of committing `.env`.

Required database variables:

```text
SUPABASE_DB_URL=postgresql://postgres.PROJECT_REF:PASSWORD@aws-0-REGION.pooler.supabase.com:5432/postgres
FRONTEND_ORIGIN=https://your-frontend.vercel.app
```

Do not use a local connection such as `localhost:5432` in Render. Do not put the Supabase password in source control.

Required for production email:

```text
RESEND_API_KEY=re_your_new_key
RESEND_FROM=Flashdoom <noreply@your-verified-domain.com>
FRONTEND_ORIGIN=https://your-frontend.vercel.app
```

`SMTP_PASSWORD` and `SMTP_FROM` are still accepted as backwards-compatible aliases. Registration, email verification, and password reset require a valid Resend API key and a sender address on a domain whose Resend status is **verified**. The Resend test sender `onboarding@resend.dev` is limited and is not suitable for arbitrary signup recipients.

For temporary testing without Resend, set `DISABLE_EMAIL_VERIFICATION=true` in Render. New accounts will be marked verified immediately and can sign in without an email. Remove this variable or set it to `false` before production because this bypasses proof of email ownership.

The API root is `GET /` and returns a small JSON health message. The detailed health check is `GET /api/health`, including `databaseProvider: "supabase"` when `SUPABASE_DB_URL` is active.

## API overview

Authentication: `GET /api/auth/csrf`, `/api/auth/email-status`, `/api/auth/me`; `POST /api/auth/register`, `/login`, `/logout`, `/verify`, `/forgot-password`, `/reset-password`, `/resend-verification`.

Application data: `GET /api/data/subscription`, `/payment-methods`; authenticated dashboard, receipts, transactions, activities, and profile endpoints are under `/api/data/...`. Mutations require the CSRF cookie/header pair.
