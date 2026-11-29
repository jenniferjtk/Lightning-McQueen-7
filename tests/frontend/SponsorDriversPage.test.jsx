// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import SponsorDriversPage from '../../src/components/SponsorDriversPage.jsx';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

beforeAll(() => {
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

const drivers = [
  { id: 1, firstName: 'Dana', lastName: 'Driver', email: 'dana@example.com', points: 25, sponsorName: 'Roadrunner Logistics', status: 'approved', submittedAt: '2026-10-01T12:00:00Z', decidedAt: '2026-10-02T12:00:00Z' },
  { id: 2, firstName: 'Alex', lastName: 'Racer', email: 'alex@example.com', points: 120, sponsorName: 'Roadrunner Logistics', status: 'approved', submittedAt: '2026-10-03T12:00:00Z', decidedAt: '2026-10-04T12:00:00Z' },
  { id: 3, firstName: 'Casey', lastName: 'Driver', email: 'casey@example.com', points: 60, sponsorName: 'Roadrunner Logistics', status: 'approved', submittedAt: '2026-10-05T12:00:00Z', decidedAt: '2026-10-06T12:00:00Z' },
];

it('shows the sponsor catalog in driver view without driver actions', async () => {
  const fetchMock = vi.fn(async (url) => {
    if (url === '/api/sponsor-rules') return { ok: true, json: async () => ({ rules: [] }) };
    if (url === '/api/sponsor/drivers/1/preview') return { ok: true, json: async () => ({
      driver: { id: 1, firstName: 'Dana', lastName: 'Driver', sponsorId: 10, sponsorName: 'Roadrunner Logistics', points: 25 },
      entries: [],
    }) };
    if (url === '/api/sponsors/10/catalog') return { ok: true, json: async () => ({
      sponsorName: 'Roadrunner Logistics', pointBalance: null,
      products: [{ productId: 5, title: 'Travel mug', price: 10, pointCost: 20, category: 'Travel', description: 'Insulated mug', stockQuantity: 3 }],
    }) };
    return { ok: true, json: async () => ({ sponsorLinked: true, drivers }) };
  });
  vi.stubGlobal('fetch', fetchMock);
  render(<SponsorDriversPage user={{ role: 'sponsor', sponsorId: 10 }} />);

  const table = await screen.findByRole('table');
  fireEvent.click(within(table).getByRole('button', { name: 'View Dana Driver as driver' }));
  await screen.findByRole('main', { name: 'Driver dashboard preview' });
  fireEvent.click(screen.getByRole('button', { name: 'Catalog' }));
  expect(await screen.findByRole('heading', { name: 'Travel mug' })).toBeInTheDocument();
  expect(screen.getByLabelText('Your point balance')).toHaveTextContent('25 pts');
  expect(fetchMock).toHaveBeenCalledWith('/api/sponsors/10/catalog', { credentials: 'include' });
  expect(fetchMock).not.toHaveBeenCalledWith('/api/driver/shipping-address', expect.anything());
  expect(fetchMock).not.toHaveBeenCalledWith('/api/orders', expect.anything());
  expect(screen.queryByRole('button', { name: /favorite/i })).not.toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Shipping address' })).not.toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Order history' })).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'View details for Travel mug' }));
  expect(screen.getByText('Insulated mug')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /redeem|place order/i })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Exit preview' }));
  expect(await screen.findByRole('table')).toBeInTheDocument();
});

it('opens and exits a specific driver view with sponsor-scoped points', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    if (url === '/api/sponsor-rules') return { ok: true, json: async () => ({ rules: [{ rule_id: 7, sponsor_id: 10, pt_value: 20, description: 'Safe driving', frequency: 'one-time' }] }) };
    if (url === '/api/sponsor/drivers/1/preview') return { ok: true, json: async () => ({
      driver: { id: 1, firstName: 'Dana', lastName: 'Driver', sponsorId: 10, sponsorName: 'Roadrunner Logistics', points: 25 },
      entries: [{ id: 7, label: 'Safe driving', amount: 20, date: 'Nov 1, 2026' }],
    }) };
    return { ok: true, json: async () => ({ sponsorLinked: true, drivers }) };
  }));
  render(<SponsorDriversPage user={{ role: 'sponsor', sponsorId: 10 }} />);

  const table = await screen.findByRole('table');
  fireEvent.click(within(table).getByRole('button', { name: 'View Dana Driver as driver' }));
  const dashboard = await screen.findByRole('main', { name: 'Driver dashboard preview' });
  expect(dashboard).toHaveTextContent('25');
  expect(dashboard).toHaveTextContent('Safe driving');
  expect(fetch).toHaveBeenCalledWith('/api/sponsor/drivers/1/preview', { credentials: 'include' });

  fireEvent.click(screen.getByRole('button', { name: 'Point rules' }));
  expect(await screen.findByText('Safe driving')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /add rule/i })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Exit preview' }));
  expect(await screen.findByRole('table')).toBeInTheDocument();
});

