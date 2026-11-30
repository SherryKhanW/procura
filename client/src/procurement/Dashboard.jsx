import { useAdminData } from '../admin/shared.jsx';
import { Status } from './shared.jsx';

export function Dashboard({ user, onExpired, onNavigate }) {
  const dashboard = useAdminData('/dashboard', onExpired);
  const data = dashboard.data;
  const can = permission => user.permissions.includes(permission);
  const cards = data ? [
    { key: 'openRequests', title: 'Open requests', page: 'requests', help: 'Pending or approved; no order yet' },
    { key: 'pendingApprovals', title: 'Awaiting approval', page: can('requests:approve') ? 'approvals' : 'requests', help: 'Pending requests' },
    { key: 'openOrders', title: 'Open purchase orders', page: can('orders:read') ? 'orders' : null, help: 'Orders not yet closed' },
    { key: 'mismatchedInvoices', title: 'Invoice mismatches', page: can('invoices:manage') ? 'invoices' : null, help: 'Unpaid invoices needing review', filters: { status: 'Unpaid', match: 'Mismatch' } },
  ].filter(card => Object.hasOwn(data.counts, card.key)) : [];
  const pages = { request: 'requests', order: 'orders', delivery: 'deliveries', invoice: 'invoices', payment: 'invoices' };
  return <>
    <section className="panel"><div className="panel-heading"><h1>Home</h1><button onClick={dashboard.reload}>Refresh</button></div>
      <p>Welcome, {user.firstName}. Signed in as {user.email}.</p>
      {dashboard.error && <p className="error" role="alert">{dashboard.error}</p>}
      {dashboard.loading && <p role="status">Loading your overview…</p>}
      {data && <><p className="form-help">Request counts cover {data.requestScope === 'own' ? 'your requests' : 'all requests'}. Other summaries follow your role permissions.</p>
        <div className="summary-grid">{cards.map(card => <article className="summary-card" key={card.key}>
          <h2>{card.title}</h2><p className="summary-number">{data.counts[card.key]}</p><p className="form-help">{card.help}</p>
          {card.page && <button type="button" onClick={() => onNavigate(card.page, card.filters)}>View {card.title.toLowerCase()}</button>}
        </article>)}</div></>}
    </section>
    {data && <section className="panel"><h2>Recent activity</h2><p className="form-help">Latest record dates and current statuses for records you can access.</p>
      <div className="table-scroll"><table><thead><tr><th>Date</th><th>Activity</th><th>Status</th><th></th></tr></thead>
        <tbody>{data.activity.map(event => <tr key={`${event.kind}-${event.recordId}`}>
          <td>{event.eventDate}</td><td>{event.description}</td><td><Status value={event.status} /></td>
          <td><button onClick={() => onNavigate(pages[event.kind])}>View</button></td>
        </tr>)}</tbody></table>{!data.activity.length && <p className="empty-state">No activity yet.</p>}</div>
    </section>}
  </>;
}
