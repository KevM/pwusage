
import { configDefaults, defineConfig } from 'vitest/config';
import path from 'path';

// Pin TZ in the parent process before thread workers spawn: assigning
// process.env.TZ inside a worker_thread (vitest.setup.ts) does not update
// Date's process-level timezone state under pool: 'threads'.
process.env.TZ = 'UTC';

export default defineConfig({
    cacheDir: './.vitest_cache',
    test: {
        pool: 'threads',
        environment: 'node',
        setupFiles: ['./vitest.setup.ts'],
        exclude: [...configDefaults.exclude, '**/.next/**', '**/.vercel/**'],
        alias: {
            '@': path.resolve(import.meta.dirname, './src')
        }
    },
});
