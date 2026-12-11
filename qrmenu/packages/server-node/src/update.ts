/**
 * Phase 6: "New version available" (spec: Selling → Updates). When the server PC has internet it
 * reads one JSON file from the IronicXsoft website. It sends nothing about the restaurant (a plain
 * GET with no device code, license or data) and never downloads or installs anything itself: the
 * owner gets the download link, and the new installer backs up the data before it migrates.
 */
import { compareVersions, UPDATE_CHECK_HOURS, UPDATE_FEED_URL, UpdateFeedSchema, type UpdateInfo } from '@qrmenu/shared';
import type { Ctx } from './context.js';

const TIMEOUT_MS = 4000;
/** a failed check (no internet) is tried again sooner than a good one */
const RETRY_FAILED_MS = 30 * 60_000;

export interface UpdateState {
  info: UpdateInfo | null;
  inflight: Promise<UpdateInfo> | null;
  /** test only: answer with this feed instead of the internet */
  test: { feed: Record<string, unknown> | null; configured: boolean } | null;
}

export const newUpdateState = (): UpdateState => ({ info: null, inflight: null, test: null });

export function feedUrl(env: NodeJS.ProcessEnv = process.env): string {
  return (env.QRMENU_UPDATE_URL ?? UPDATE_FEED_URL).trim();
}

const empty = (ctx: Ctx, configured: boolean): UpdateInfo => ({
  current: ctx.config.version,
  configured,
  latest: null,
  available: false,
  released: null,
  notes_en: '',
  notes_ur: '',
  url: null,
  checked_at: null,
  error: null,
});

/** what we know now, without asking the internet */
export function cachedUpdate(ctx: Ctx): UpdateInfo {
  const configured = ctx.update.test ? ctx.update.test.configured : feedUrl() !== '';
  return ctx.update.info ? { ...ctx.update.info, current: ctx.config.version, configured } : empty(ctx, configured);
}

export async function checkUpdate(ctx: Ctx, force = false): Promise<UpdateInfo> {
  const now = ctx.clock.now();
  const cached = ctx.update.info;
  if (!force && cached?.checked_at != null) {
    const age = now - cached.checked_at;
    if (age >= 0 && age < (cached.error ? RETRY_FAILED_MS : UPDATE_CHECK_HOURS * 3600_000)) return cachedUpdate(ctx);
  }
  if (ctx.update.inflight) return ctx.update.inflight;
  ctx.update.inflight = (async () => {
    try {
      const info = await fetchUpdate(ctx);
      if (info.configured) ctx.update.info = info;
      return info;
    } finally {
      ctx.update.inflight = null;
    }
  })();
  return ctx.update.inflight;
}

async function fetchUpdate(ctx: Ctx): Promise<UpdateInfo> {
  const test = ctx.update.test;
  const url = feedUrl();
  const configured = test ? test.configured : url !== '';
  const base = empty(ctx, configured);
  if (!configured) return base;
  const checked_at = ctx.clock.now();
  let raw: unknown;
  if (test) {
    if (!test.feed) return { ...base, checked_at, error: 'Could not reach the update server (no internet?)' };
    raw = test.feed;
  } else {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { accept: 'application/json', 'cache-control': 'no-cache' } });
      if (!res.ok) return { ...base, checked_at, error: `The update server answered ${res.status}` };
      raw = await res.json();
    } catch {
      return { ...base, checked_at, error: 'Could not reach the update server (no internet?)' };
    }
  }
  const parsed = UpdateFeedSchema.safeParse(raw);
  if (!parsed.success) return { ...base, checked_at, error: 'The update file is not valid' };
  const f = parsed.data;
  const cmp = compareVersions(f.version, ctx.config.version);
  const link = f.url_pc ?? f.url ?? null;
  return {
    ...base,
    latest: f.version.replace(/^v/, ''),
    available: cmp !== null && cmp > 0,
    released: f.released ?? null,
    notes_en: f.notes_en ?? '',
    notes_ur: f.notes_ur ?? '',
    url: link,
    checked_at,
  };
}