it('loads sponsor drivers, searches by full name, and sorts by name or points', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ sponsorLinked: true, drivers }),
  }));
  render(<SponsorDriversPage />);

  const table = await screen.findByRole('table');
  expect(within(table).getAllByRole('row').slice(1).map((row) => row.cells[0].textContent))
    .toEqual(['Alex Racer', 'Casey Driver', 'Dana Driver']);
  fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'name-desc' } });
  expect(within(table).getAllByRole('row').slice(1).map((row) => row.cells[0].textContent))
    .toEqual(['Dana Driver', 'Casey Driver', 'Alex Racer']);

  fireEvent.change(screen.getByLabelText('Search drivers'), { target: { value: 'alex RAC' } });
  expect(within(table).getAllByRole('row').slice(1).map((row) => row.cells[0].textContent))
    .toEqual(['Alex Racer']);
  fireEvent.change(screen.getByLabelText('Search drivers'), { target: { value: '' } });

  fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'points-desc' } });
  expect(within(table).getAllByRole('row').slice(1).map((row) => row.cells[0].textContent))
    .toEqual(['Alex Racer', 'Casey Driver', 'Dana Driver']);
  expect(within(table).getByRole('cell', { name: '120' })).toBeInTheDocument();

  fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'points-asc' } });
  expect(within(table).getAllByRole('row').slice(1).map((row) => row.cells[0].textContent))
    .toEqual(['Dana Driver', 'Casey Driver', 'Alex Racer']);
});

it('shows an empty state when the search finds no drivers', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ sponsorLinked: true, drivers }),
  }));
  render(<SponsorDriversPage />);

  await screen.findByRole('table');
  fireEvent.change(screen.getByLabelText('Search drivers'), { target: { value: 'unknown' } });
  expect(screen.getByText('No drivers match your search.')).toBeInTheDocument();
});

it('opens and closes a read-only application view for an individual driver', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ sponsorLinked: true, drivers }),
  }));
  render(<SponsorDriversPage />);

  const table = await screen.findByRole('table');
  fireEvent.click(within(table).getAllByRole('button', { name: 'Edit Driver' })[0]);

  const application = screen.getByRole('region', { name: 'Driver application' });
  expect(within(application).getByRole('heading', { name: 'Alex Racer' })).toBeInTheDocument();
  expect(application).toHaveTextContent('Roadrunner Logistics');
  expect(application).toHaveTextContent('approved');
  expect(application).toHaveTextContent('Oct 3, 2026');
  expect(application).toHaveTextContent('Oct 4, 2026');

  fireEvent.click(within(application).getByRole('button', { name: 'Close Panel' }));
  expect(screen.queryByRole('region', { name: 'Driver application' })).not.toBeInTheDocument();
});

