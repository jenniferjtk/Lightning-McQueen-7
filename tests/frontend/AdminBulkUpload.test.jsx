// @vitest-environment jsdom
import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import AdminBulkUpload from '../../src/components/AdminBulkUpload.jsx';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function chooseFile(content) {
  fireEvent.change(screen.getByLabelText('Text file'), { target: { files: [new File([content], 'import.txt', { type: 'text/plain' })] } });
}

it('processes lines in order and reports failures without stopping later records', async () => {
  const fetchMock = vi.fn(async (url, options) => {
    const { record } = JSON.parse(options.body);
    if (record.startsWith('X|')) return { ok: false, status: 400, json: async () => ({ message: 'Type must be O, D, or S.' }) };
    if (record.startsWith('S|')) return { ok: true, status: 200, json: async () => ({ warning: 'Points and reason ignored for sponsor users.' }) };
    return { ok: true, status: 200, json: async () => ({}) };
  });
  vi.stubGlobal('fetch', fetchMock);
  const onComplete = vi.fn();
  render(<AdminBulkUpload onComplete={onComplete} />);
  chooseFile('O|Example\r\nX|bad\r\n\r\nS|Example|Sam|Sponsor|sam@example.com|10|bonus|password123\r\nD|Example|Dana|Driver|dana@example.com|||password123\r\n');
  fireEvent.click(screen.getByRole('button', { name: 'Import file' }));
  const result = await screen.findByRole('status');
  expect(result).toHaveTextContent('Processed 3 records.');
  const rows = within(within(result).getByRole('table', { name: 'Lines with problems' })).getAllByRole('row').slice(1);
  expect(rows.map((row) => row.cells[0].textContent)).toEqual(['2', '4']);
  expect(fetchMock.mock.calls.map(([, options]) => JSON.parse(options.body).record)).toEqual([
    'O|Example', 'X|bad', 'S|Example|Sam|Sponsor|sam@example.com|10|bonus|password123', 'D|Example|Dana|Driver|dana@example.com|||password123',
  ]);
  expect(onComplete).toHaveBeenCalledOnce();
});

it('does not impose a 15-row limit', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) })));
  render(<AdminBulkUpload />);
  chooseFile(Array.from({ length: 20 }, (_, index) => `O|Organization ${index}`).join('\n'));
  fireEvent.click(screen.getByRole('button', { name: 'Import file' }));
  expect(await screen.findByRole('status')).toHaveTextContent('Processed 20 records.');
  expect(fetch).toHaveBeenCalledTimes(20);
});

it('stops safely when a request loses its connection', async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
  render(<AdminBulkUpload />);
  chooseFile('O|First\nO|Second');
  fireEvent.click(screen.getByRole('button', { name: 'Import file' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('line 1');
  expect(fetch).toHaveBeenCalledTimes(1);
});