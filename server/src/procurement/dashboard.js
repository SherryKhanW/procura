import { invoiceMatchesSql } from './finance.js';

export function createDashboardRepository(pool) {
  return {
    async getDashboard(user) {
      const can = permission => user.permissions.includes(permission);
      const allRequests = can('requests:read:all');
      const own = allRequests ? '' : 'AND pr.EmployeeID = ?';
      const parameters = allRequests ? [] : [user.employeeId];
      const requestCounts = await pool.query(`SELECT
        COALESCE(SUM(pr.Status IN ('Pending', 'Approved') AND po.POID IS NULL), 0) AS openRequests,
        COALESCE(SUM(pr.Status = 'Pending'), 0) AS pendingApprovals
        FROM Purchase_Request AS pr LEFT JOIN Purchase_Order AS po ON po.RequestID = pr.RequestID
        WHERE 1 = 1 ${own}`, parameters);
      const counts = { openRequests: Number(requestCounts[0].openRequests), pendingApprovals: Number(requestCounts[0].pendingApprovals) };
      // Existing dashboard permission allows aggregate workflow counts, not access to financial records.
      if (can('orders:read') || can('dashboard:read')) {
        const rows = await pool.query("SELECT COUNT(*) AS total FROM Purchase_Order WHERE Status <> 'Closed'");
        counts.openOrders = Number(rows[0].total);
      }
      if (can('dashboard:read')) {
        const rows = await pool.query(`SELECT COUNT(*) AS total FROM Invoice AS i
          WHERE i.Status = 'Unpaid' AND NOT (${invoiceMatchesSql})`);
        counts.mismatchedInvoices = Number(rows[0].total);
      }

      const events = [`SELECT pr.RequestID AS recordId, 'request' AS kind,
        DATE_FORMAT(pr.RequestDate, '%Y-%m-%d') AS eventDate, pr.Status AS status,
        CONCAT('Purchase request #', pr.RequestID) AS description
        FROM Purchase_Request AS pr WHERE 1 = 1 ${own}`];
      const eventParameters = [...parameters];
      if (can('orders:read')) events.push(`SELECT po.POID, 'order', DATE_FORMAT(po.OrderDate, '%Y-%m-%d'), po.Status,
        CONCAT('PO #', po.POID, ' - ', v.VendorName) FROM Purchase_Order AS po JOIN Vendor AS v ON v.VendorID = po.VendorID`);
      if (can('deliveries:read')) events.push(`SELECT d.DeliveryID, 'delivery', DATE_FORMAT(d.DeliveryDate, '%Y-%m-%d'), d.Status,
        CONCAT('Delivery #', d.DeliveryID) FROM Delivery AS d`);
      if (can('invoices:manage')) events.push(`SELECT i.InvoiceID, 'invoice', DATE_FORMAT(i.InvoiceDate, '%Y-%m-%d'), i.Status,
        CONCAT('Invoice ', i.InvoiceNumber) FROM Invoice AS i`);
      if (can('payments:manage')) events.push(`SELECT p.PaymentID, 'payment', DATE_FORMAT(p.PaymentDate, '%Y-%m-%d'), 'Paid',
        CONCAT('Payment #', p.PaymentID) FROM Payment AS p`);
      const activity = await pool.query(`SELECT * FROM (${events.join(' UNION ALL ')}) AS activity
        ORDER BY eventDate DESC, recordId DESC, kind ASC LIMIT 10`, eventParameters);
      return { requestScope: allRequests ? 'all' : 'own', counts,
        activity: activity.map(row => ({ ...row, recordId: Number(row.recordId) })) };
    },
  };
}