it('shows driver catalog redemptions and removes the driver with a recorded reason', async () => {
  const fetchMock = vi.fn(async (url, options = {}) => {
    if (url === '/api/sponsor-rules') return { ok: true, json: async () => ({ rules: [] }) };
    if (url === '/api/sponsor/drivers') return { ok: true, json: async () => ({ sponsorLinked: true, drivers }) };
    if (url === '/api/sponsor/drivers/1/orders') return { ok: true, json: async () => ({ orders: [
      { orderId: 31, productTitle: 'Hard Drive', pointCost: 6400, status: 'pending', createdAt: '2026-11-05T12:00:00Z' },
    ] }) };
    if (url === '/api/sponsor/drivers/1/drop') return { ok: true, json: async () => ({ message: 'Driver removed from your organization.' }) };
    return { ok: true, json: async () => ({ sponsorLinked: true, drivers }) };
  });
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  render(<SponsorDriversPage user={{ sponsorId: 10 }} />);

  const table = await screen.findByRole('table');
  const driverRow = within(table).getByRole('row', { name: /Dana Driver/ });
  fireEvent.click(within(driverRow).getByRole('button', { name: 'Edit Driver' }));

  const redemptions = await screen.findByRole('region', { name: 'Driver catalog redemptions' });
  expect(within(redemptions).getByText('Hard Drive')).toBeInTheDocument();
  expect(within(redemptions).getByText('6,400')).toBeInTheDocument();

  fireEvent.change(screen.getByLabelText('Reason for removal'), { target: { value: 'Repeated policy violations' } });
  fireEvent.click(screen.getByRole('button', { name: 'Remove driver' }));

  expect(await screen.findByRole('status')).toHaveTextContent('Driver removed from your organization.');
  expect(fetchMock).toHaveBeenCalledWith('/api/sponsor/drivers/1/drop', expect.objectContaining({
    method: 'POST',
    body: JSON.stringify({ reason: 'Repeated policy violations' }),
  }));
});

it('shows point history for the selected driver on request', async () => {
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async (url) => {
    if (url === '/api/sponsor-rules') return { ok: true, json: async () => ({ rules: [] }) };
    if (url === '/api/sponsor/drivers/2/points/trend') {
      return { ok: true, json: async () => [{ date: '2026-10-01', cumulative_total: 25 }] };
    }
    if (url === '/api/sponsor/drivers/2/points/entries') {
      return { ok: true, json: async () => ({ entries: [] }) };
    }
    return { ok: true, json: async () => ({ sponsorLinked: true, drivers }) };
  }));
  render(<SponsorDriversPage />);

  const table = await screen.findByRole('table');
  fireEvent.click(within(table).getAllByRole('button', { name: 'Edit Driver' })[0]);
  fireEvent.click(within(screen.getByRole('region', { name: 'Driver application' }))
    .getByRole('button', { name: 'Show point history' }));

  expect(await screen.findByRole('region', { name: 'Point history for Alex Racer' })).toBeInTheDocument();
  expect(fetch).toHaveBeenCalledWith('/api/sponsor/drivers/2/points/trend', { credentials: 'include' });
  fireEvent.click(screen.getByRole('button', { name: 'Hide point history' }));
  expect(screen.queryByRole('region', { name: 'Point history for Alex Racer' })).not.toBeInTheDocument();
});

it('lets a sponsor report a selected driver point change', async () => {
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async (url) => {
    if (url === '/api/sponsor-rules') return { ok: true, json: async () => ({ rules: [] }) };
    if (url === '/api/sponsor/drivers/2/points/entries') {
      return {
        ok: true,
        json: async () => ({
          entries: [{ id: 12, label: 'Late delivery', amount: -15, date: 'Oct 27, 2026' }],
        }),
      };
    }
    if (url === '/api/point-change-reports') return { ok: true, json: async () => ({ reportId: 8 }) };
    return { ok: true, json: async () => ({ sponsorLinked: true, drivers }) };
  }));
  render(<SponsorDriversPage user={{ sponsorId: 10 }} />);

  const table = await screen.findByRole('table');
  fireEvent.click(within(table).getAllByRole('button', { name: 'Edit Driver' })[0]);
  fireEvent.click(within(screen.getByRole('region', { name: 'Driver application' }))
    .getByRole('button', { name: 'Show point history' }));

  const entry = await screen.findByText('Late delivery');
  const entryRow = entry.closest('li');
  fireEvent.click(within(entryRow).getByRole('button', { name: 'Report point change' }));
  fireEvent.change(within(entryRow).getByLabelText('Why does this point change look suspicious?'), {
    target: { value: 'This is not consistent with the trip record.' },
  });
  fireEvent.click(within(entryRow).getByRole('button', { name: 'Send report' }));

  expect(await within(entryRow).findByRole('status')).toHaveTextContent('Reported to admins');
  expect(fetch).toHaveBeenCalledWith('/api/point-change-reports', expect.objectContaining({
    method: 'POST',
    body: JSON.stringify({ pointLogId: 12, details: 'This is not consistent with the trip record.' }),
  }));
});

