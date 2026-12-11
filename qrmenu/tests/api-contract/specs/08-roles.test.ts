/**
 * Every staff endpoint checks the role ON THE SERVER (spec Section 11), not only in the UI.
 * For each endpoint and each role that lacks its permission we expect FORBIDDEN.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { buildPath, can, ENDPOINTS, ROLES, type Endpoint, type Permission, type Role } from '@qrmenu/shared';
import { api, expectError, Fixture, reset } from '../lib/api';

let fx: Fixture;
beforeAll(async () => {
  fx = await reset();
});

const staffEndpoints = (ENDPOINTS as readonly Endpoint[]).filter((e) => e.auth === 'staff' && e.permission);
const allowed = (role: Role, e: Endpoint) => ((Array.isArray(e.permission) ? e.permission : [e.permission]) as Permission[]).some((p) => can(role, p));

describe('role checks on every staff endpoint', () => {
  it('has staff endpoints to check', () => {
    expect(staffEndpoints.length).toBeGreaterThan(30);
  });

  for (const role of ROLES) {
    const denied = staffEndpoints.filter((e) => !allowed(role, e));
    if (denied.length === 0) continue;
    it(`${role}: ${denied.length} endpoints refused`, async () => {
      const token = await fx.token(role);
      for (const e of denied) {
        const path = buildPath(e.path, { id: 'some-id', name: 'some-name', item_id: 'some-item' });
        const res = await api(e.method, path, { token, body: e.method === 'GET' || e.method === 'DELETE' ? undefined : {} });
        expectError(res, 'FORBIDDEN');
      }
    });
  }

  it('no token -> UNAUTHORIZED on every staff endpoint', async () => {
    for (const e of staffEndpoints) {
      const res = await api(e.method, buildPath(e.path, { id: 'x', name: 'x', item_id: 'x' }));
      expectError(res, 'UNAUTHORIZED');
    }
  });
});
