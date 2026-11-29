import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { db, mockQueries, mysqlMock, roleLookup, signIn, users } from './helpers.js';

vi.mock('mysql2/promise', () => mysqlMock);
const { app } = await import('../../index.js');

beforeEach(() => {
  db.execute.mockReset();
  db.getConnection.mockClear();
  db.beginTransaction.mockClear();
  db.commit.mockClear();
  db.rollback.mockClear();
  db.release.mockClear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('admin pipe-delimited import', () => {
  it('requires an administrator', async () => {
    await request(app).post('/api/admin/bulk-import/record').send({ record: 'O|Example' }).expect(401);
    const agent = await signIn(app, users.sponsor);
    mockQueries([roleLookup]);
    await agent.post('/api/admin/bulk-import/record').send({ record: 'O|Example' }).expect(403);
  });

  it('creates an organization', async () => {
    const agent = await signIn(app, users.admin);
    mockQueries([roleLookup, ['SELECT sponsor_id FROM sponsors', []], ['INSERT INTO sponsors', { insertId: 7 }]]);
    await agent.post('/api/admin/bulk-import/record').send({ record: 'O|Example' }).expect(201);
    expect(db.commit).toHaveBeenCalledOnce();
  });

  it('creates a new driver with a hashed supplied password and approves the affiliation', async () => {
    const agent = await signIn(app, users.admin);
    mockQueries([
      roleLookup,
      ['SELECT sponsor_id FROM sponsors', [{ sponsor_id: 10 }]],
      ['SELECT user_id, role, sponsor_id FROM users WHERE email', []],
      ['INSERT INTO users', { insertId: 31 }],
      ['SELECT application_id, status FROM driver_applications', []],
      ['INSERT INTO driver_applications', { insertId: 2 }],
    ]);
    const response = await agent.post('/api/admin/bulk-import/record')
      .send({ record: 'D|Example|Dana|Driver|DANA@example.com||| password123 ' }).expect(200);
    expect(response.body).toMatchObject({ email: 'dana@example.com', created: true });
    const params = db.execute.mock.calls.find(([sql]) => sql.includes('INSERT INTO users'))[1];
    expect(await bcrypt.compare(' password123 ', params[1])).toBe(true);
    expect(db.execute).toHaveBeenCalledWith(expect.stringContaining("'approved'"), [31, 10]);
  });

  it('skips a user whose organization does not exist', async () => {
    const agent = await signIn(app, users.admin);
    mockQueries([roleLookup, ['SELECT sponsor_id FROM sponsors', []]]);
    await agent.post('/api/admin/bulk-import/record')
      .send({ record: 'D|Missing|Dana|Driver|dana@example.com|||password123' }).expect(400);
    expect(db.rollback).toHaveBeenCalledOnce();
    expect(db.execute.mock.calls.some(([sql]) => sql.includes('INSERT INTO users'))).toBe(false);
  });

  it('accepts a record larger than the normal JSON request limit', async () => {
    const agent = await signIn(app, users.admin);
    const reason = 'a'.repeat(110000);
    mockQueries([
      roleLookup,
      ['SELECT sponsor_id FROM sponsors', [{ sponsor_id: 10 }]],
      ['SELECT user_id, role, sponsor_id FROM users WHERE email', [{ user_id: 1, role: 'driver' }]],
      ['SELECT application_id, status FROM driver_applications', [{ application_id: 2, status: 'approved' }]],
      ['INSERT INTO sponsor_rules', { insertId: 8 }],
      ['INSERT INTO point_audit_log', { insertId: 9 }],
    ]);
    await agent.post('/api/admin/bulk-import/record')
      .send({ record: `D|Example|Dana|Driver|driver@test.com|1|${reason}` }).expect(200);
    expect(db.execute).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO point_audit_log'), [3, 8, 1, reason]);
  });

  it('adds points to an existing driver and approves their affiliation', async () => {
    const agent = await signIn(app, users.admin);
    mockQueries([
      roleLookup,
      ['SELECT sponsor_id FROM sponsors', [{ sponsor_id: 10 }]],
      ['SELECT user_id, role, sponsor_id FROM users WHERE email', [{ user_id: 1, role: 'driver' }]],
      ['SELECT application_id, status FROM driver_applications', []],
      ['INSERT INTO driver_applications', { insertId: 2 }],
      ['INSERT INTO sponsor_rules', { insertId: 8 }],
      ['INSERT INTO point_audit_log', { insertId: 9 }],
    ]);
    const reason = 'A point adjustment reason longer than forty-five characters';
    const response = await agent.post('/api/admin/bulk-import/record').send({ record: `D|Example|Dana|Driver|driver@test.com|-25|${reason}` }).expect(200);
    expect(response.body.created).toBe(false);
    expect(db.execute).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO point_audit_log'), [3, 8, 1, reason]);
    expect(db.commit).toHaveBeenCalledOnce();
  });

  it('approves an existing pending application instead of inserting a duplicate', async () => {
    const agent = await signIn(app, users.admin);
    mockQueries([
      roleLookup,
      ['SELECT sponsor_id FROM sponsors', [{ sponsor_id: 10 }]],
      ['SELECT user_id, role, sponsor_id FROM users WHERE email', [{ user_id: 1, role: 'driver' }]],
      ['SELECT application_id, status FROM driver_applications', [{ application_id: 44, status: 'pending' }]],
      ['UPDATE driver_applications', { affectedRows: 1 }],
    ]);
    await agent.post('/api/admin/bulk-import/record').send({ record: 'D|Example|Dana|Driver|driver@test.com' }).expect(200);
    expect(db.execute).toHaveBeenCalledWith(expect.stringContaining("SET status = 'approved'"), [44]);
    expect(db.execute.mock.calls.some(([sql]) => sql.includes('INSERT INTO driver_applications'))).toBe(false);
  });

  it('creates a sponsor but reports and ignores sponsor points', async () => {
    const agent = await signIn(app, users.admin);
    mockQueries([
      roleLookup,
      ['SELECT sponsor_id FROM sponsors', [{ sponsor_id: 10 }]],
      ['SELECT user_id, role, sponsor_id FROM users WHERE email', []],
      ['INSERT INTO users', { insertId: 22 }],
    ]);
    const response = await agent.post('/api/admin/bulk-import/record').send({ record: 'S|Example|Sam|Sponsor|sam@example.com|100|Ignored|new-password' }).expect(200);
    expect(response.body.warning).toMatch(/ignored/i);
    expect(db.execute.mock.calls.some(([sql]) => sql.includes('INSERT INTO point_audit_log'))).toBe(false);
  });

  it.each(['X|Example', 'D|Example|A|B|a@example.com|20|', 'D|Example|A|B|a@example.com|not-a-number|reason'])('rejects invalid record %s', async (record) => {
    const agent = await signIn(app, users.admin);
    mockQueries([roleLookup]);
    await agent.post('/api/admin/bulk-import/record').send({ record }).expect(400);
    expect(db.getConnection).not.toHaveBeenCalled();
  });

  it('rolls back a record if its point adjustment fails', async () => {
    const agent = await signIn(app, users.admin);
    mockQueries([
      roleLookup,
      ['SELECT sponsor_id FROM sponsors', [{ sponsor_id: 10 }]],
      ['SELECT user_id, role, sponsor_id FROM users WHERE email', [{ user_id: 1, role: 'driver' }]],
      ['SELECT application_id, status FROM driver_applications', [{ application_id: 2, status: 'approved' }]],
      ['INSERT INTO sponsor_rules', { insertId: 8 }],
      ['INSERT INTO point_audit_log', () => { throw new Error('Database failure'); }],
    ]);
    await agent.post('/api/admin/bulk-import/record').send({ record: 'D|Example|Dana|Driver|driver@test.com|25|Safe' }).expect(500);
    expect(db.rollback).toHaveBeenCalledOnce();
    expect(db.commit).not.toHaveBeenCalled();
  });
});