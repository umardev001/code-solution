import { describe, expect, it } from 'vitest';
import { PingResponseSchema } from '@qrmenu/shared';
import { BASE, expectError, expectSchema, get, reset } from '../lib/api';

describe('system', () => {
  it('GET /api/v1/ping answers OK + server time', async () => {
    await reset();
    const res = await get('/ping');
    expect(res.status).toBe(200);
    const body = expectSchema(PingResponseSchema, res.body);
    expect(Math.abs(body.server_time - Date.now())).toBeLessThan(60_000);
  });

  it('GET /ping (root, for the WiFi test from a customer phone)', async () => {
    const res = await fetch(`${BASE}/ping`);
    expect(res.status).toBe(200);
    expectSchema(PingResponseSchema, await res.json());
  });

  it('unknown API route -> NOT_FOUND in the standard error format', async () => {
    expectError(await get('/does-not-exist'), 'NOT_FOUND');
  });

  it('invalid JSON body -> VALIDATION_ERROR', async () => {
    const res = await fetch(`${BASE}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{not json' });
    const body = await res.json();
    expect(res.status).toBe(400);
    expect(body.error.code).toBe('VALIDATION_ERROR');
  });
});
