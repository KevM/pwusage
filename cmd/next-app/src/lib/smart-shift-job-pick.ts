const COOKIE_PREFIX = 'smart_shift_job_';
const MAX_PICK_LENGTH = 128;
const ONE_YEAR_SECONDS = 31536000;

function encodeCookiePart(value: string): string {
    // encodeURIComponent leaves .!~*'() alone; encode them too so only [A-Za-z0-9_-] stays literal.
    return encodeURIComponent(value).replace(/[.!~*'()]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

/** Cookie that remembers which Smart Shift job this browser last picked for a home. */
export function smartShiftJobCookieName(siteId: string): string {
    return `${COOKIE_PREFIX}${encodeCookiePart(siteId)}`;
}

/** Decode a raw cookie value; null when empty, too long or malformed. */
export function parseSmartShiftJobPick(raw: string | undefined): string | null {
    if (!raw) return null;
    try {
        const decoded = decodeURIComponent(raw);
        if (decoded.length === 0 || decoded.length > MAX_PICK_LENGTH) return null;
        return decoded;
    } catch {
        return null;
    }
}

/** Client only: remember this browser's job pick for a home. Never throws. */
export function rememberSmartShiftJob(siteId: string, jobId: string): void {
    try {
        const secure = location.protocol === 'https:' ? '; Secure' : '';
        document.cookie = `${smartShiftJobCookieName(siteId)}=${encodeCookiePart(jobId)}; Path=/; Max-Age=${ONE_YEAR_SECONDS}; SameSite=Lax${secure}`;
    } catch {
        // Cookies blocked: the pick just won't persist.
    }
}

/** The picked job when it still exists, else the first job in the home's order. */
export function pickSmartShiftJob(jobs: readonly { id: string }[], pick: string | null | undefined): string | null {
    if (pick && jobs.some(j => j.id === pick)) return pick;
    return jobs[0]?.id ?? null;
}
