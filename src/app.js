const express = require('express');
const {
  transactionStore,
  idempotencyStore,
  rateLimitStore,
} = require('./paymentStore');

const AUTH_TOKENS = new Map([
  ['token-viewer', { userId: 'user-viewer', role: 'viewer' }],
  ['token-operator', { userId: 'user-operator', role: 'operator' }],
  ['token-admin', { userId: 'user-admin', role: 'admin' }],
]);

const MAX_AMOUNT_INR = 100000;
const MAX_REQUESTS_PER_MINUTE = 50;
const AUTHORIZED_ROLES = new Set(['operator', 'admin']);

function sendError(res, statusCode, code, param, message, extraHeaders = {}) {
  return res.status(statusCode).set(extraHeaders).json({
    error: {
      code,
      param,
      message,
    },
  });
}

function normalizeAmount(body) {
  if (body.amount !== undefined && body.amount !== null) {
    return Number(body.amount);
  }

  // v2: remove amount_inr fallback
  if (body.amount_inr !== undefined && body.amount_inr !== null) {
    return Number(body.amount_inr);
  }

  return null;
}

function requireAuth(req, res, next) {
  const header = req.get('authorization');

  if (!header || !header.startsWith('Bearer ')) {
    return sendError(
      res,
      401,
      'missing_auth_token',
      'authorization',
      'Authorization bearer token is required.'
    );
  }

  const token = header.slice('Bearer '.length).trim();
  const principal = AUTH_TOKENS.get(token);

  if (!principal) {
    return sendError(
      res,
      401,
      'invalid_auth_token',
      'authorization',
      'Authorization token is invalid.'
    );
  }

  req.user = principal;
  return next();
}

function requirePaymentRole(req, res, next) {
  if (!AUTHORIZED_ROLES.has(req.user.role)) {
    return sendError(
      res,
      403,
      'insufficient_role',
      'role',
      'Authenticated user does not have permission to charge payments.'
    );
  }

  return next();
}

function rateLimitByUser(req, res, next) {
  const userId = req.user.userId;
  const now = Date.now();
  const windowMs = 60_000;
  const currentBucket = rateLimitStore.get(userId);

  let bucket = currentBucket;
  if (!bucket || now - bucket.windowStart >= windowMs) {
    bucket = { windowStart: now, count: 0 };
  }

  bucket.count += 1;
  rateLimitStore.set(userId, bucket);

  if (bucket.count > MAX_REQUESTS_PER_MINUTE) {
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((bucket.windowStart + windowMs - now) / 1000)
    );

    return sendError(
      res,
      429,
      'rate_limit_exceeded',
      'user_id',
      'Too many requests for this authenticated user. Retry later.',
      { 'Retry-After': String(retryAfterSeconds) }
    );
  }

  return next();
}

function processPayment(req, res) {
  const amount = normalizeAmount(req.body || {});
  const transactionRef = req.body?.transaction_ref;
  const idempotencyKey = req.get('idempotency-key');

  if (amount === null || Number.isNaN(amount)) {
    return sendError(
      res,
      400,
      'missing_amount',
      'amount',
      'The amount field is required.'
    );
  }

  if (!Number.isFinite(amount) || amount <= 0) {
    return sendError(
      res,
      400,
      'invalid_amount',
      'amount',
      'The amount must be a positive number.'
    );
  }

  if (!transactionRef) {
    return sendError(
      res,
      400,
      'missing_transaction_ref',
      'transaction_ref',
      'The transaction_ref field is required.'
    );
  }

  const idempotencyScope = idempotencyKey ? `${req.user.userId}:${idempotencyKey}` : null;

  if (idempotencyScope) {
    const cached = idempotencyStore.get(idempotencyScope);
    if (cached) {
      if (cached.amount !== amount) {
        return sendError(
          res,
          400,
          'idempotency_key_body_mismatch',
          'amount',
          'Idempotency-Key was reused with a different amount.'
        );
      }

      return res.status(cached.statusCode).json(cached.body);
    }
  }

  if (amount > MAX_AMOUNT_INR) {
    return sendError(
      res,
      422,
      'amount_exceeds_limit',
      'amount',
      'Amount cannot exceed ₹1,00,000.'
    );
  }

  if (transactionStore.has(transactionRef)) {
    return sendError(
      res,
      409,
      'transaction_ref_already_processed',
      'transaction_ref',
      'This transaction_ref has already been processed.'
    );
  }

  const payment = {
    payment_id: `pay_${Date.now()}_${Math.random().toString(16).slice(2, 10)}`,
    transaction_ref: transactionRef,
    amount,
    currency: 'INR',
    status: 'processed',
    user_id: req.user.userId,
  };

  transactionStore.set(transactionRef, payment);

  const responseBody = {
    data: payment,
  };

  if (idempotencyScope) {
    idempotencyStore.set(idempotencyScope, {
      amount,
      statusCode: 201,
      body: responseBody,
    });
  }

  return res.status(201).json(responseBody);
}

function createApp() {
  const app = express();

  app.use(express.json());

  app.post('/v1/payments', requireAuth, requirePaymentRole, rateLimitByUser, processPayment);

  app.use((error, req, res, next) => {
    if (error instanceof SyntaxError && 'body' in error) {
      return sendError(
        res,
        400,
        'invalid_json',
        'body',
        'Request body must be valid JSON.'
      );
    }

    return next(error);
  });

  app.use((error, req, res, next) => {
    if (res.headersSent) {
      return next(error);
    }

    return sendError(
      res,
      500,
      'internal_server_error',
      'request',
      'An unexpected error occurred.'
    );
  });

  return app;
}

module.exports = {
  createApp,
  normalizeAmount,
};