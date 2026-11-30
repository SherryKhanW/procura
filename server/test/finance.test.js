import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { cents, financeError } from '../src/procurement/finance.js';
import { invoiceFilters, invoiceInput, paymentInput, ProcurementError } from '../src/procurement/validation.js';

const input = { poId: 13, invoiceNumber: 'TEST-13', invoiceDate: '2026-11-30', dueDate: '2026-12-02',
  items: [{ poItemId: 13, quantityInvoiced: 4, unitPrice: '40.00' }] };

test('financial validation accepts actual invoice values and rejects duplicate, invalid and missing lines', () => {
  assert.deepEqual(invoiceInput(input), input);
  for (const body of [{ ...input, items: [] }, { ...input, items: [input.items[0], input.items[0]] },
    { ...input, items: [null] }, { ...input, dueDate: '2026-11-01' }, { ...input, invoiceDate: '2026-02-30' },
    { ...input, items: [{ ...input.items[0], quantityInvoiced: 0 }] },
    { ...input, items: [{ ...input.items[0], unitPrice: '40.001' }] }]) assert.throws(() => invoiceInput(body), ProcurementError);
  assert.deepEqual(invoiceFilters({ status: 'Unpaid', match: 'Mismatch', search: '  Test  ' }), { status: 'Unpaid', match: 'Mismatch', search: 'Test' });
  for (const query of [{ status: 'Unknown' }, { match: 'Unknown' }]) assert.throws(() => invoiceFilters(query), ProcurementError);
  assert.throws(() => paymentInput({ invoiceId: 1, paymentDate: '2026-11-30', amount: '0', paymentMethod: 'Cash' }), ProcurementError);
});

test('payment comparisons preserve cents beyond JavaScript floating-point integer precision', () => {
  assert.equal(cents('9999999999.99') * 1000000n, 999999999999000000n);
  assert.equal(cents('0.10') + cents('0.20'), cents('0.30'));
  assert.notEqual(cents('159.99'), cents('160.00'));
  assert.equal(cents('-1.23'), -123n);
  assert.throws(() => cents('1.234'), /Invalid monetary/);
});

test('all installed payment-trigger business messages become validation errors while unrelated SQL remains private', () => {
  for (const message of ['Cannot pay a nonexistent invoice', 'Payment blocked: three-way match failed', 'Payment amount must equal invoice total']) {
    const mapped = financeError({ sqlState: '45000', sqlMessage: message });
    assert.equal(mapped.status, 400); assert.equal(mapped.message, message);
  }
  assert.equal(financeError({ code: 'ER_DUP_ENTRY' }).status, 409);
  assert.equal(financeError({ code: 'ER_LOCK_DEADLOCK' }).status, 409);
  const unexpected = new Error('private driver failure'); assert.equal(financeError(unexpected), unexpected);
});

async function fixture(t, role = 'Finance', failure = null) {
  const calls = [];
  const operation = name => async (...args) => { calls.push({ name, args }); if (failure) throw failure;
    if (['listInvoices', 'listInvoiceableOrders', 'listPayments', 'listPayableInvoices'].includes(name)) return [];
    return { ok: true };
  };
  const repository = { async findSession() { return { employeeId: 2, loginId: 2, firstName: 'Test', lastName: 'Employee', email: 'test@procura.co', role, departmentId: 2, departmentName: 'Finance' }; },
    ...Object.fromEntries(['listInvoices', 'listInvoiceableOrders', 'getInvoiceDraft', 'getInvoice', 'createInvoice', 'listPayments', 'listPayableInvoices', 'getPayment', 'createPayment', 'getDashboard'].map(name => [name, operation(name)])) };
  const server = createApp({ repository, config: { production: false, origin: 'http://127.0.0.1:5173', proxyHops: 0 } }).listen(0, '127.0.0.1');
  await once(server, 'listening'); t.after(() => new Promise(resolve => server.close(resolve)));
  async function request(path, { method = 'GET', body, authenticated = true, csrf = true } = {}) {
    return fetch(`http://127.0.0.1:${server.address().port}/api${path}`, { method,
      headers: { ...(authenticated ? { Cookie: `procura_session=${'b'.repeat(64)}` } : {}),
        ...(csrf ? { 'X-Procura-Request': '1' } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}) });
  }
  return { calls, request };
}

test('the actual invoice and payment routes enforce Finance-only access before repository operations', async t => {
  const paths = ['/invoices', '/invoices/1', '/invoices/eligible-orders', '/invoices/eligible-orders/1', '/payments', '/payments/1', '/payments/payable-invoices'];
  for (const role of ['Employee', 'Manager', 'Purchasing', 'Receiving', 'Admin']) {
    const f = await fixture(t, role);
    for (const path of paths) assert.equal((await f.request(path)).status, 403, `${role} ${path}`);
    for (const path of ['/invoices', '/payments']) assert.equal((await f.request(path, { method: 'POST', body: {} })).status, 403);
    assert.deepEqual(f.calls, []);
  }
  const finance = await fixture(t);
  for (const path of paths) {
    assert.equal((await finance.request(path, { authenticated: false })).status, 401);
    assert.equal((await finance.request(path)).status, 200);
  }
});

test('financial routes validate filters, keep acting identity out of invoice input and enforce CSRF', async t => {
  const f = await fixture(t);
  const search = "%' OR 1=1 --";
  assert.equal((await f.request(`/invoices?status=Unpaid&match=Mismatch&search=${encodeURIComponent(search)}`)).status, 200);
  assert.deepEqual(f.calls[0], { name: 'listInvoices', args: [{ status: 'Unpaid', match: 'Mismatch', search }] });
  const saved = await f.request('/invoices', { method: 'POST', body: { ...input, role: 'Admin', employeeId: 999 } });
  assert.equal(saved.status, 201); assert.deepEqual(f.calls.at(-1), { name: 'createInvoice', args: [input] });
  const count = f.calls.length;
  assert.equal((await f.request('/invoices?match=Unknown')).status, 400);
  assert.equal((await f.request('/invoices', { method: 'POST', body: input, csrf: false })).status, 403);
  assert.equal(f.calls.length, count);
});

test('trigger validation errors reach Finance as HTTP 400 without becoming database outages', async t => {
  const f = await fixture(t, 'Finance', financeError({ sqlState: '45000', sqlMessage: 'Payment blocked: three-way match failed' }));
  const response = await f.request('/payments', { method: 'POST', body: { invoiceId: 1, paymentDate: '2026-11-30', amount: '160.00', paymentMethod: 'Bank Transfer' } });
  assert.equal(response.status, 400); assert.deepEqual(await response.json(), { error: 'Payment blocked: three-way match failed' });
});

test('dashboard requests use the session identity and anonymous callers cannot reach its repository', async t => {
  const f = await fixture(t, 'Employee');
  assert.equal((await f.request('/dashboard', { authenticated: false })).status, 401); assert.equal(f.calls.length, 0);
  assert.equal((await f.request('/dashboard?employeeId=999&role=Admin')).status, 200);
  assert.equal(f.calls[0].args[0].employeeId, 2); assert.equal(f.calls[0].args[0].role, 'Employee');
  assert(!f.calls[0].args[0].permissions.includes('invoices:manage'));
});
