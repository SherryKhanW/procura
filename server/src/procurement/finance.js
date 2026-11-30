import { ProcurementError } from './validation.js';

// Every invoice query uses alias i. Check the full PO, including missing/foreign lines.
export const invoiceMatchesSql = `EXISTS (
  SELECT 1 FROM Purchase_Order_Item AS expected WHERE expected.POID = i.POID
) AND NOT EXISTS (
  SELECT 1 FROM Purchase_Order_Item AS expected
  LEFT JOIN Invoice_Item AS billed ON billed.POItemID = expected.POItemID AND billed.InvoiceID = i.InvoiceID
  WHERE expected.POID = i.POID AND (
    billed.InvoiceItemID IS NULL OR expected.QuantityOrdered <= 0 OR billed.UnitPrice <= 0
    OR expected.QuantityOrdered <> billed.QuantityInvoiced
    OR expected.UnitPrice <> billed.UnitPrice
    OR expected.QuantityOrdered <> COALESCE((
      SELECT SUM(receipt.QuantityReceived) FROM Delivery_Item AS receipt WHERE receipt.POItemID = expected.POItemID
    ), 0)
  )
) AND NOT EXISTS (
  SELECT 1 FROM Invoice_Item AS extra JOIN Purchase_Order_Item AS other ON other.POItemID = extra.POItemID
  WHERE extra.InvoiceID = i.InvoiceID AND other.POID <> i.POID
)`;

// Keep financial comparisons exact; DECIMAL values arrive from MariaDB as strings.
export function cents(value) {
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(String(value));
  if (!match) throw new Error('Invalid monetary value.');
  const absolute = BigInt(match[2]) * 100n + BigInt((match[3] || '').padEnd(2, '0'));
  return match[1] ? -absolute : absolute;
}
const decimal = value => {
  const absolute = value < 0n ? -value : value;
  return `${value < 0n ? '-' : ''}${absolute / 100n}.${String(absolute % 100n).padStart(2, '0')}`;
};
const count = value => Number(value);
const price = value => decimal(cents(value));
const triggerMessages = new Set([
  'Cannot pay a nonexistent invoice', 'Payment blocked: three-way match failed',
  'Payment amount must equal invoice total',
]);
export function financeError(error) {
  if (error instanceof ProcurementError) return error;
  if (error.sqlState === '45000' && triggerMessages.has(error.sqlMessage)) return new ProcurementError(400, error.sqlMessage);
  if (error.code === 'ER_DUP_ENTRY') return new ProcurementError(409, 'An invoice or payment already exists for this record. Refresh and try again.');
  if (error.code === 'ER_NO_REFERENCED_ROW_2') return new ProcurementError(400, 'A selected record no longer exists. Refresh and try again.');
  if (['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT'].includes(error.code)) return new ProcurementError(409, 'Another change is in progress. Refresh and try again.');
  return error;
}

async function transaction(pool, action) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const result = await action(connection);
    await connection.commit();
    return result;
  } catch (error) {
    try { await connection.rollback(); } catch { /* Preserve the original failure. */ }
    throw financeError(error);
  } finally { connection.release(); }
}

async function orderLines(database, poId, lock = false) {
  const suffix = lock ? ' FOR UPDATE' : '';
  const items = await database.query(`SELECT poi.POItemID AS poItemId, p.ProductName AS productName,
    poi.QuantityOrdered AS quantityOrdered, poi.UnitPrice AS unitPrice
    FROM Purchase_Order_Item AS poi JOIN Product AS p ON p.ProductID = poi.ProductID
    WHERE poi.POID = ? ORDER BY poi.POItemID${suffix}`, [poId]);
  // Locking reads see current receipts even if this transaction previously made a snapshot read.
  const receipts = await database.query(`SELECT di.POItemID AS poItemId, di.QuantityReceived AS quantityReceived
    FROM Delivery_Item AS di JOIN Purchase_Order_Item AS poi ON poi.POItemID = di.POItemID
    WHERE poi.POID = ? ORDER BY di.POItemID, di.DeliveryItemID${suffix}`, [poId]);
  const received = new Map();
  for (const row of receipts) received.set(count(row.poItemId), (received.get(count(row.poItemId)) ?? 0) + count(row.quantityReceived));
  return items.map(row => ({ ...row, poItemId: count(row.poItemId), quantityOrdered: count(row.quantityOrdered),
    unitPrice: price(row.unitPrice), quantityReceived: received.get(count(row.poItemId)) ?? 0 }));
}