it('explains when the point changes API returns HTML instead of JSON', async () => {
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async (url) => {
    if (url === '/api/sponsor-rules') return { ok: true, json: async () => ({ rules: [] }) };
    if (url === '/api/sponsor/drivers/2/points/entries') {
      return { ok: false, json: async () => { throw new SyntaxError('Unexpected token <'); } };
    }
    if (url === '/api/sponsor/drivers/2/points/trend') {
      return { ok: true, json: async () => [] };
    }
    return { ok: true, json: async () => ({ sponsorLinked: true, drivers }) };
  }));
  render(<SponsorDriversPage user={{ sponsorId: 10 }} />);

  const table = await screen.findByRole('table');
  fireEvent.click(within(table).getAllByRole('button', { name: 'Edit Driver' })[0]);
  fireEvent.click(within(screen.getByRole('region', { name: 'Driver application' }))
    .getByRole('button', { name: 'Show point history' }));

  expect(await within(screen.getByRole('region', { name: 'Recent point changes' })).findByRole('alert')).toHaveTextContent(
    'The point changes API returned a non-JSON response. Restart the backend or deploy the latest API version.',
  );
});

it('loads this sponsor’s point rules and updates a driver balance after an adjustment', async () => {
  const rules = [
    { rule_id: 7, sponsor_id: 10, pt_value: 20, description: 'Safe driving bonus' },
    { rule_id: 8, sponsor_id: 11, pt_value: 500, description: 'Another sponsor rule' },
  ];
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async (url) => {
    if (url === '/api/sponsor-rules') {
      return { ok: true, json: async () => ({ rules }) };
    }
    if (url === '/api/points/apply') {
      return { ok: true, json: async () => ({ change_amount: 20, reason: 'Safe driving bonus' }) };
    }
    return { ok: true, json: async () => ({ sponsorLinked: true, drivers }) };
  }));
  render(<SponsorDriversPage user={{ sponsorId: 10 }} />);

  const table = await screen.findByRole('table');
  fireEvent.click(within(table).getAllByRole('button', { name: 'Edit Driver' })[0]);

  fireEvent.change(await screen.findByLabelText('Point rule'), { target: { value: '7' } });
  expect(screen.queryByRole('option', { name: 'Another sponsor rule (+500 pts)' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

  expect(await screen.findByRole('status')).toHaveTextContent('+20 pts for Safe driving bonus');
  expect(within(screen.getByRole('region', { name: 'Driver application' })).getByText('140')).toBeInTheDocument();
  expect(fetch).toHaveBeenCalledWith('/api/points/apply', expect.objectContaining({
    method: 'POST',
    body: JSON.stringify({ driverUserId: 2, ruleId: 7, comment: '' }),
  }));
});

it('applies a selected point rule to every driver in the sponsor program at once', async () => {
  const rules = [
    { rule_id: 7, sponsor_id: 10, pt_value: 20, description: 'Safe driving bonus' },
    { rule_id: 8, sponsor_id: 11, pt_value: 500, description: 'Another sponsor rule' },
  ];
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async (url, options) => {
    if (url === '/api/sponsor-rules') {
      return { ok: true, json: async () => ({ rules }) };
    }
    if (url === '/api/points/apply') {
      const body = JSON.parse(options.body);
      return {
        ok: true,
        json: async () => ({ change_amount: 20, reason: 'Safe driving bonus', driver_user_id: body.driverUserId }),
      };
    }
    return { ok: true, json: async () => ({ sponsorLinked: true, drivers }) };
  }));
  render(<SponsorDriversPage user={{ sponsorId: 10 }} />);

  await screen.findByRole('table');
  fireEvent.change(screen.getByLabelText('Bulk point rule'), { target: { value: '7' } });
  fireEvent.click(screen.getByRole('button', { name: 'Apply to all drivers' }));

  expect(await screen.findByRole('status')).toHaveTextContent('Safe driving bonus was applied to all 3 drivers.');
  expect(fetch).toHaveBeenCalledWith('/api/points/apply', expect.objectContaining({
    method: 'POST',
    body: JSON.stringify({ driverUserId: 1, ruleId: 7, comment: '' }),
  }));
  expect(fetch).toHaveBeenCalledWith('/api/points/apply', expect.objectContaining({
    method: 'POST',
    body: JSON.stringify({ driverUserId: 2, ruleId: 7, comment: '' }),
  }));
  expect(fetch).toHaveBeenCalledWith('/api/points/apply', expect.objectContaining({
    method: 'POST',
    body: JSON.stringify({ driverUserId: 3, ruleId: 7, comment: '' }),
  }));
});

