// Read only when needed so builds and unrelated commands can run without a key.
export function getAuthSecret(): string {
    const secret = process.env.AUTH_SECRET;
    if (!secret?.trim() || secret.trim() === 'default-dev-secret-do-not-use-in-prod') {
        throw new Error('AUTH_SECRET must be configured for this environment');
    }
    // Preserve the exact signing bytes used by existing sessions.
    return secret;
}
