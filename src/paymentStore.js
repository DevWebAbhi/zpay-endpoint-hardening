const transactionStore = new Map();
const idempotencyStore = new Map();
const rateLimitStore = new Map();

function resetStores() {
  transactionStore.clear();
  idempotencyStore.clear();
  rateLimitStore.clear();
}

module.exports = {
  transactionStore,
  idempotencyStore,
  rateLimitStore,
  resetStores,
};