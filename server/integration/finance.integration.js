import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import mariadb from 'mariadb';
import { createApp } from '../src/app.js';
import { createAuthRepository } from '../src/auth/repository.js';
import { createProcurementRepository } from '../src/procurement/repository.js';
import { createFinanceRepository } from '../src/procurement/finance.js';
import { hashPassword } from '../src/auth/passwords.js';

// Explicitly opt in against a local test server. Never read the application's DB_* credentials.
const host = process.env.TEST_DB_HOST;
const configured = ['127.0.0.1', 'localhost'].includes(host);
if (!configured) throw new Error('Set TEST_DB_HOST=127.0.0.1 and TEST_DB_USER for a local disposable test server.');
if (!process.env.TEST_DB_USER) throw new Error('Set TEST_DB_USER to a local setup account allowed to create a temporary database and user.');
const suffix = randomBytes(6).toString('hex');
const database = `procura_test_${suffix}`;
const username = `procura_test_${suffix}`;
const password = randomBytes(24).toString('hex');
const applicationPassword = 'Isolated integration password 2026!';
let setup, pool, repository, server, base, createdDatabase = false, createdUser = false;
const cookies = new Map();

before(async () => {
  const options = { host, port: Number(process.env.TEST_DB_PORT || 3306) };
  setup = await mariadb.createConnection({ ...options, user: process.env.TEST_DB_USER, password: process.env.TEST_DB_PASSWORD || '', multipleStatements: true });
  await setup.query(`CREATE DATABASE ${database} CHARACTER SET utf8mb4`); createdDatabase = true;
  await setup.query(`USE ${database}`);
  const sql = async name => readFile(new URL(`../../database/${name}`, import.meta.url), 'utf8');
  await setup.query(await sql('01-schema.sql'));
  await setup.query(await sql('02-seed.sql'));
  const advanced = (await sql('03-advanced.sql')).replace(/^DELIMITER.*$/gm, '');
  for (const statement of advanced.split('$$').map(value => value.trim()).filter(Boolean)) await setup.query(statement);
  await setup.query(`CREATE USER '${username}'@'%' IDENTIFIED BY ?`, [password]); createdUser = true;
  for (const name of ['04-app-privileges.sql', '05-auth.sql']) {
    const rewritten = (await sql(name)).replaceAll('procura\\_db', database.replaceAll('_', '\\_'))
      .replaceAll('procura_db', database).replaceAll('procura_app', username);
    await setup.query(rewritten);
  }
  await setup.query('UPDATE Login SET IsActive = TRUE, PasswordHash = ?', [await hashPassword(applicationPassword)]);
  pool = mariadb.createPool({ ...options, user: username, password, database, connectionLimit: 8 });
  repository = { ...createAuthRepository(pool), ...createProcurementRepository(pool) };
  server = createApp({ repository, config: { production: false, origin: 'http://127.0.0.1:5173', proxyHops: 0 } }).listen(0, '127.0.0.1');
  await once(server, 'listening'); base = `http://127.0.0.1:${server.address().port}/api`;
  for (const [role, name] of Object.entries({ Employee: 'sara.ahmed', Manager: 'lina.hassan', Purchasing: 'daniel.lee', Receiving: 'noor.ali', Finance: 'omar.khan', Admin: 'sofia.garcia' })) {
    const response = await request('/auth/login', { method: 'POST', body: { email: `${name}@procura.co`, password: applicationPassword }, role: null });
    assert.equal(response.status, 200); cookies.set(role, response.cookie);
  }
});

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  if (pool) await pool.end();
  if (setup) {
    if (createdDatabase) await setup.query(`DROP DATABASE ${database}`);
    if (createdUser) await setup.query(`DROP USER '${username}'@'%'`);
    await setup.end();
  }
});

