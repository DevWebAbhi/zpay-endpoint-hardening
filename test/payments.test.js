const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createApp } = require('../src/app');
const { resetStores } = require('../src/paymentStore');

async function startServer() {
  const app = createApp();
  const server = app.listen(0);
  await once(server, 'listening');
  const { port } = server.address();
  return { server, baseUrl: `http://127.0.0.1:${port}` };
}

async function postPayment(baseUrl, body, headers = {}) {
  const response = await fetch(`${baseUrl}/v1/payments`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer token-operator',
      ...headers,
    },
    body: JSON.stringify(body),
  });

  const text = await response.text();
  const parsed = text ? JSON.parse(text) : null;
  return { response, body: parsed };
}

test.beforeEach(() => {
  resetStores();
});

test('returns 400 when amount is missing', async () => {
  const { server, baseUrl } = await startServer();

  try {
    const { response, body } = await postPayment(baseUrl, { transaction_ref: 'txn_1' });
    assert.equal(response.status, 400);
    assert.deepEqual(body, {
      error: {
        code: 'missing_amount',
        param: 'amount',
        message: 'The amount field is required.',
      },
    });
  } finally {
    server.close();
  }
});

test('returns 401 when auth token is missing or invalid', async () => {
  const { server, baseUrl } = await startServer();

  try {
    const response = await fetch(`${baseUrl}/v1/payments`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ amount: 100, transaction_ref: 'txn_1' }),
    });

    const body = await response.json();
    assert.equal(response.status, 401);
    assert.equal(body.error.code, 'missing_auth_token');
  } finally {
    server.close();
  }
});

test('returns 403 for authenticated viewer role', async () => {
  const { server, baseUrl } = await startServer();

  try {
    const response = await fetch(`${baseUrl}/v1/payments`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer token-viewer',
      },
      body: JSON.stringify({ amount: 100, transaction_ref: 'txn_1' }),
    });

    const body = await response.json();
    assert.equal(response.status, 403);
    assert.equal(body.error.code, 'insufficient_role');
  } finally {
    server.close();
  }
});

test('returns 422 when amount exceeds limit', async () => {
  const { server, baseUrl } = await startServer();

  try {
    const { response, body } = await postPayment(baseUrl, {
      amount: 100001,
      transaction_ref: 'txn_1',
    });

    assert.equal(response.status, 422);
    assert.equal(body.error.code, 'amount_exceeds_limit');
  } finally {
    server.close();
  }
});

test('returns 409 when transaction_ref was already processed', async () => {
  const { server, baseUrl } = await startServer();

  try {
    await postPayment(baseUrl, { amount: 100, transaction_ref: 'txn_1' });
    const { response, body } = await postPayment(baseUrl, { amount: 100, transaction_ref: 'txn_1' });

    assert.equal(response.status, 409);
    assert.equal(body.error.code, 'transaction_ref_already_processed');
  } finally {
    server.close();
  }
});

test('reuses the original response for the same idempotency key and amount', async () => {
  const { server, baseUrl } = await startServer();

  try {
    const first = await postPayment(baseUrl, { amount: 500, transaction_ref: 'txn_1' }, {
      'idempotency-key': 'idem-1',
    });

    const second = await postPayment(baseUrl, { amount: 500, transaction_ref: 'txn_2' }, {
      'idempotency-key': 'idem-1',
    });

    assert.equal(first.response.status, 201);
    assert.equal(second.response.status, 201);
    assert.deepEqual(second.body, first.body);
  } finally {
    server.close();
  }
});

test('returns 400 when idempotency key is reused with a different amount', async () => {
  const { server, baseUrl } = await startServer();

  try {
    await postPayment(baseUrl, { amount: 500, transaction_ref: 'txn_1' }, {
      'idempotency-key': 'idem-1',
    });

    const { response, body } = await postPayment(baseUrl, { amount: 600, transaction_ref: 'txn_2' }, {
      'idempotency-key': 'idem-1',
    });

    assert.equal(response.status, 400);
    assert.equal(body.error.code, 'idempotency_key_body_mismatch');
  } finally {
    server.close();
  }
});

test('enforces 50 requests per minute per user', async () => {
  const { server, baseUrl } = await startServer();

  try {
    for (let index = 1; index <= 50; index += 1) {
      const response = await fetch(`${baseUrl}/v1/payments`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer token-operator',
          'idempotency-key': `idem-${index}`,
        },
        body: JSON.stringify({ amount: index, transaction_ref: `txn_${index}` }),
      });

      assert.equal(response.status, 201);
    }

    const overflow = await fetch(`${baseUrl}/v1/payments`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer token-operator',
        'idempotency-key': 'idem-51',
      },
      body: JSON.stringify({ amount: 51, transaction_ref: 'txn_51' }),
    });

    const body = await overflow.json();
    assert.equal(overflow.status, 429);
    assert.ok(overflow.headers.get('retry-after'));
    assert.equal(body.error.code, 'rate_limit_exceeded');
  } finally {
    server.close();
  }
});

test('supports amount_inr fallback and amount priority', async () => {
  const { server, baseUrl } = await startServer();

  try {
    const fallback = await postPayment(baseUrl, {
      amount_inr: 700,
      transaction_ref: 'txn_1',
    });

    const priority = await postPayment(baseUrl, {
      amount: 800,
      amount_inr: 700,
      transaction_ref: 'txn_2',
    });

    assert.equal(fallback.response.status, 201);
    assert.equal(fallback.body.data.amount, 700);
    assert.equal(priority.response.status, 201);
    assert.equal(priority.body.data.amount, 800);
  } finally {
    server.close();
  }
});