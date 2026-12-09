# Notzara

**Split payments, family payments, and solidarity purchases — powered by CoDi.**

Notzara is a payment coordination platform built for small merchants in Mexico. It lets several people split a purchase, an authorized family member pay on behalf of someone else, or a customer pay for a product or service that another person can redeem later. It also supports recurring installment payments by period.

Every contribution goes **directly to the merchant's bank account**. Notzara coordinates the payment flow and shows what has been confirmed and what is still missing — it never holds, pools, or redistributes funds.

> Built for Hackatón México 2026 with the Pey API and CoDi.

---

## Why Notzara?

Paying is not always a one-person task:

- A group wants to split a purchase without one person fronting the full amount.
- An older adult needs a family member to pay remotely on their behalf.
- Someone wants to pay for a meal or service that another person can redeem later.
- A gym, academy, or club needs to collect a monthly fee that can be paid by one person, split among several, or covered by a family member.

Notzara handles all four cases with the same core mechanism: contributions, payment links, CoDi QR codes, and webhook-confirmed payments.

## Features

- **Split purchases** — divide a total among several payers, each with their own payment link.
- **Pay for someone else** — an authorized family member pays remotely; the beneficiary does not need to operate a banking app.
- **Solidarity units** — pay for a product or service that stays available and can be redeemed exactly once.
- **Installments by period** — plans and subscriptions generate a new charge each period.
- **No customer account required** — payers open a payment link; the CoDi QR is created at that moment, so it does not expire before they see it.
- **Webhook-confirmed payments** — a payment only counts when Pey confirms it. Screenshots and return screens never mark anything as paid.
- **Live progress for the merchant** — confirmed, pending, and remaining amounts, always in integer cents.
- **Review queue** — duplicate, excess, or unmatched payments go to review instead of silently changing totals.

## How it works

1. The merchant creates a purchase, installment, or solidarity unit.
2. Notzara splits it into contributions and generates a payment link for each payer.
3. When a payer opens their link, Notzara requests a CoDi QR code from Pey (10-minute expiration).
4. The payer authorizes the payment in their own banking app.
5. Pey sends a signed webhook; Notzara verifies the signature, confirms the transaction with Pey, and only then marks the contribution as paid.
6. The merchant sees the updated progress in real time and delivers or redeems once the total is fully confirmed.

## Tech stack

| Layer | Technology |
|---|---|
| Framework | Next.js + React + TypeScript (strict) |
| Architecture | Modular monolith (Node.js) |
| Database | PostgreSQL 16 + Prisma, with Row Level Security |
| Validation | Zod |
| Async work | Transactional outbox + worker |
| Payments | Pey API (CoDi QR and push), signed webhooks |
| Runtime | Docker + Docker Compose |

Money is handled in integer cents end to end. Payment states can only change through least-privilege PostgreSQL functions — the application role cannot mark a payment as paid directly.

## Getting started

### Prerequisites

- Docker and Docker Compose
- A Pey account and API key (for real CoDi transactions)

### Run locally

```bash
git clone <repository-url>
cd notzara
cp .env.example .env   # fill in your own values; never commit .env
docker compose up --build
```

This starts the app, the background worker, and PostgreSQL. Database migrations run through the `migrate` service.

For development without real payments, use the built-in fake Pey client, which simulates QR creation, signed webhooks, duplicate events, excess payments, and creation timeouts.

> **Demo note:** real transactions in the demo run against Pey's test account with $0.01 MXN payments, which are not refunded. Production use requires the merchant's own active receiving account.

## Project structure

```text
context/    Product, use cases, business rules, database, API, and Pey docs
prompts/    Step-by-step build prompts used to develop the back end
src/        Application code (modular monolith)
prisma/     Database schema and migrations
```

The `context/` folder is the source of truth for product and technical decisions: use cases (CU), functional requirements (RF), business rules (RN), the database design with RLS, and the OpenAPI 3.1 contract.

## Security notes

- Secrets live only in environment variables — never in code, logs, or documents.
- Webhook signatures are verified over the raw request body before parsing.
- Events are deduplicated by webhook ID and transaction ID; a second real payment on the same QR is treated as excess and sent to review.
- Payer links store only a token hash, expire, and can be revoked.
- Push payment requests are only sent after the payer's consent; first contact is always through a shared link.

## Status

In active development for Hackatón México 2026. The back end is being built in phases, from Docker setup and the database with RLS to the Pey integration, webhook reconciliation, and end-to-end demo tests.

## License

To be defined.