it('lets a sponsor suspend a driver for a chosen duration', async () => {
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async (url, options) => {
    if (url === '/api/sponsor-rules') {
      return { ok: true, json: async () => ({ rules: [{ rule_id: 7, sponsor_id: 10, pt_value: 20, description: 'Safe driving bonus' }] }) };
    }
    if (url === '/api/sponsor/drivers/2/suspend') {
      return {
        ok: true,
        json: async () => ({ suspended: true, suspendedUntil: '2026-11-18T12:00:00.000Z', message: 'Driver account suspended until 11/18/2026, 12:00:00 PM.' }),
      };
    }
    return {
      ok: true,
      json: async () => ({
        sponsorLinked: true,
        drivers: drivers.map((driver) => ({ ...driver, account_status: 'active', suspended_until: null })),
      }),
    };
  }));
  render(<SponsorDriversPage user={{ sponsorId: 10 }} />);

  const table = await screen.findByRole('table');
  fireEvent.click(within(table).getAllByRole('button', { name: 'Suspend' })[0]);

  const application = screen.getByRole('region', { name: 'Driver application' });
  fireEvent.change(within(application).getByLabelText('Suspend duration'), { target: { value: '48' } });
  fireEvent.change(within(application).getByLabelText('Suspension reason'), { target: { value: 'Safety review' } });
  fireEvent.click(within(application).getByRole('button', { name: 'Suspend account' }));

  expect(await within(application).findByRole('status')).toHaveTextContent('Driver account suspended until');
  expect(fetch).toHaveBeenCalledWith('/api/sponsor/drivers/2/suspend', expect.objectContaining({
    method: 'POST',
    body: JSON.stringify({ durationHours: 48, reason: 'Safety review' }),
  }));
});

it('re-enables a suspended driver without asking for a reason', async () => {
  const fetchMock = vi.fn(async (url) => {
    if (url === '/api/sponsor-rules') return { ok: true, json: async () => ({ rules: [] }) };
    if (url === '/api/sponsor/drivers/2/suspend') return { ok: true, json: async () => ({ suspended: false, message: 'Driver account re-enabled.' }) };
    return { ok: true, json: async () => ({ sponsorLinked: true, drivers: drivers.map((driver) => ({ ...driver, account_status: 'suspended' })) }) };
  });
  vi.stubGlobal('fetch', fetchMock);
  render(<SponsorDriversPage user={{ sponsorId: 10 }} />);

  const table = await screen.findByRole('table');
  fireEvent.click(within(table).getAllByRole('button', { name: 'Re-enable' })[0]);
  const application = screen.getByRole('region', { name: 'Driver application' });
  fireEvent.click(within(application).getByRole('button', { name: 'Re-enable account' }));
  expect(await within(application).findByRole('status')).toHaveTextContent('Driver account re-enabled.');
  expect(fetchMock).toHaveBeenCalledWith('/api/sponsor/drivers/2/suspend', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ durationHours: 0, reason: '' }),
  }));
});

it('reports failures loading sponsor drivers', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
    ok: false,
    json: async () => ({ message: 'Unable to load sponsor drivers.' }),
  }));
  render(<SponsorDriversPage />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Unable to load sponsor drivers.');
});

it('keeps rendering when the sponsor API response does not include point balances', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({
      sponsorLinked: true,
      drivers: [{ id: 1, firstName: 'Dana', lastName: 'Driver', email: 'dana@example.com' }],
    }),
  }));
  render(<SponsorDriversPage />);

  const table = await screen.findByRole('table');
  expect(within(table).getByRole('cell', { name: 'Dana Driver' })).toBeInTheDocument();
  expect(within(table).getByRole('cell', { name: '0' })).toBeInTheDocument();
});

it('shows an error instead of crashing when the API response has no driver list', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ sponsorLinked: true }),
  }));
  render(<SponsorDriversPage />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Unable to load drivers.');
});
