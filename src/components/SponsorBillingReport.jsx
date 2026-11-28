import React, { useEffect, useMemo, useState } from 'react';
import { formatOrderDate, formatPoints, formatPrice, orderStatusLabel } from '../orders.js';

const dateInputValue = (date) => {
  const pad = (number) => String(number).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

const defaultDateRange = () => {
  const today = new Date();
  return { startDate: dateInputValue(new Date(today.getFullYear(), today.getMonth(), 1)), endDate: dateInputValue(today) };
};

const formatDay = (value) => {
  const [year, month, day] = value.split('-').map(Number);
  return new Date(year, month - 1, day).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
};

const csvCell = (value) => {
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  const text = String(value ?? '');
  const safeText = /^[=+\-@]/.test(text) ? `'${text}` : text;
  return `"${safeText.replaceAll('"', '""')}"`;
};

const currencyFromCents = (cents) => formatPrice(cents / 100);

export default function SponsorBillingReport() {
  const initialRange = useMemo(defaultDateRange, []);
  const [filters, setFilters] = useState(initialRange);
  const [range, setRange] = useState(initialRange);
  const [report, setReport] = useState(null);
  const [sponsors, setSponsors] = useState([]);
  const [sponsorFilter, setSponsorFilter] = useState('all');
  const [loading, setLoading] = useState(true);
  const [optionsLoading, setOptionsLoading] = useState(true);
  const [error, setError] = useState('');
  const [optionsError, setOptionsError] = useState('');

  useEffect(() => {
    let active = true;
    fetch('/api/admin/reports/sales/options', { credentials: 'include' })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.message || 'Unable to load sponsors.');
        if (!Array.isArray(data.sponsors)) throw new Error('The sponsor list response was invalid.');
        return data.sponsors;
      })
      .then((rows) => { if (active) setSponsors(rows); })
      .catch((requestError) => { if (active) setOptionsError(requestError.message); })
      .finally(() => { if (active) setOptionsLoading(false); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    const query = new URLSearchParams(range).toString();
    fetch(`/api/admin/reports/sponsor-billing?${query}`, { credentials: 'include' })
      .then(async (response) => {
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !Array.isArray(data.sponsors) || !Array.isArray(data.purchases)) {
          throw new Error(data.message || 'Unable to build the sponsor invoice.');
        }
        return data;
      })
      .then((data) => { if (active) setReport(data); })
      .catch((requestError) => {
        if (active) {
          setReport(null);
          setError(requestError.message);
        }
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [range]);

  const purchases = useMemo(() => (report?.purchases || [])
    .filter((purchase) => sponsorFilter === 'all' || String(purchase.sponsorId) === sponsorFilter), [report, sponsorFilter]);

  const invoices = useMemo(() => {
    const driversBySponsor = new Map();
    for (const purchase of purchases) {
      if (!driversBySponsor.has(purchase.sponsorId)) driversBySponsor.set(purchase.sponsorId, new Map());
      const byDriver = driversBySponsor.get(purchase.sponsorId);
      const driverKey = purchase.driverId ?? purchase.driverName;
      const driver = byDriver.get(driverKey) || {
        driverId: purchase.driverId, driverName: purchase.driverName,
        orderCount: 0, pointsRedeemed: 0, amountCents: 0,
      };
      driver.orderCount += 1;
      driver.pointsRedeemed += Number(purchase.pointCost);
      driver.amountCents += Math.round(Number(purchase.unitPrice) * 100);
      byDriver.set(driverKey, driver);
    }

    return (report?.sponsors || [])
      .filter((sponsor) => sponsorFilter === 'all' || String(sponsor.sponsorId) === sponsorFilter)
      .map((sponsor) => ({
        ...sponsor,
        drivers: [...(driversBySponsor.get(sponsor.sponsorId)?.values() || [])]
          .sort((left, right) => left.driverName.localeCompare(right.driverName)),
      }));
  }, [purchases, report, sponsorFilter]);

  const orderCount = purchases.length;
  const pointsTotal = purchases.reduce((sum, purchase) => sum + Number(purchase.pointCost), 0);
  const amountDueCents = purchases.reduce((sum, purchase) => sum + Math.round(Number(purchase.unitPrice) * 100), 0);

  const downloadCsv = () => {
    const headers = ['Sponsor', 'Driver', 'Purchases', 'Points Redeemed', 'Fee Generated (USD)'];
    const rows = invoices.flatMap((invoice) => [
      ...invoice.drivers.map((driver) => [
        invoice.sponsorName, driver.driverName, driver.orderCount, driver.pointsRedeemed, driver.amountCents / 100,
      ]),
      [`${invoice.sponsorName} total fee due`, '', invoice.orderCount, invoice.pointsRedeemed, invoice.amountDue],
    ]);
    const csv = [headers, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `invoice-${sponsorFilter}-${range.startDate}-to-${range.endDate}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <section className="reports-panel" aria-labelledby="billing-report-title">
      <div className="reports-panel__heading">
        <div>
          <p className="reports-panel__eyebrow">Admin reports</p>
          <h2 id="billing-report-title">Sponsor Invoice</h2>
        </div>
        <span className="reports-panel__tag">Fees generated by driver</span>
      </div>

      <form className="reports-filters" onSubmit={(event) => { event.preventDefault(); setRange({ ...filters }); }}>
        <label>
          Sponsor
          <select
            value={sponsorFilter}
            onChange={(event) => setSponsorFilter(event.target.value)}
            disabled={optionsLoading || Boolean(optionsError)}
          >
            <option key="all" value="all">All sponsors</option>
            {sponsors.map((sponsor) => (
              <option key={sponsor.id} value={String(sponsor.id)}>{sponsor.name}</option>
            ))}
          </select>
        </label>
        <label>
          From
          <input type="date" value={filters.startDate} max={filters.endDate} required
            onChange={(event) => setFilters((current) => ({ ...current, startDate: event.target.value }))} />
        </label>
        <label>
          Through
          <input type="date" value={filters.endDate} min={filters.startDate} required
            onChange={(event) => setFilters((current) => ({ ...current, endDate: event.target.value }))} />
        </label>
        <button type="submit" disabled={loading || optionsLoading || !filters.startDate || !filters.endDate}>
          {loading ? 'Updating...' : 'View invoice'}
        </button>
      </form>

      {optionsError && <p className="reports-message reports-message--error" role="alert">{optionsError}</p>}
      {error && <p className="reports-message reports-message--error" role="alert">{error}</p>}

      <div className="reports-summary" aria-label="Invoice summary">
        <article className="reports-summary__card">
          <span>Purchases</span>
          <strong>{loading || !report ? '—' : orderCount.toLocaleString()}</strong>
        </article>
        <article className="reports-summary__card">
          <span>Points redeemed</span>
          <strong>{loading || !report ? '—' : formatPoints(pointsTotal)}</strong>
        </article>
        <article className="reports-summary__card reports-summary__card--highlight">
          <span>Total fee due</span>
          <strong>{loading || !report ? '—' : currencyFromCents(amountDueCents)}</strong>
        </article>
      </div>

      <div className="reports-results__heading">
        <div>
          <h3>{sponsorFilter === 'all' ? 'Invoices by sponsor' : 'Sponsor invoice'}</h3>
          <p>{formatDay(range.startDate)} – {formatDay(range.endDate)}. Canceled orders are not billed.</p>
        </div>
        <button type="button" className="reports-download" onClick={downloadCsv} disabled={loading || invoices.length === 0}>
          Download CSV
        </button>
      </div>

      {loading ? (
        <p className="reports-empty" role="status">Building your invoice...</p>
      ) : error ? null : invoices.length === 0 ? (
        <p className="reports-empty">No purchases were made in this date range.</p>
      ) : (
        <>
          {invoices.map((invoice) => (
            <section className="sponsor-invoice" key={invoice.sponsorId} aria-labelledby={`invoice-${invoice.sponsorId}`}>
              <h4 id={`invoice-${invoice.sponsorId}`}>{invoice.sponsorName}</h4>
              <div className="reports-table-wrap">
                <table className="reports-table">
                  <caption className="visually-hidden">Purchases and fees by driver for {invoice.sponsorName}</caption>
                  <thead>
                    <tr>
                      <th scope="col">Driver</th>
                      <th scope="col">Purchases</th>
                      <th scope="col">Points redeemed</th>
                      <th scope="col">Fee generated</th>
                    </tr>
                  </thead>
                  <tbody>
                    {invoice.drivers.map((driver) => (
                      <tr key={driver.driverId ?? driver.driverName}>
                        <td><strong>{driver.driverName}</strong></td>
                        <td>{driver.orderCount.toLocaleString()}</td>
                        <td>{formatPoints(driver.pointsRedeemed)}</td>
                        <td>{currencyFromCents(driver.amountCents)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <th scope="row" colSpan="3">Total fee due for {invoice.sponsorName}</th>
                      <td><strong>{formatPrice(invoice.amountDue)}</strong></td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </section>
          ))}

          <div className="reports-results__heading">
            <div>
              <h3>Purchase details</h3>
              <p>Every billed purchase included in the invoice totals.</p>
            </div>
          </div>
          <div className="reports-table-wrap">
            <table className="reports-table">
              <caption className="visually-hidden">Billed purchases</caption>
              <thead>
                <tr>
                  <th scope="col">Sponsor</th>
                  <th scope="col">Order</th>
                  <th scope="col">Date</th>
                  <th scope="col">Driver</th>
                  <th scope="col">Item</th>
                  <th scope="col">Status</th>
                  <th scope="col">Points</th>
                  <th scope="col">Fee</th>
                </tr>
              </thead>
              <tbody>
                {purchases.map((purchase) => (
                  <tr key={purchase.orderId}>
                    <td>{purchase.sponsorName}</td>
                    <td>#{purchase.orderId}</td>
                    <td>{formatOrderDate(purchase.createdAt)}</td>
                    <td>{purchase.driverName}</td>
                    <td>{purchase.productTitle}</td>
                    <td>{orderStatusLabel(purchase.status)}</td>
                    <td>{formatPoints(purchase.pointCost)}</td>
                    <td>{formatPrice(purchase.unitPrice)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