async function invoiceDetail(database, invoiceId, lock = false) {
  const suffix = lock ? ' FOR UPDATE' : '';
  const headers = await database.query(`SELECT i.InvoiceID AS invoiceId, i.POID AS poId, i.InvoiceNumber AS invoiceNumber,
    DATE_FORMAT(i.InvoiceDate, '%Y-%m-%d') AS invoiceDate, DATE_FORMAT(i.DueDate, '%Y-%m-%d') AS dueDate,
    i.Status AS status, v.VendorName AS vendorName
    FROM Invoice AS i JOIN Purchase_Order AS po ON po.POID = i.POID JOIN Vendor AS v ON v.VendorID = po.VendorID
    WHERE i.InvoiceID = ?${suffix}`, [invoiceId]);
  if (!headers.length) throw new ProcurementError(404, 'Invoice not found.');
  const invoice = { ...headers[0], invoiceId: count(headers[0].invoiceId), poId: count(headers[0].poId) };
  const expected = await orderLines(database, invoice.poId, lock);
  const billed = await database.query(`SELECT ii.InvoiceItemID AS invoiceItemId, ii.POItemID AS poItemId,
    ii.QuantityInvoiced AS quantityInvoiced, ii.UnitPrice AS unitPrice, p.ProductName AS productName
    FROM Invoice_Item AS ii JOIN Purchase_Order_Item AS poi ON poi.POItemID = ii.POItemID
    JOIN Product AS p ON p.ProductID = poi.ProductID WHERE ii.InvoiceID = ? ORDER BY ii.POItemID${suffix}`, [invoiceId]);
  const byId = new Map(billed.map(row => [count(row.poItemId), row]));
  const items = expected.map(item => {
    const line = byId.get(item.poItemId);
    const quantityInvoiced = line ? count(line.quantityInvoiced) : null;
    const unitPrice = line ? price(line.unitPrice) : null;
    const matches = Boolean(line && item.quantityOrdered > 0 && item.quantityOrdered === item.quantityReceived
      && item.quantityOrdered === quantityInvoiced && cents(unitPrice) > 0n && cents(item.unitPrice) === cents(unitPrice));
    return { ...item, invoiceItemId: line ? count(line.invoiceItemId) : null, poUnitPrice: item.unitPrice,
      quantityInvoiced, unitPrice, matches, reason: !line ? 'Missing invoice line' : matches ? '' : 'Quantity or unit price differs' };
  });
  const expectedIds = new Set(expected.map(row => row.poItemId));
  for (const row of billed) if (!expectedIds.has(count(row.poItemId))) items.push({
    ...row, invoiceItemId: count(row.invoiceItemId), poItemId: count(row.poItemId), quantityOrdered: null,
    quantityReceived: null, quantityInvoiced: count(row.quantityInvoiced), unitPrice: price(row.unitPrice), poUnitPrice: null,
    matches: false, reason: 'Invoice item belongs to another order',
  });
  const totalCents = billed.reduce((sum, row) => sum + BigInt(row.quantityInvoiced) * cents(row.unitPrice), 0n);
  const matches = expected.length > 0 && items.every(item => item.matches);
  const payments = await database.query(`SELECT PaymentID AS paymentId FROM Payment WHERE InvoiceID = ?${suffix}`, [invoiceId]);
  return { invoice, items, total: decimal(totalCents), matches, matchStatus: matches ? 'Match' : 'Mismatch',
    canPay: invoice.status === 'Unpaid' && !payments.length && matches && totalCents > 0n,
    paymentId: payments.length ? count(payments[0].paymentId) : null };
}

