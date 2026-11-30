import type {
  PublicUtilityPlansResponse,
  SiteTariffsTimelineResponse,
  TariffSelectionCommit,
  TariffSelectionCommitResponse,
  TariffSelectionPreviewResponse,
  TariffSelectionRequest,
} from './tariff-contract';
import type { TeslaSyncPreview, TeslaSyncResult } from './tesla-tariff-sync-service';

/** Browser calls to the existing site rate plan routes. The server owns every rule. */

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type ClientError = { ok: false; status: number; message: string };
export type ClientResult<T> = { ok: true; data: T } | ClientError;

const UNAUTHORIZED = 'You no longer have access to this home. Sign in again to make changes.';
const OFFLINE = "Couldn't reach PWUsage. Check your connection and try again.";

interface ErrorBody {
  error?: unknown;
  message?: unknown;
  code?: unknown;
  reason?: unknown;
  preview?: unknown;
}

async function readBody(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

function errorMessage(status: number, body: unknown, fallback: string): string {
  if (status === 401 || status === 403) return UNAUTHORIZED;
  const b = (body ?? {}) as ErrorBody;
  if (typeof b.message === 'string' && b.message) return b.message;
  if (typeof b.error === 'string' && b.error && b.error !== 'unavailable') return b.error;
  return fallback;
}

type RawResult<T> = { ok: true; data: T } | (ClientError & { body: unknown });

async function send<T>(
  fetchImpl: FetchLike,
  url: string,
  init: RequestInit | undefined,
  fallback: string
): Promise<RawResult<T>> {
  let res: Response;
  try {
    res = await fetchImpl(url, { credentials: 'include', ...init });
  } catch {
    return { ok: false, status: 0, message: OFFLINE, body: null };
  }
  const body = await readBody(res);
  if (!res.ok) return { ok: false, status: res.status, message: errorMessage(res.status, body, fallback), body };
  return { ok: true, data: body as T };
}

async function call<T>(fetchImpl: FetchLike, url: string, init: RequestInit | undefined, fallback: string): Promise<ClientResult<T>> {
  const result = await send<T>(fetchImpl, url, init, fallback);
  return result.ok ? result : { ok: false, status: result.status, message: result.message };
}

const jsonPost = (body: unknown, method = 'POST'): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

const defaultFetch: FetchLike = (input, init) => fetch(input, init);

export function createRatePlanClient(siteId: string, fetchImpl: FetchLike = defaultFetch) {
  const base = `/api/site/${encodeURIComponent(siteId)}`;

  return {
    async loadTimeline(): Promise<ClientResult<SiteTariffsTimelineResponse>> {
      return call(fetchImpl, `${base}/tariffs`, undefined, "Couldn't load your rate plans.");
    },

    async previewSelection(request: TariffSelectionRequest): Promise<ClientResult<TariffSelectionPreviewResponse>> {
      return call(fetchImpl, `${base}/tariffs/selection/preview`, jsonPost(request), "Couldn't prepare the review.");
    },

    /** A 409 with a fresh review comes back as `stale`; it is never applied on the owner's behalf. */
    async commitSelection(
      commit: TariffSelectionCommit
    ): Promise<
      | { ok: true; data: TariffSelectionCommitResponse }
      | { ok: false; stale: TariffSelectionPreviewResponse }
      | ClientError
    > {
      const result = await send<TariffSelectionCommitResponse>(
        fetchImpl,
        `${base}/tariffs/selection`,
        jsonPost(commit),
        "Couldn't save this change. Nothing was changed."
      );
      if (result.ok) return { ok: true, data: result.data };
      const body = (result.body ?? {}) as ErrorBody;
      if (result.status === 409 && body.code === 'REVIEW_STALE' && body.preview) {
        return { ok: false, stale: body.preview as TariffSelectionPreviewResponse };
      }
      return { ok: false, status: result.status, message: result.message };
    },

    async loadPublicPlans(effectiveDate: string): Promise<ClientResult<PublicUtilityPlansResponse>> {
      return call(
        fetchImpl,
        `${base}/utility/plans?effectiveDate=${encodeURIComponent(effectiveDate)}`,
        undefined,
        "Couldn't load utility plans."
      );
    },

    async searchUtilities(query: string): Promise<ClientResult<{ utilities: string[] }>> {
      return call(fetchImpl, `${base}/utility/search?q=${encodeURIComponent(query)}`, undefined, "Couldn't search utilities.");
    },

    async setUtility(name: string): Promise<ClientResult<SiteTariffsTimelineResponse>> {
      return call(fetchImpl, `${base}/utility`, jsonPost({ name }, 'PUT'), "Couldn't save your utility.");
    },

    /** The owner's explicit choice. Only a country code is sent, never a location. */
    async setCountry(countryCode: string): Promise<ClientResult<SiteTariffsTimelineResponse>> {
      return call(
        fetchImpl,
        `${base}/rate-country`,
        jsonPost({ countryCode, source: 'owner' }, 'PUT'),
        "Couldn't save your home's country."
      );
    },

    async refreshFromTesla(): Promise<ClientResult<{ timeline?: SiteTariffsTimelineResponse; updatedFromTesla?: boolean }>> {
      return call(fetchImpl, `${base}/refresh-tariffs`, { method: 'POST' }, "Couldn't check Tesla.");
    },

    /** Reads Tesla's plan fresh. A 409 means there is nothing Sync to Tesla can send now. */
    async teslaSyncPreview(): Promise<
      | { ok: true; data: TeslaSyncPreview }
      | { ok: false; unavailable: { reason: string; message: string } }
      | ClientError
    > {
      const result = await send<TeslaSyncPreview>(
        fetchImpl,
        `${base}/tariffs/tesla-sync/preview`,
        { method: 'POST' },
        "Couldn't check Tesla."
      );
      if (result.ok) return { ok: true, data: result.data };
      const body = (result.body ?? {}) as ErrorBody;
      if (result.status === 409 && body.error === 'unavailable') {
        return {
          ok: false,
          unavailable: { reason: String(body.reason ?? ''), message: result.message },
        };
      }
      return { ok: false, status: result.status, message: result.message };
    },

    /** The one Powerwall write. Sends the fingerprint of the preview the owner confirmed. */
    async teslaSyncCommit(fingerprint: string): Promise<ClientResult<TeslaSyncResult>> {
      return call(fetchImpl, `${base}/tariffs/tesla-sync`, jsonPost({ fingerprint }), "Sync to Tesla didn't finish. Try again in a moment.");
    },
  };
}

export type RatePlanClient = ReturnType<typeof createRatePlanClient>;