async function request(path, { method = 'GET', body, role = 'Finance' } = {}) {
  const response = await fetch(base + path, { method, headers: {
    ...(cookies.has(role) ? { Cookie: cookies.get(role) } : {}),
    ...(method !== 'GET' ? { 'X-Procura-Request': '1', Origin: 'http://127.0.0.1:5173' } : {}),
    ...(body ? { 'Content-Type': 'application/json' } : {}),
  }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: response.status, body: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] };
}
async function order({ received = true, multiple = false } = {}) {
  const products = [3];
  if (multiple) {
    const product = await repository.createProduct({ productName: `Review ${randomBytes(4).toString('hex')}`, description: '', category: 'Review' });
    await repository.addListing(3, { productId: product.productId, vendorSku: 'TEST', agreedUnitPrice: '40.00', leadTimeDays: 1 });
    products.push(product.productId);
  }
  const request = await repository.createRequest(1, { justification: 'Disposable integration test', items: products.map(productId => ({ productId, quantity: 4, estimatedUnitPrice: '40.00' })) });
  await repository.decideRequest(5, request.requestId, { decision: 'Approved', comments: '' });
  const created = await repository.createOrder({ requestId: request.requestId, vendorId: 3, orderDate: '2026-11-30', expectedDeliveryDate: '2026-12-02',
    items: products.map(productId => ({ productId, quantity: 4, unitPrice: '40.00' })) });
  const lines = (await repository.getOrder(created.poId)).items;
  if (received) await repository.recordDelivery(7, { deliveryDate: '2026-11-30', items: lines.map(item => ({ poItemId: item.poItemId, quantity: 4 })) });
  return { poId: created.poId, lines };
}
const invoiceBody = source => ({ poId: source.poId, invoiceNumber: `TEST-${source.poId}`, invoiceDate: '2026-11-30', dueDate: '2026-12-02',
  items: source.lines.map(item => ({ poItemId: item.poItemId, quantityInvoiced: 4, unitPrice: '40.00' })) });
const paymentBody = invoice => ({ invoiceId: invoice.invoice.invoiceId, paymentDate: '2026-11-30', amount: invoice.total, paymentMethod: 'Bank Transfer' });
async function invoice(source = null) {
  const response = await request('/invoices', { method: 'POST', body: invoiceBody(source || await order()) });
  assert.equal(response.status, 201, JSON.stringify(response.body)); return response.body;
}

test('all financial endpoints reject anonymous callers and non-Finance roles', async () => {
  for (const role of [null, 'Employee', 'Manager', 'Purchasing', 'Receiving', 'Admin']) {
    for (const path of ['/invoices', '/invoices/1', '/invoices/eligible-orders', '/invoices/eligible-orders/1', '/payments', '/payments/1', '/payments/payable-invoices']) {
      assert.equal((await request(path, { role })).status, role === null ? 401 : 403, `${role} ${path}`);
    }
    for (const path of ['/invoices', '/payments']) assert.equal((await request(path, { role, method: 'POST', body: {} })).status, role === null ? 401 : 403);
  }
});

test('the real payable-invoice SQL loads matches and excludes seeded mismatches', async () => {
  const record = await invoice();
  const response = await request('/payments/payable-invoices');
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert(response.body.invoices.some(row => row.invoiceId === record.invoice.invoiceId));
  assert(!response.body.invoices.some(row => [11, 12].includes(row.invoiceId)));
  const filtered = await request('/invoices?status=Unpaid&match=Mismatch');
  assert.equal(filtered.status, 200); assert(filtered.body.invoices.some(row => row.invoiceId === 12));
  assert(filtered.body.invoices.every(row => row.status === 'Unpaid' && row.matchStatus === 'Mismatch'));
  const literal = await request('/invoices?search=%25%27%20OR%201%3D1%20--');
  assert.equal(literal.status, 200); assert.equal(literal.body.invoices.length, 0);
  for (const path of ['/invoices?status=Cancelled', '/invoices?match=Unknown']) assert.equal((await request(path)).status, 400);
});

