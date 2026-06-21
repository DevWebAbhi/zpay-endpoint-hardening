# zpay-endpoint-hardening

## Overview

This repository implements a hardened `POST /v1/payments` contract for ZPay using Express.js and in-memory state. The focus is HTTP behavior: structured errors, authentication, role checks, idempotency, rate limiting, and backward-compatible field handling.

## Local Setup

1. Install dependencies.

```bash
npm install
```

2. Run the test suite.

```bash
npm test
```

3. Start the API.

```bash
npm start
```

The server listens on port `3000` by default.

## Authentication Tokens

The implementation uses mocked bearer tokens:

- `token-viewer` -> viewer
- `token-operator` -> operator
- `token-admin` -> admin

Only operator and admin roles can create payments.

## Curl Examples

Create a payment using `amount`:

```bash
curl -i -X POST http://localhost:3000/v1/payments \
	-H "Authorization: Bearer token-operator" \
	-H "Content-Type: application/json" \
	-H "Idempotency-Key: pay-123" \
	-d '{"amount":500,"transaction_ref":"txn_001"}'
```

Create a payment using the backward-compatible `amount_inr` field:

```bash
curl -i -X POST http://localhost:3000/v1/payments \
	-H "Authorization: Bearer token-admin" \
	-H "Content-Type: application/json" \
	-d '{"amount_inr":700,"transaction_ref":"txn_002"}'
```

Retry the same idempotent request:

```bash
curl -i -X POST http://localhost:3000/v1/payments \
	-H "Authorization: Bearer token-operator" \
	-H "Content-Type: application/json" \
	-H "Idempotency-Key: pay-123" \
	-d '{"amount":500,"transaction_ref":"txn_001"}'
```

## Assumptions

- The required payment role is `operator` or `admin`; `viewer` is denied with `403`.
- Idempotency is scoped per authenticated user and `Idempotency-Key`.
- Reusing an idempotency key with a different amount returns `400`.
- Transaction uniqueness is enforced through `transaction_ref` in memory.
- `amount` takes priority over `amount_inr` when both are present.
- `amount_inr` support remains only for v1 backward compatibility and is marked for future removal in code.