export function createFinanceRepository(pool) {
  async function invoices({ search = '', status = null, match = null, payable = false } = {}) {
    const conditions = []; const values = [];
    if (search) {
      conditions.push("LOCATE(LOWER(?), LOWER(CONCAT(invoiceId, ' ', invoiceNumber, ' ', poId, ' ', vendorName, ' ', status))) > 0");
      values.push(search);
    }
    if (status) { conditions.push('status = ?'); values.push(status); }
    if (match) { conditions.push('matchStatus = ?'); values.push(match); }
    if (payable) conditions.push("status = 'Unpaid' AND matchStatus = 'Match' AND paymentId IS NULL AND total > 0");
    const rows = await pool.query(`SELECT * FROM (
      SELECT i.InvoiceID AS invoiceId, i.POID AS poId, i.InvoiceNumber AS invoiceNumber,
        DATE_FORMAT(i.InvoiceDate, '%Y-%m-%d') AS invoiceDate, DATE_FORMAT(i.DueDate, '%Y-%m-%d') AS dueDate,
        i.Status AS status, v.VendorName AS vendorName, payment.PaymentID AS paymentId,
        COALESCE((SELECT SUM(line.QuantityInvoiced * line.UnitPrice) FROM Invoice_Item AS line WHERE line.InvoiceID = i.InvoiceID), 0) AS total,
        CASE WHEN ${invoiceMatchesSql} THEN 'Match' ELSE 'Mismatch' END AS matchStatus
      FROM Invoice AS i JOIN Purchase_Order AS po ON po.POID = i.POID JOIN Vendor AS v ON v.VendorID = po.VendorID
      LEFT JOIN Payment AS payment ON payment.InvoiceID = i.InvoiceID
    ) AS invoice_list ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''}
    ORDER BY ${payable ? 'dueDate ASC' : 'invoiceDate DESC, invoiceId DESC'}`, values);
    return rows.map(row => ({ ...row, invoiceId: count(row.invoiceId), poId: count(row.poId), total: price(row.total),
      paymentId: row.paymentId === null ? null : count(row.paymentId),
      canPay: row.status === 'Unpaid' && row.paymentId === null && row.matchStatus === 'Match' && cents(row.total) > 0n }));
  }

  async function payments(paymentId = null) {
    const rows = await pool.query(`SELECT payment.PaymentID AS paymentId, payment.InvoiceID AS invoiceId,
      DATE_FORMAT(payment.PaymentDate, '%Y-%m-%d') AS paymentDate, payment.Amount AS amount,
      payment.PaymentMethod AS paymentMethod, i.InvoiceNumber AS invoiceNumber, v.VendorName AS vendorName
      FROM Payment AS payment JOIN Invoice AS i ON i.InvoiceID = payment.InvoiceID
      JOIN Purchase_Order AS po ON po.POID = i.POID JOIN Vendor AS v ON v.VendorID = po.VendorID
      ${paymentId === null ? '' : 'WHERE payment.PaymentID = ?'}
      ORDER BY payment.PaymentDate DESC, payment.PaymentID DESC`, paymentId === null ? [] : [paymentId]);
    return rows.map(row => ({ ...row, paymentId: count(row.paymentId), invoiceId: count(row.invoiceId), amount: price(row.amount) }));
  }

  return {
    listInvoices: filters => invoices(filters),
    listPayableInvoices: () => invoices({ payable: true }),
    getInvoice: invoiceId => invoiceDetail(pool, invoiceId),
    listPayments: () => payments(),
    async getPayment(paymentId) {
      const rows = await payments(paymentId);
      if (!rows.length) throw new ProcurementError(404, 'Payment not found.');
      return rows[0];
    },
    async listInvoiceableOrders() {
      const rows = await pool.query(`SELECT po.POID AS poId, DATE_FORMAT(po.OrderDate, '%Y-%m-%d') AS orderDate,
        po.Status AS status, v.VendorName AS vendorName FROM Purchase_Order AS po JOIN Vendor AS v ON v.VendorID = po.VendorID
        WHERE po.Status = 'Received' AND NOT EXISTS (SELECT 1 FROM Invoice AS i WHERE i.POID = po.POID)
        ORDER BY po.OrderDate DESC, po.POID DESC`);
      return rows.map(row => ({ ...row, poId: count(row.poId) }));
    },
    async getInvoiceDraft(poId) {
      const rows = await pool.query(`SELECT po.POID AS poId, v.VendorName AS vendorName,
        DATE_FORMAT(po.OrderDate, '%Y-%m-%d') AS orderDate FROM Purchase_Order AS po JOIN Vendor AS v ON v.VendorID = po.VendorID
        WHERE po.POID = ? AND po.Status = 'Received' AND NOT EXISTS (SELECT 1 FROM Invoice AS i WHERE i.POID = po.POID)`, [poId]);
      if (!rows.length) throw new ProcurementError(404, 'Purchase order is not eligible for invoicing.');
      return { order: { ...rows[0], poId: count(rows[0].poId) }, items: await orderLines(pool, poId) };
    },
    async createInvoice(input) {
      const invoiceId = await transaction(pool, async connection => {
        const orders = await connection.query('SELECT Status FROM Purchase_Order WHERE POID = ? FOR UPDATE', [input.poId]);
        if (!orders.length) throw new ProcurementError(404, 'Purchase order not found.');
        const existing = await connection.query('SELECT InvoiceID FROM Invoice WHERE POID = ? FOR UPDATE', [input.poId]);
        if (existing.length) throw new ProcurementError(409, 'This purchase order already has an invoice.');
        if (orders[0].Status !== 'Received') throw new ProcurementError(409, 'Purchase order must be fully received before invoicing.');
        const items = await orderLines(connection, input.poId, true);
        if (!items.length || items.some(item => item.quantityReceived !== item.quantityOrdered)) {
          throw new ProcurementError(409, 'Purchase order items must be fully received.');
        }
        const submitted = new Map(input.items.map(item => [item.poItemId, item]));
        if (submitted.size !== input.items.length || submitted.size !== items.length || items.some(item => !submitted.has(item.poItemId))) {
          throw new ProcurementError(400, 'Invoice items must include every purchase-order item exactly once.');
        }
        const header = await connection.query(`INSERT INTO Invoice (POID, InvoiceNumber, InvoiceDate, DueDate, Status)
          VALUES (?, ?, ?, ?, 'Unpaid')`, [input.poId, input.invoiceNumber, input.invoiceDate, input.dueDate]);
        const id = count(header.insertId);
        for (const item of input.items) await connection.query(`INSERT INTO Invoice_Item (InvoiceID, POItemID, QuantityInvoiced, UnitPrice)
          VALUES (?, ?, ?, ?)`, [id, item.poItemId, item.quantityInvoiced, item.unitPrice]);
        await connection.query("UPDATE Purchase_Order SET Status = 'Invoiced' WHERE POID = ?", [input.poId]);
        return id;
      });
      return invoiceDetail(pool, invoiceId);
    },
    async createPayment(input) {
      // POID cannot change through the app. Resolve it before the transaction, then use
      // the same PO -> invoice -> item lock order as receiving and invoice creation.
      const found = await pool.query('SELECT POID AS poId FROM Invoice WHERE InvoiceID = ?', [input.invoiceId]);
      if (!found.length) throw new ProcurementError(404, 'Invoice not found.');
      const paymentId = await transaction(pool, async connection => {
        await connection.query('SELECT POID FROM Purchase_Order WHERE POID = ? FOR UPDATE', [found[0].poId]);
        const detail = await invoiceDetail(connection, input.invoiceId, true);
        if (detail.invoice.status !== 'Unpaid' || detail.paymentId !== null) throw new ProcurementError(409, 'This invoice has already been paid or is no longer unpaid.');
        if (!detail.matches) throw new ProcurementError(400, 'Payment blocked: three-way match failed. Review the invoice comparison.');
        if (cents(input.amount) !== cents(detail.total) || cents(input.amount) <= 0n) throw new ProcurementError(400, 'Payment amount must equal invoice total.');
        // The existing BEFORE INSERT trigger still runs; never disable or replace it.
        const saved = await connection.query(`INSERT INTO Payment (InvoiceID, PaymentDate, Amount, PaymentMethod)
          VALUES (?, ?, ?, ?)`, [input.invoiceId, input.paymentDate, input.amount, input.paymentMethod]);
        await connection.query("UPDATE Invoice SET Status = 'Paid' WHERE InvoiceID = ?", [input.invoiceId]);
        await connection.query("UPDATE Purchase_Order SET Status = 'Closed' WHERE POID = ?", [detail.invoice.poId]);
        return count(saved.insertId);
      });
      return (await payments(paymentId))[0];
    },
  };
}
