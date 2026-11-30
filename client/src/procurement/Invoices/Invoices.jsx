import React, { useEffect, useState } from 'react';
import { api } from '../../api.js';
import { useAdminData } from '../../admin/shared.jsx';
import { money, Status } from '../shared.jsx';

const today = () => new Date().toISOString().slice(0, 10);
const shown = value => value === null ? '—' : value;

function InvoiceForm({ onBack, onCreated, onExpired }) {
  const orders = useAdminData('/invoices/eligible-orders', onExpired);
  const [poId, setPoId] = useState('');
  const [draft, setDraft] = useState(null);
  const [items, setItems] = useState([]);
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [invoiceDate, setInvoiceDate] = useState(today);
  const [dueDate, setDueDate] = useState(today);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    setDraft(null); setItems([]); setError('');
    if (!poId) { setLoading(false); return undefined; }
    const controller = new AbortController(); setLoading(true);
    api(`/invoices/eligible-orders/${poId}`, { signal: controller.signal }).then(data => {
      if (controller.signal.aborted) return;
      setDraft(data);
      setItems(data.items.map(item => ({ ...item, quantityInvoiced: String(item.quantityOrdered) })));
    }).catch(failure => {
      if (failure.name === 'AbortError' || controller.signal.aborted) return;
      if (failure.status === 401) onExpired(); else setError(failure.message);
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [poId, onExpired]);
  function update(id, field, value) { setItems(current => current.map(item => item.poItemId === id ? { ...item, [field]: value } : item)); }
  async function submit(event) {
    event.preventDefault(); if (busy || loading || !draft) return;
    setBusy(true); setError('');
    try {
      const saved = await api('/invoices', { method: 'POST', body: {
        poId: Number(poId), invoiceNumber, invoiceDate, dueDate,
        items: items.map(item => ({ poItemId: item.poItemId, quantityInvoiced: Number(item.quantityInvoiced), unitPrice: item.unitPrice })),
      } });
      onCreated(saved.invoice.invoiceId);
    } catch (failure) { if (failure.status === 401) onExpired(); else setError(failure.message); }
    finally { setBusy(false); }
  }
  return <section className="panel"><button disabled={busy} onClick={onBack}>Back</button><h2>Create invoice</h2>
    <form onSubmit={submit}>
      <label htmlFor="invoice-po">Received purchase order</label><select id="invoice-po" required disabled={busy} value={poId} onChange={event => setPoId(event.target.value)}>
        <option value="">Choose purchase order</option>{(orders.data?.orders ?? []).map(order => <option key={order.poId} value={order.poId}>PO #{order.poId} — {order.vendorName}</option>)}
      </select>
      {orders.error && <p className="error" role="alert">{orders.error}</p>}
      {(orders.loading || loading) && <p role="status">Loading purchase order…</p>}
      {!orders.loading && orders.data && !orders.data.orders.length && <p className="form-help">No fully received orders are waiting for an invoice.</p>}
      <label htmlFor="invoice-number">Invoice number</label><input id="invoice-number" required maxLength={100} disabled={busy} value={invoiceNumber} onChange={event => setInvoiceNumber(event.target.value)} />
      <div className="form-grid"><div><label htmlFor="invoice-date">Invoice date</label><input id="invoice-date" type="date" required disabled={busy} value={invoiceDate} onChange={event => setInvoiceDate(event.target.value)} /></div>
        <div><label htmlFor="invoice-due-date">Due date</label><input id="invoice-due-date" type="date" min={invoiceDate} required disabled={busy} value={dueDate} onChange={event => setDueDate(event.target.value)} /></div></div>
      {draft && <><h3>Vendor invoice items</h3><div className="table-scroll"><table><thead><tr><th>Product</th><th>Ordered</th><th>Received</th><th>Invoiced quantity</th><th>Invoice unit price</th><th>Line total</th></tr></thead>
        <tbody>{items.map(item => <tr key={item.poItemId}><td>{item.productName}</td><td>{item.quantityOrdered}</td><td>{item.quantityReceived}</td>
          <td><input aria-label={`${item.productName} invoiced quantity`} type="number" min={1} max={1000000} step={1} required disabled={busy} value={item.quantityInvoiced} onChange={event => update(item.poItemId, 'quantityInvoiced', event.target.value)} /></td>
          <td><input aria-label={`${item.productName} invoice unit price`} inputMode="decimal" required disabled={busy} value={item.unitPrice} onChange={event => update(item.poItemId, 'unitPrice', event.target.value)} /></td>
          <td>{money(Number(item.quantityInvoiced) * Number(item.unitPrice) || 0)}</td></tr>)}</tbody></table></div>
        <p className="total-line">Invoice total: {money(items.reduce((sum, item) => sum + (Number(item.quantityInvoiced) * Number(item.unitPrice) || 0), 0))}</p>
        <p className="form-help">Enter the vendor's actual quantities and prices. Differences remain visible as mismatches and block payment.</p></>}
      {error && <p className="error" role="alert">{error}</p>}
      <button className="primary" disabled={busy || loading || !draft || !items.length || !invoiceNumber.trim()} type="submit">{busy ? 'Creating invoice…' : 'Create invoice'}</button>
    </form>
  </section>;
}

function InvoiceDetail({ invoiceId, onBack, onPay, onExpired }) {
  const detail = useAdminData(`/invoices/${invoiceId}`, onExpired); const data = detail.data;
  return <section className="panel"><div className="panel-heading"><button onClick={onBack}>Back</button><button onClick={detail.reload}>Refresh</button></div>
    {detail.loading && <p role="status">Loading invoice…</p>}{detail.error && <p className="error" role="alert">{detail.error}</p>}
    {data && <><h2>Invoice {data.invoice.invoiceNumber}</h2><p>PO #{data.invoice.poId} · {data.invoice.vendorName} · Invoice date {data.invoice.invoiceDate} · Due {data.invoice.dueDate} · <Status value={data.invoice.status} /></p>
      <div className="table-scroll"><table><thead><tr><th>Product</th><th>Ordered</th><th>Received</th><th>Invoiced</th><th>PO unit price</th><th>Invoice unit price</th><th>Match</th><th>Line total</th></tr></thead>
        <tbody>{data.items.map(item => <tr key={item.poItemId}><td>{item.productName}</td><td>{shown(item.quantityOrdered)}</td><td>{shown(item.quantityReceived)}</td><td>{shown(item.quantityInvoiced)}</td>
          <td>{item.poUnitPrice === null ? '—' : money(item.poUnitPrice)}</td><td>{item.unitPrice === null ? '—' : money(item.unitPrice)}</td>
          <td><Status value={item.matches ? 'Match' : 'Mismatch'} />{item.reason && <small>{item.reason}</small>}</td>
          <td>{item.unitPrice === null ? '—' : money(Number(item.quantityInvoiced) * Number(item.unitPrice))}</td></tr>)}</tbody></table></div>
      <p className="total-line">Invoice total: {money(data.total)}</p><p>Overall three-way match: <Status value={data.matchStatus} /></p>
      <button className="primary" disabled={!data.canPay || detail.loading} onClick={() => onPay(data.invoice.invoiceId)}>Record payment</button>
      {!data.matches && <p className="form-help">Payment is blocked until all ordered, received and invoiced quantities and unit prices match.</p>}
      {data.invoice.status === 'Paid' && <p className="form-help">This invoice has already been paid.</p>}
    </>}
  </section>;
}

function PaymentsPanel({ initialInvoiceId = '', onBack, onRecorded, onMismatches, onExpired }) {
  const payable = useAdminData('/payments/payable-invoices', onExpired);
  const payments = useAdminData('/payments', onExpired);
  const [invoiceId, setInvoiceId] = useState(String(initialInvoiceId));
  const [paymentDate, setPaymentDate] = useState(today);
  const [amount, setAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('');
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const invoices = payable.data?.invoices ?? [];
  const selected = invoices.find(invoice => String(invoice.invoiceId) === invoiceId);
  useEffect(() => { setAmount(selected?.total ?? ''); }, [invoiceId, selected?.total]);
  async function submit(event) {
    event.preventDefault(); if (busy || !selected) return;
    setBusy(true); setError('');
    try {
      await api('/payments', { method: 'POST', body: { invoiceId: Number(invoiceId), paymentDate, amount, paymentMethod } });
      onRecorded();
    } catch (failure) {
      if (failure.status === 401) onExpired();
      else { setError(failure.message); payable.reload(); }
    } finally { setBusy(false); }
  }
  return <section className="panel"><div className="panel-heading"><button disabled={busy} onClick={onBack}>Back</button><button disabled={busy} onClick={() => { payable.reload(); payments.reload(); }}>Refresh</button></div>
    <h2>Payments</h2><p>Only unpaid invoices that pass the full three-way match can be paid.</p><button onClick={onMismatches}>Review mismatched invoices</button>
    {payable.loading && <p role="status">Loading eligible invoices…</p>}{payable.error && <p className="error" role="alert">{payable.error}</p>}
    {!payable.loading && !payable.error && payable.data && !invoices.length && <p className="form-help">No eligible invoices. Review mismatches or create an invoice for a received order.</p>}
    <form onSubmit={submit}>
      <label htmlFor="payment-invoice">Unpaid matched invoice</label><select id="payment-invoice" required disabled={busy || payable.loading} value={invoiceId} onChange={event => { setInvoiceId(event.target.value); setError(''); }}>
        <option value="">Choose invoice</option>{invoices.map(invoice => <option key={invoice.invoiceId} value={invoice.invoiceId}>{invoice.invoiceNumber} — {invoice.vendorName} ({money(invoice.total)})</option>)}
      </select>
      <div className="form-grid"><div><label htmlFor="payment-date">Payment date</label><input id="payment-date" type="date" required disabled={busy} value={paymentDate} onChange={event => setPaymentDate(event.target.value)} /></div>
        <div><label htmlFor="payment-amount">Amount</label><input id="payment-amount" inputMode="decimal" required disabled={busy} value={amount} onChange={event => setAmount(event.target.value)} /></div></div>
      <label htmlFor="payment-method">Payment method</label><input id="payment-method" required maxLength={50} disabled={busy} value={paymentMethod} onChange={event => setPaymentMethod(event.target.value)} />
      {error && <p className="error" role="alert">{error}</p>}
      <button className="primary" type="submit" disabled={busy || payable.loading || Boolean(payable.error) || !selected || !amount || !paymentMethod.trim()}>{busy ? 'Recording payment…' : 'Record payment'}</button>
    </form>
    <h3>Payment history</h3>{payments.loading && <p role="status">Loading payments…</p>}{payments.error && <p className="error" role="alert">{payments.error}</p>}
    {payments.data && <div className="table-scroll"><table><thead><tr><th>Invoice</th><th>Vendor</th><th>Date</th><th>Amount</th><th>Method</th></tr></thead>
      <tbody>{payments.data.payments.map(payment => <tr key={payment.paymentId}><td>{payment.invoiceNumber}</td><td>{payment.vendorName}</td><td>{payment.paymentDate}</td><td>{money(payment.amount)}</td><td>{payment.paymentMethod}</td></tr>)}</tbody></table>
      {!payments.data.payments.length && <p className="empty-state">No payments recorded.</p>}</div>}
  </section>;
}

export function Invoices({ onExpired, initialFilters = {} }) {
  const [view, setView] = useState({ name: 'list' });
  const [search, setSearch] = useState(''); const [appliedSearch, setAppliedSearch] = useState('');
  const [status, setStatus] = useState(initialFilters.status ?? ''); const [match, setMatch] = useState(initialFilters.match ?? '');
  const params = new URLSearchParams(Object.entries({ search: appliedSearch, status, match }).filter(([, value]) => value));
  const list = useAdminData(`/invoices?${params}`, onExpired);
  function showList() { list.reload(); setView({ name: 'list' }); }
  if (view.name === 'new') return <InvoiceForm onBack={showList} onCreated={invoiceId => { list.reload(); setView({ name: 'detail', invoiceId }); }} onExpired={onExpired} />;
  if (view.name === 'detail') return <InvoiceDetail invoiceId={view.invoiceId} onBack={showList} onPay={invoiceId => setView({ name: 'payments', invoiceId })} onExpired={onExpired} />;
  if (view.name === 'payments') return <PaymentsPanel initialInvoiceId={view.invoiceId} onBack={showList} onRecorded={showList} onMismatches={() => { setStatus('Unpaid'); setMatch('Mismatch'); showList(); }} onExpired={onExpired} />;
  return <section className="panel"><div className="panel-heading"><h2>Invoices & payments</h2><div className="row-actions"><button onClick={() => setView({ name: 'payments' })}>Payments</button><button className="primary" onClick={() => setView({ name: 'new' })}>Create invoice</button></div></div>
    <form className="filters" onSubmit={event => { event.preventDefault(); setAppliedSearch(search.trim()); }}>
      <div><label htmlFor="invoice-search">Search invoices</label><input id="invoice-search" placeholder="Invoice, PO, vendor or status" maxLength={100} value={search} onChange={event => setSearch(event.target.value)} /></div>
      <div><label htmlFor="invoice-status">Payment status</label><select id="invoice-status" value={status} onChange={event => setStatus(event.target.value)}><option value="">All statuses</option><option>Unpaid</option><option>Paid</option></select></div>
      <div><label htmlFor="invoice-match">Three-way match</label><select id="invoice-match" value={match} onChange={event => setMatch(event.target.value)}><option value="">All results</option><option>Match</option><option>Mismatch</option></select></div>
      <button type="submit">Search</button><button type="button" onClick={() => { setSearch(''); setAppliedSearch(''); setStatus(''); setMatch(''); list.reload(); }}>Reset / refresh</button>
    </form>
    {list.loading && <p role="status">Loading invoices…</p>}{list.error && <p className="error" role="alert">{list.error}</p>}
    {list.data && <><p className="result-count">{list.data.invoices.length} invoices found</p><div className="table-scroll"><table><thead><tr><th></th><th>Invoice</th><th>PO</th><th>Vendor</th><th>Invoice date</th><th>Due</th><th>Total</th><th>Status</th><th>Match</th></tr></thead>
      <tbody>{list.data.invoices.map(invoice => <tr key={invoice.invoiceId}><td><button onClick={() => setView({ name: 'detail', invoiceId: invoice.invoiceId })}>View</button></td><td>{invoice.invoiceNumber}</td><td>#{invoice.poId}</td><td>{invoice.vendorName}</td><td>{invoice.invoiceDate}</td><td>{invoice.dueDate}</td><td>{money(invoice.total)}</td><td><Status value={invoice.status} /></td><td><Status value={invoice.matchStatus} /></td></tr>)}</tbody></table>
      {!list.data.invoices.length && <p className="empty-state">No invoices match these filters.</p>}</div></>}
  </section>;
}
