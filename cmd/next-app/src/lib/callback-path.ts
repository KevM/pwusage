/** Raw Next.js search params: a repeated key arrives as an array. */
export type SearchParamValues = Record<string, string | string[] | undefined>;

/**
 * The page's path plus its full query, for the sign-in `callback`. Every value
 * of a repeated key is kept, so the sign-in lands back on the same view.
 */
export function callbackPathWithQuery(path: string, searchParams: SearchParamValues): string {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(searchParams)) {
        if (value === undefined) continue;
        for (const item of Array.isArray(value) ? value : [value]) query.append(key, item);
    }
    const search = query.toString();
    return search ? `${path}?${search}` : path;
}
