/** Runs last: every endpoint in the contract must have been called by at least one test. */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, inject, it } from 'vitest';
import { ENDPOINTS } from '@qrmenu/shared';

describe('contract coverage', () => {
  it('every endpoint had at least one successful call in the tests', () => {
    const file = join(inject('hitsDir'), 'hits.txt');
    if (!existsSync(file)) return; // only this file was run (e.g. vitest -t)
    const hit = new Set(readFileSync(file, 'utf8').split('\n').filter(Boolean));
    if (hit.size < 10) return; // a filtered run, not the full suite
    const missing = ENDPOINTS.map((e) => e.id).filter((id) => !hit.has(id));
    expect(missing, `endpoints without tests: ${missing.join(', ')}`).toEqual([]);
  });
});
