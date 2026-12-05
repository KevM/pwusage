import { describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';

const createTeslaClientForSite = vi.fn().mockResolvedValue(null);
vi.mock('../tesla-client-factory', () => ({ createTeslaClientForSite }));

import { defaultHealDeps } from './heal-before-archive';

describe('defaultHealDeps', () => {
  it('surfaces Tesla 429s instead of sleeping through the cron deadline', async () => {
    await defaultHealDeps({} as Pool).createClient('site');
    expect(createTeslaClientForSite).toHaveBeenCalledWith('site', { rateLimit: 'surface' });
  });
});