test('actual invoice quantities and prices persist and mismatches block payment without side effects', async () => {
  const source = await order(); const input = invoiceBody(source); input.items[0].quantityInvoiced = 5; input.items[0].unitPrice = '41.00';
  const created = await request('/invoices', { method: 'POST', body: input }); assert.equal(created.status, 201);
  const record = created.body; assert.equal(record.total, '205.00'); assert.equal(record.matchStatus, 'Mismatch'); assert.equal(record.canPay, false);
  assert.equal(record.items[0].quantityOrdered, 4); assert.equal(record.items[0].quantityReceived, 4); assert.equal(record.items[0].quantityInvoiced, 5);
  assert.equal(record.items[0].unitPrice, '41.00');
  const paid = await request('/payments', { method: 'POST', body: paymentBody(record) });
  assert.equal(paid.status, 400); assert.match(paid.body.error, /three-way match/);
  assert.equal((await repository.getInvoice(record.invoice.invoiceId)).invoice.status, 'Unpaid');
  assert.equal((await pool.query('SELECT COUNT(*) AS total FROM Payment WHERE InvoiceID = ?', [record.invoice.invoiceId]))[0].total, 0n);
});

test('invoice validation rejects invalid/duplicate/foreign lines and unreceived orders', async () => {
  const source = await order(); const input = invoiceBody(source);
  for (const bad of [{ ...input, items: [] }, { ...input, items: [input.items[0], input.items[0]] },
    { ...input, items: [{ ...input.items[0], quantityInvoiced: 0 }] }, { ...input, items: [{ ...input.items[0], unitPrice: '-1' }] },
    { ...input, dueDate: '2026-11-01' }]) assert.equal((await request('/invoices', { method: 'POST', body: bad })).status, 400);
  const other = await order();
  assert.equal((await request('/invoices', { method: 'POST', body: { ...input, items: invoiceBody(other).items } })).status, 400);
  const unreceived = await order({ received: false });
  assert.equal((await request('/invoices', { method: 'POST', body: invoiceBody(unreceived) })).status, 409);
  assert.equal((await pool.query('SELECT COUNT(*) AS total FROM Invoice WHERE POID = ?', [source.poId]))[0].total, 0n);
});

test('concurrent invoice submissions create one invoice and return one conflict', async () => {
  const source = await order(); const input = invoiceBody(source);
  const results = await Promise.all([request('/invoices', { method: 'POST', body: input }), request('/invoices', { method: 'POST', body: input })]);
  assert.deepEqual(results.map(row => row.status).sort(), [201, 409]);
  assert.equal((await pool.query('SELECT COUNT(*) AS total FROM Invoice WHERE POID = ?', [source.poId]))[0].total, 1n);
});

test('payment amount is exact and concurrent payments commit once with Paid and Closed statuses', async () => {
  const source = await order(); const record = await invoice(source); const body = paymentBody(record);
  const wrong = await request('/payments', { method: 'POST', body: { ...body, amount: '159.99' } });
  assert.equal(wrong.status, 400); assert.match(wrong.body.error, /invoice total/);
  const results = await Promise.all([request('/payments', { method: 'POST', body }), request('/payments', { method: 'POST', body })]);
  assert.deepEqual(results.map(row => row.status).sort(), [201, 409]);
  assert.equal((await repository.getInvoice(record.invoice.invoiceId)).invoice.status, 'Paid');
  assert.equal((await repository.getOrder(source.poId)).order.status, 'Closed');
  assert.equal((await pool.query('SELECT COUNT(*) AS total FROM Payment WHERE InvoiceID = ?', [record.invoice.invoiceId]))[0].total, 1n);
  const history = await request('/payments'); assert.match(history.body.payments[0].paymentDate, /^\d{4}-\d{2}-\d{2}$/);
});

test('missing, foreign and empty invoice lines fail the detail, filter and payment eligibility checks consistently', async () => {
  const source = await order({ multiple: true }); const record = await invoice(source);
  await setup.query('DELETE FROM Invoice_Item WHERE InvoiceID = ? AND POItemID = ?', [record.invoice.invoiceId, source.lines[0].poItemId]);
  let detail = await repository.getInvoice(record.invoice.invoiceId);
  assert.equal(detail.matchStatus, 'Mismatch'); assert(detail.items.some(row => row.reason === 'Missing invoice line'));
  const foreign = await order();
  await setup.query('INSERT INTO Invoice_Item (InvoiceID, POItemID, QuantityInvoiced, UnitPrice) VALUES (?, ?, 4, 40)', [record.invoice.invoiceId, foreign.lines[0].poItemId]);
  detail = await repository.getInvoice(record.invoice.invoiceId); assert(detail.items.some(row => row.reason === 'Invoice item belongs to another order'));
  await setup.query('DELETE FROM Invoice_Item WHERE InvoiceID = ?', [record.invoice.invoiceId]);
  const eligible = await request('/payments/payable-invoices'); assert.equal(eligible.status, 200);
  assert(!eligible.body.invoices.some(row => row.invoiceId === record.invoice.invoiceId));
  assert.equal((await request('/payments', { method: 'POST', body: paymentBody(record) })).status, 400);
});

