
import React, { useState } from 'react';
import { api } from '../../api.js';
import { useAdminData } from '../../admin/shared.jsx';
import { Status } from '../shared.jsx';

const today = () => new Date().toISOString().slice(0, 10);


function InvoiceForm({ onBack, onCreated, onExpired }) {
  const orders = useAdminData('/invoices/eligible-orders', onExpired);
  const [poId, setPoId] = useState('');
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [invoiceDate, setInvoiceDate] = useState(today);
  const [dueDate, setDueDate] = useState(today);
  const [draft, setDraft] = useState(null);
  const [invoiceItems, setInvoiceItems] = useState([]);
  const [draftLoading, setDraftLoading] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function selectOrder(value) {
    setPoId(value);
    setDraft(null);
    setInvoiceItems([]);
    setError('');

    if (!value) return;

    setDraftLoading(true);
    try {
      const data = await api(`/invoices/eligible-orders/${value}`);
      setDraft(data);
      setInvoiceItems(data.items.map(item => ({
        poItemId: item.poItemId,
        productName: item.productName,
        quantityOrdered: item.quantityOrdered,
        quantityReceived: item.quantityReceived,
        quantityInvoiced: item.quantityOrdered,
        unitPrice: String(item.unitPrice),
      })));
    } catch (failure) {
      if (failure.status === 401) onExpired();
      else setError(failure.message);
    } finally {
      setDraftLoading(false);
    }
  }

  function updateInvoiceItem(index, field, value) {
    setInvoiceItems(current =>
      current.map((item, i) =>
        i === index ? { ...item, [field]: value } : item
      )
    );
  }

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    setError('');
    setBusy(true);

    try {
      const saved = await api('/invoices', {
        method: 'POST',
        body: {
          poId,
          invoiceNumber,
          invoiceDate,
          dueDate,
          items: invoiceItems.map(item => ({
            poItemId: item.poItemId,
            quantityInvoiced: Number(item.quantityInvoiced),
            unitPrice: item.unitPrice,
          })),
        },
      });
      onCreated(saved.invoiceId ?? saved.invoice?.invoiceId);
    } catch (failure) {
      if (failure.status === 401) onExpired();
      else setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel">
      <button type="button" onClick={onBack}>Back</button>
      <h2>Create invoice</h2>

      <form onSubmit={submit}>
        <label htmlFor="invoice-po">Received purchase order</label>
        <select
          id="invoice-po"
          required
          value={poId}
          onChange={event => selectOrder(event.target.value)}
        >
          <option value="">Choose purchase order</option>
          {(orders.data?.orders ?? []).map(order => (
            <option key={order.poId} value={order.poId}>
              PO #{order.poId} — {order.vendorName}
            </option>
          ))}
        </select>

        {orders.error && <p className="error">{orders.error}</p>}
        {draftLoading && <p role="status">Loading purchase order…</p>}

        <label htmlFor="invoice-number">Invoice number</label>
        <input
          id="invoice-number"
          required
          maxLength={100}
          value={invoiceNumber}
          onChange={event => setInvoiceNumber(event.target.value)}
        />

        <label htmlFor="invoice-date">Invoice date</label>
        <input
          id="invoice-date"
          type="date"
          required
          value={invoiceDate}
          onChange={event => setInvoiceDate(event.target.value)}
        />

        <label htmlFor="invoice-due-date">Due date</label>
        <input
          id="invoice-due-date"
          type="date"
          required
          min={invoiceDate}
          value={dueDate}
          onChange={event => setDueDate(event.target.value)}
        />

        {draft && (
          <>
            <h3>Vendor invoice items</h3>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Product</th>
                    <th>Ordered</th>
                    <th>Received</th>
                    <th>Actual invoiced quantity</th>
                    <th>Actual unit price</th>
                  </tr>
                </thead>
                <tbody>
                  {invoiceItems.map((item, index) => (
                    <tr key={item.poItemId}>
                      <td>{item.productName}</td>
                      <td>{item.quantityOrdered}</td>
                      <td>{item.quantityReceived}</td>
                      <td>
                        <input
                          type="number"
                          min="1"
                          max="1000000"
                          step="1"
                          required
                          value={item.quantityInvoiced}
                          onChange={event =>
                            updateInvoiceItem(
                              index,
                              'quantityInvoiced',
                              event.target.value
                            )
                          }
                        />
                      </td>
                      <td>
                        <input
                          type="number"
                          min="0.01"
                          step="0.01"
                          required
                          value={item.unitPrice}
                          onChange={event =>
                            updateInvoiceItem(
                              index,
                              'unitPrice',
                              event.target.value
                            )
                          }
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="form-help">
              Enter the quantities and unit prices shown on the vendor's actual
              invoice. Differences from the purchase order or delivery will
              cause a three-way match mismatch and prevent payment.
            </p>
          </>
        )}

        {error && <p className="error" role="alert">{error}</p>}

        <button
          className="primary"
          type="submit"
          disabled={
            busy ||
            draftLoading ||
            !draft ||
            !invoiceNumber.trim() ||
            invoiceItems.length === 0
          }
        >
          {busy ? 'Creating invoice…' : 'Create invoice'}
        </button>
      </form>
    </section>
  );
}


function InvoiceDetail({ invoiceId, onBack, onExpired }) {
  const detail = useAdminData(`/invoices/${invoiceId}`, onExpired);
  const data = detail.data;

  return (
    <section className="panel">
      <button type="button" onClick={onBack}>Back</button>

      {detail.loading && <p role="status">Loading invoice…</p>}
      {detail.error && <p className="error">{detail.error}</p>}

      {data && (
        <>
          <h2>Invoice #{data.invoice?.invoiceId ?? invoiceId}</h2>

          {data.invoice && (
            <>
              <p>
                Invoice number: {data.invoice.invoiceNumber}
              </p>
              <p>
                Purchase order: #{data.invoice.poId}
              </p>
              <p>
                Vendor: {data.invoice.vendorName}
              </p>
              <p>
                Invoice date: {data.invoice.invoiceDate}
              </p>
              <p>
                Due date: {data.invoice.dueDate}
              </p>
              <p>
                Status: <Status value={data.invoice.status} />
              </p>
            </>
          )}


<div className="table-scroll">
  <table>
    <thead>
      <tr>
        <th>Product</th>
        <th>Ordered</th>
        <th>Received</th>
        <th>Invoiced</th>
        <th>PO unit price</th>
        <th>Invoice unit price</th>
        <th>Match</th>
        <th>Line total</th>
      </tr>
    </thead>
    <tbody>
      {(data.items ?? []).map((item, index) => {
        const quantityMatches =
          item.quantityOrdered === item.quantityReceived &&
          item.quantityReceived === item.quantityInvoiced;

        const priceMatches =
          Number(item.poUnitPrice) === Number(item.unitPrice);

        return (
          <tr key={item.invoiceItemId ?? index}>
            <td>{item.productName}</td>
            <td>{item.quantityOrdered}</td>
            <td>{item.quantityReceived}</td>
            <td>{item.quantityInvoiced}</td>
            <td>{Number(item.poUnitPrice).toFixed(2)}</td>
            <td>{Number(item.unitPrice).toFixed(2)}</td>
            <td>
              {quantityMatches && priceMatches ? 'Match' : 'Mismatch'}
            </td>
            <td>
              {(Number(item.quantityInvoiced) *
                Number(item.unitPrice)).toFixed(2)}
            </td>
          </tr>
        );
      })}
    </tbody>
  </table>
</div>

<h3>
  Overall three-way match:{' '}
  {data.items?.length > 0 &&
   data.items.every(item =>
     item.quantityOrdered === item.quantityReceived &&
     item.quantityReceived === item.quantityInvoiced &&
     Number(item.poUnitPrice) === Number(item.unitPrice)
   )
    ? 'Match'
    : 'Mismatch'}
</h3>

<h3>
  Total: {Number(data.total ?? 0).toFixed(2)}
</h3>

        </>
      )}
    </section>
  );
}
function PaymentsPanel({ onExpired, onBack, onPaymentRecorded }) {
  const payable = useAdminData('/payments/payable-invoices', onExpired);
  const payments = useAdminData('/payments', onExpired);

  const [invoiceId, setInvoiceId] = useState('');
  const [paymentDate, setPaymentDate] = useState(today);
  const [amount, setAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const invoices = payable.data?.invoices ?? [];
  const recorded = payments.data?.payments ?? [];

  const selectedInvoice = invoices.find(
    invoice => String(invoice.invoiceId) === invoiceId
  );

  async function submit(event) {
    event.preventDefault();
    setError('');
    setBusy(true);

    try {
      await api('/payments', {
        method: 'POST',
        body: {
          invoiceId,
          paymentDate,
          amount,
          paymentMethod,
        },
      });

      setInvoiceId('');
      setAmount('');
      setPaymentMethod('');
      payable.reload();
      payments.reload();
      onPaymentRecorded();
    } catch (failure) {
      if (failure.status === 401) onExpired();
      else setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel">
      <button type="button" onClick={onBack}>Back to invoices</button>

      <h2>Payments</h2>

      <h3>Record payment</h3>

      <form onSubmit={submit}>
        <label htmlFor="payment-invoice">Unpaid invoice</label>
        <select
          id="payment-invoice"
          required
          value={invoiceId}
          onChange={event => {
            setInvoiceId(event.target.value);
            const invoice = invoices.find(
              item => String(item.invoiceId) === event.target.value
            );
            setAmount(invoice ? String(Number(invoice.total).toFixed(2)) : '');
          }}
        >
          <option value="">Choose invoice</option>
{invoices.map(invoice => (
  <option key={invoice.invoiceId} value={invoice.invoiceId}>
    {invoice.invoiceNumber} — {invoice.vendorName}
  </option>
))}
        </select>

        {!payable.loading && invoices.length === 0 && (
  <p className="form-help">
    No eligible invoices available. Invoices must pass the three-way
    match before payment can be recorded.
  </p>
)}

        {selectedInvoice && (
          <p className="form-help">
            Invoice total: {Number(selectedInvoice.total).toFixed(2)}
          </p>
        )}

        <label htmlFor="payment-date">Payment date</label>
        <input
          id="payment-date"
          type="date"
          required
          value={paymentDate}
          onChange={event => setPaymentDate(event.target.value)}
        />

        <label htmlFor="payment-amount">Amount</label>
        <input
          id="payment-amount"
          type="number"
          min="0.01"
          step="0.01"
          required
          value={amount}
          onChange={event => setAmount(event.target.value)}
        />

        <label htmlFor="payment-method">Payment method</label>
        <input
          id="payment-method"
          required
          maxLength={50}
          placeholder="Enter payment method"
          value={paymentMethod}
          onChange={event => setPaymentMethod(event.target.value)}
        />

        {payable.error && <p className="error">{payable.error}</p>}
        {error && <p className="error" role="alert">{error}</p>}

        <button
          className="primary"
          type="submit"
          disabled={busy || !invoiceId || !amount || !paymentMethod.trim()}
        >
          {busy ? 'Recording payment…' : 'Record payment'}
        </button>
      </form>

      <h3>Payment history</h3>

      {payments.loading && <p role="status">Loading payments…</p>}
      {payments.error && <p className="error">{payments.error}</p>}

      {!payments.loading && payments.data && (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Invoice</th>
                <th>Vendor</th>
                <th>Date</th>
                <th>Amount</th>
                <th>Method</th>
              </tr>
            </thead>
            <tbody>
              {recorded.map(payment => (
                <tr key={payment.paymentId}>
                  <td>{payment.invoiceNumber}</td>
                  <td>{payment.vendorName}</td>
                  <td>{payment.paymentDate}</td>
                  <td>{Number(payment.amount).toFixed(2)}</td>
                  <td>{payment.paymentMethod}</td>
                </tr>
              ))}
            </tbody>
          </table>

          {!recorded.length && (
            <p className="empty-state">No payments recorded yet.</p>
          )}
        </div>
      )}
    </section>
  );
}
export function Invoices({ onExpired }) {
  const [view, setView] = useState({ name: 'list' });
  const [search, setSearch] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');

  const list = useAdminData(
    `/invoices?${new URLSearchParams(
      appliedSearch ? { search: appliedSearch } : {}
    )}`,
    onExpired
  );

  function showList() {
    list.reload();
    setView({ name: 'list' });
  }

  if (view.name === 'payments') {
  return (
    <PaymentsPanel
  onExpired={onExpired}
  onBack={() => setView({ name: 'list' })}
  onPaymentRecorded={showList}
/>
  );
}

  if (view.name === 'new') {
    return (
      <InvoiceForm
        onBack={showList}
        onCreated={invoiceId => {
          list.reload();
          setView({ name: 'detail', invoiceId });
        }}
        onExpired={onExpired}
      />
    );
  }

  if (view.name === 'detail') {
    return (
      <InvoiceDetail
        invoiceId={view.invoiceId}
        onBack={showList}
        onExpired={onExpired}
      />
    );
  }

  const invoices = list.data?.invoices ?? [];

  return (
    <section className="panel">
      <div className="panel-heading">
  <h2>Invoices & Payments</h2>
  <div>
    <button
      onClick={() => setView({ name: 'payments' })}
    >
      Payments
    </button>
    <button
      className="primary"
      onClick={() => setView({ name: 'new' })}
    >
      Create invoice
    </button>
  </div>
</div>

      <form
        className="filters"
        onSubmit={event => {
          event.preventDefault();
          setAppliedSearch(search.trim());
        }}
      >
        <div className="filter-search">
          <label htmlFor="invoice-search">Search invoices</label>
          <input
            id="invoice-search"
            placeholder="Invoice, PO, vendor or status"
            maxLength={100}
            value={search}
            onChange={event => setSearch(event.target.value)}
          />
        </div>

        <button type="submit">Search</button>
        <button
          type="button"
          onClick={() => {
            setSearch('');
            setAppliedSearch('');
          }}
        >
          Reset
        </button>
      </form>

      {list.error && <p className="error">{list.error}</p>}
      {list.loading && <p role="status">Loading invoices…</p>}

      {!list.loading && list.data && (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th></th>
                <th>Invoice</th>
                <th>PO</th>
                <th>Vendor</th>
                <th>Invoice date</th>
                <th>Due date</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {invoices.map(invoice => (
                <tr key={invoice.invoiceId}>
                  <td>
                    <button
                      onClick={() =>
                        setView({
                          name: 'detail',
                          invoiceId: invoice.invoiceId,
                        })
                      }
                    >
                      View
                    </button>
                  </td>
                  <td>{invoice.invoiceNumber}</td>
                  <td>#{invoice.poId}</td>
                  <td>{invoice.vendorName}</td>
                  <td>{invoice.invoiceDate}</td>
                  <td>{invoice.dueDate}</td>
                  <td><Status value={invoice.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>

          {!invoices.length && (
            <p className="empty-state">No invoices found.</p>
          )}
        </div>
      )}
    </section>
  );
}
