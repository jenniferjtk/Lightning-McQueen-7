import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { db, mockQueries, mysqlMock, roleLookup, signIn, users } from './helpers.js';

vi.mock('mysql2/promise', () => mysqlMock);
const { app } = await import('../../index.js');

beforeEach(() => {
  db.execute.mockReset();
  db.getConnection.mockClear();
  db.beginTransaction.mockReset();
  db.commit.mockReset();
  db.rollback.mockReset();
  db.release.mockReset();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('admin driver deletion', () => {
  it('requires an administrator', async () => {
    await request(app).delete('/api/admin/drivers/1').expect(401);
    const agent = await signIn(app, users.sponsor);
    mockQueries([roleLookup]);
    await agent.delete('/api/admin/drivers/1').expect(403);
    expect(db.getConnection).not.toHaveBeenCalled();
  });

  it('deletes only the selected driver and their history in one transaction', async () => {
    const agent = await signIn(app, users.admin);
    mockQueries([
      roleLookup,
      ["SELECT user_id FROM users WHERE user_id = ? AND role = 'driver'", [{ user_id: 1 }]],
      ['SELECT log_id FROM point_audit_log', []],
      ['SELECT removal_id FROM sponsor_driver_removals', []],
      ['DELETE FROM point_change_reports', { affectedRows: 1 }],
      ['DELETE FROM point_audit_log', { affectedRows: 1 }],
      ['DELETE FROM audit_events', { affectedRows: 1 }],
      ['UPDATE audit_events', { affectedRows: 0 }],
      ['DELETE FROM sponsor_driver_removals', { affectedRows: 1 }],
      ['DELETE FROM driver_notifications', { affectedRows: 1 }],
      ['DELETE FROM driver_notification_preferences', { affectedRows: 1 }],
      ['DELETE FROM orders', { affectedRows: 1 }],
      ['DELETE FROM driver_applications', { affectedRows: 1 }],
      ['DELETE FROM users', { affectedRows: 1 }],
    ]);
    await agent.delete('/api/admin/drivers/1').expect(204);
    const deletionCalls = db.execute.mock.calls.filter(([sql]) => sql.startsWith('DELETE FROM'));
    expect(deletionCalls).toHaveLength(9);
    expect(deletionCalls.every(([, parameters]) => parameters.every((value) => value === 1))).toBe(true);
    expect(deletionCalls.at(-1)[0]).toContain('DELETE FROM users');
    expect(db.commit).toHaveBeenCalledOnce();
    expect(db.rollback).not.toHaveBeenCalled();
    expect(db.release).toHaveBeenCalledOnce();
  });

  it('rolls back if any related record cannot be deleted', async () => {
    const agent = await signIn(app, users.admin);
    mockQueries([
      roleLookup,
      ["SELECT user_id FROM users WHERE user_id = ? AND role = 'driver'", [{ user_id: 1 }]],
      ['SELECT log_id FROM point_audit_log', []],
      ['SELECT removal_id FROM sponsor_driver_removals', []],
      ['DELETE FROM point_change_reports', { affectedRows: 1 }],
      ['DELETE FROM point_audit_log', () => { throw new Error('Database error'); }],
    ]);
    await agent.delete('/api/admin/drivers/1').expect(500);
    expect(db.rollback).toHaveBeenCalledOnce();
    expect(db.commit).not.toHaveBeenCalled();
    expect(db.execute.mock.calls.some(([sql]) => sql.startsWith('DELETE FROM users'))).toBe(false);
  });

  it('does not remove point history belonging to other drivers', async () => {
    const agent = await signIn(app, users.admin);
    mockQueries([
      roleLookup,
      ["SELECT user_id FROM users WHERE user_id = ? AND role = 'driver'", [{ user_id: 1 }]],
      ['SELECT log_id FROM point_audit_log', [{ log_id: 3 }]],
      ['SELECT removal_id FROM sponsor_driver_removals', []],
    ]);
    await agent.delete('/api/admin/drivers/1').expect(409);
    expect(db.rollback).toHaveBeenCalledOnce();
    expect(db.execute.mock.calls.some(([sql]) => sql.startsWith('DELETE FROM'))).toBe(false);
  });

  it('does not delete an account that is not a driver', async () => {
    const agent = await signIn(app, users.admin);
    mockQueries([["SELECT user_id FROM users WHERE user_id = ? AND role = 'driver'", []], roleLookup]);
    await agent.delete('/api/admin/drivers/2').expect(404);
    expect(db.rollback).toHaveBeenCalledOnce();
  });
});