function failingPool(pattern) {
  return { query: (...args) => pool.query(...args), async getConnection() {
    const connection = await pool.getConnection();
    return { beginTransaction: () => connection.beginTransaction(), commit: () => connection.commit(), rollback: () => connection.rollback(), release: () => connection.release(),
      async query(sql, values) { if (sql.includes(pattern)) throw new Error('Injected write failure'); return connection.query(sql, values); } };
  } };
}

test('a failed invoice line rolls back the header and leaves its PO Received', async () => {
  const source = await order(); const faulty = createFinanceRepository(failingPool('INSERT INTO Invoice_Item'));
  await assert.rejects(faulty.createInvoice(invoiceBody(source)), /Injected write failure/);
  assert.equal((await repository.getOrder(source.poId)).order.status, 'Received');
  assert.equal((await pool.query('SELECT COUNT(*) AS total FROM Invoice WHERE POID = ?', [source.poId]))[0].total, 0n);
});

test('a failed status update rolls back the payment, invoice status and PO status', async () => {
  const source = await order(); const record = await invoice(source);
  const faulty = createFinanceRepository(failingPool("UPDATE Invoice SET Status = 'Paid'"));
  await assert.rejects(faulty.createPayment(paymentBody(record)), /Injected write failure/);
  assert.equal((await repository.getInvoice(record.invoice.invoiceId)).invoice.status, 'Unpaid');
  assert.equal((await repository.getOrder(source.poId)).order.status, 'Invoiced');
  assert.equal((await pool.query('SELECT COUNT(*) AS total FROM Payment WHERE InvoiceID = ?', [record.invoice.invoiceId]))[0].total, 0n);
});

test('the installed MS3 trigger independently rejects a mismatched direct Payment insert', async () => {
  await assert.rejects(pool.query("INSERT INTO Payment (InvoiceID, PaymentDate, Amount, PaymentMethod) VALUES (12, '2026-11-30', 5500, 'Bank Transfer')"),
    error => error.sqlState === '45000' && error.sqlMessage === 'Payment blocked: three-way match failed');
});

test('dashboard summaries and recent activity follow each role without exposing other employees or financial details', async () => {
  const hidden = await repository.createRequest(2, { justification: 'Private request from another employee', items: [{ productId: 3, quantity: 1, estimatedUnitPrice: '40.00' }] });
  const employee = await request('/dashboard', { role: 'Employee' }); assert.equal(employee.status, 200);
  assert.equal(employee.body.requestScope, 'own'); assert(!Object.hasOwn(employee.body.counts, 'mismatchedInvoices'));
  assert(employee.body.activity.every(row => row.kind === 'request' && row.recordId !== hidden.requestId));
  const manager = await request('/dashboard', { role: 'Manager' }); assert.equal(manager.body.requestScope, 'all');
  assert(manager.body.counts.pendingApprovals > employee.body.counts.pendingApprovals);
  const receiving = await request('/dashboard', { role: 'Receiving' }); assert(Object.hasOwn(receiving.body.counts, 'openOrders'));
  assert(!Object.hasOwn(receiving.body.counts, 'mismatchedInvoices'));
  const finance = await request('/dashboard'); assert(finance.body.counts.mismatchedInvoices >= 2);
  const admin = await request('/dashboard', { role: 'Admin' }); assert(admin.body.activity.every(row => !['invoice', 'payment'].includes(row.kind)));
  assert.equal((await request('/dashboard', { role: null })).status, 401);
});
