// @vitest-environment jsdom
import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import SponsorApplicationsPage from '../../src/components/SponsorApplicationsPage.jsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('submits a rejection decision and updates the application status', async () => {
  const fetchMock = vi.fn(async (url, options) => {
    if (options?.method === 'PATCH') {
      return {
        ok: true,
        json: async () => ({ status: 'rejected' }),
      };
    }
    return {
      ok: true,
      json: async () => [{
        application_id: 7,
        first_name: 'Dana',
        last_name: 'Driver',
        email: 'dana@example.com',
        submitted_at: '2026-10-12T00:00:00Z',
        status: 'pending',
      }],
    };
  });
  vi.stubGlobal('fetch', fetchMock);
  render(<SponsorApplicationsPage user={{ sponsorId: 10 }} onPendingCountChange={vi.fn()} />);

  fireEvent.click(await screen.findByRole('button', { name: 'Reject' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm rejection' }));
  expect(screen.getByRole('alert')).toHaveTextContent('Provide a reason');
  fireEvent.change(screen.getByLabelText('Reason for rejection'), { target: { value: '  Incomplete application  ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Confirm rejection' }));

  await waitFor(() => {
    expect(fetchMock).toHaveBeenLastCalledWith('/api/applications/7/decide', expect.objectContaining({
      method: 'PATCH',
      body: JSON.stringify({ decision: 'rejected', reason: 'Incomplete application' }),
    }));
  });
  expect(await screen.findByText('rejected')).toBeInTheDocument();
});
