import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const run = promisify(execFile);
const script = path.resolve(__dirname, '../../../dev.sh');
const SETTINGS = 'DATABASE_URL=postgresql://postgres:x@127.0.0.1:54322/postgres\nDEV_PUBLIC_ORIGIN=https://mac.example.ts.net\n';

describe('dev.sh', () => {
    let root: string;
    let repo: string;
    let home: string;

    const put = async (file: string, text: string, executable = false) => {
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, text);
        if (executable) await chmod(file, 0o755);
    };
    const read = (file: string) => readFile(file, 'utf8').catch(() => '');
    const app = (...parts: string[]) => path.join(repo, 'cmd/next-app', ...parts);
    // What devicectl lists: [name, type, reality]. The id is the name without its spaces.
    const devices = (...list: [string, string, string?][]) => put(path.join(root, 'devices.json'), JSON.stringify({
        result: {
            devices: list.map(([name, deviceType, reality = 'physical']) => ({
                deviceProperties: { name }, hardwareProperties: { deviceType, reality, udid: name.replaceAll(' ', '-') },
            })),
        },
    }));
    const sandbox = (...args: string[]) => run('bash', [script, ...(args.length ? args : [repo])], {
        env: {
            PATH: `${path.join(root, 'bin')}:${path.dirname(process.execPath)}:/usr/bin:/bin`,
            HOME: root, SANDBOX_HOME: home, LOG: path.join(root, 'log'), APPLIED: path.join(root, 'applied'),
        } as unknown as NodeJS.ProcessEnv,
    });

    beforeEach(async () => {
        root = await mkdtemp(path.join(tmpdir(), 'sandbox-sh-'));
        repo = path.join(root, 'repo');
        home = path.join(root, 'home');
        // Everything that would touch the machine only records that it was called.
        for (const name of ['supabase', 'tailscale', 'open', 'npm']) {
            await put(path.join(root, 'bin', name), `#!/bin/sh\necho "${name} $*" >> "$LOG"\n`, true);
        }
        // The port is free until the server has started.
        await put(path.join(root, 'bin/lsof'), '#!/bin/sh\n[ -f "$SANDBOX_HOME/server" ]\n', true);
        await put(path.join(root, 'bin/xcrun'), `#!/bin/sh
echo "xcrun $*" >> "$LOG"
case "$*" in
    *"list devices"*) for last; do :; done; cp "$HOME/devices.json" "$last" ;;
    *"install app"*) [ ! -f "$HOME/install-broken" ] ;;
    *"process launch"*) [ ! -f "$HOME/phone-locked" ] ;;
esac
`, true);
        await put(path.join(root, 'bin/xcodebuild'), `#!/bin/sh
echo "xcodebuild $*" >> "$LOG"
[ ! -f "$HOME/build-broken" ] || { echo "Model.swift:3: error: no such thing"; exit 65; }
`, true);
        await put(path.join(root, 'bin/osascript'), `#!/bin/sh
echo "osascript $*" >> "$LOG"
cat > /dev/null
[ ! -f "$HOME/xcode-refuses" ]
`, true);
        await devices(['Test Phone', 'iPhone'], ['Test Pad', 'iPad'], ['Sim Phone', 'iPhone', 'simulated']);
        await put(path.join(root, 'bin/docker'), `#!/bin/sh
echo "docker $*" >> "$LOG"
case "$*" in
    ps*) [ -f "$HOME/docker-down" ] && exit 1; echo container ;;
    info*) [ ! -f "$HOME/docker-down" ] ;;
    *schema_migrations*) cat "$APPLIED" ;;
    *-xf*) : > "$APPLIED" ;;
    inspect*) echo image ;;
esac
`, true);
        await put(path.join(home, 'env'), SETTINGS);
        await put(path.join(home, 'supabase/migrations/001_first.sql'), "SELECT 'http://127.0.0.1:9/api/cron/restore-reserve';\n");
        await put(path.join(root, 'applied'), '001\n');

        await put(app('next.config.ts'), 'process.env.DEV_PUBLIC_ORIGIN;\n');
        await put(app('.env'), 'DATABASE_URL=postgresql://postgres:x@dev.example.com/postgres\n');
        await put(app('db-migrations/001_first.sql'), "SELECT '{{BATTERY_RESTORE_CRON_TARGET_URL}}';\n");
        await put(app('package-lock.json'), '{}\n');
        await put(app('wasm/pwusage-core.wasm'), 'wasm');
        await put(app('node_modules/.package-lock.json'), '{}\n');
        // Like Next, start a child with this process's node flags in NODE_OPTIONS.
        await put(app('node_modules/next/dist/bin/next'),
            `require('child_process').execFileSync(process.execPath, ['-e', ''], { env: { ...process.env, NODE_OPTIONS: process.execArgv.join(' ') } });
require('fs').writeFileSync(process.env.SANDBOX_HOME + '/server', process.env.DATABASE_URL + ' ' + process.argv.slice(2).join(' '));\n`);
        await put(path.join(repo, 'cmd/ios-app/generate.sh'), `#!/bin/sh
mkdir -p "$(dirname "$0")/PWUsage.xcodeproj"
echo '    PWUSAGE_DEBUG_API_ORIGIN = "https://pwusagebeta.fm.rodeo";' > "$(dirname "$0")/PWUsage.xcodeproj/project.pbxproj"
`, true);
        await run('git', ['init', '-q', repo]);
    });

    afterEach(async () => { await rm(root, { recursive: true, force: true }); });

    it('serves the folder with the sandbox settings, not the folder’s own', async () => {
        await sandbox();

        expect(await read(path.join(home, 'server'))).toBe('postgresql://postgres:x@127.0.0.1:54322/postgres dev -p 5173');
        expect(await read(path.join(root, 'log'))).toContain('tailscale serve --bg --yes 5173');
    });

    const project = () => read(path.join(repo, 'cmd/ios-app/PWUsage.xcodeproj/project.pbxproj'));
    const POINTED_AT_THE_MAC = 'PWUSAGE_DEBUG_API_ORIGIN = "https://mac.example.ts.net";';
    const OPENED_XCODE = /^open .*PWUsage\.xcodeproj$/m;

    it('serves only the web app unless asked for the iOS one', async () => {
        await sandbox();

        expect(await read(path.join(root, 'log'))).not.toMatch(/xcrun|xcodebuild|osascript|^open /m);
        expect(await project()).toBe('');
    });

    it('opens an Xcode project that signs in to the sandbox when asked', async () => {
        await sandbox(repo, '--xcode');

        expect(await project()).toContain(POINTED_AT_THE_MAC);
        expect(await read(path.join(root, 'log'))).toMatch(OPENED_XCODE);
        expect(await read(path.join(root, 'log'))).not.toContain('xcodebuild');
    });

    const chosenInXcode = async () =>
        (await read(path.join(root, 'log'))).match(/^osascript - \S+\/repo\/cmd\/ios-app\/PWUsage\.xcodeproj (\S+)$/m)?.[1];

    it('selects your iPhone as Xcode’s run destination', async () => {
        await sandbox(repo, '--xcode');

        expect(await chosenInXcode()).toBe('Test-Phone');
    });

    it('selects the phone named in the settings when there are several', async () => {
        await devices(['Test Phone', 'iPhone'], ['Other Phone', 'iPhone']);
        await put(path.join(home, 'env'), `${SETTINGS}SANDBOX_DEVICE=Other Phone\n`);

        await sandbox(repo, '--xcode');

        expect(await chosenInXcode()).toBe('Other-Phone');
    });

    it('leaves Xcode’s choice alone, quietly, when it cannot tell which phone', async () => {
        await devices(['Test Phone', 'iPhone'], ['Other Phone', 'iPhone']);

        await expect(sandbox(repo, '--xcode')).resolves.toMatchObject({ stderr: expect.not.stringMatching(/phone|devices/i) });
        expect(await read(path.join(root, 'log'))).not.toContain('osascript');
    });

    it('says how to allow it when Xcode will not take the choice', async () => {
        await put(path.join(root, 'xcode-refuses'), '');

        await expect(sandbox(repo, '--xcode')).resolves.toMatchObject({ stderr: expect.stringContaining('Automation') });
        expect(await read(path.join(home, 'server'))).not.toBe('');
    });

    it('builds, installs and opens the app on the one real iPhone', async () => {
        await sandbox(repo, '--install');

        const log = await read(path.join(root, 'log'));
        expect(log).toMatch(/xcodebuild .*-configuration Debug -destination id=Test-Phone /);
        expect(log).toMatch(/devicectl device install app --device Test-Phone .*\/Debug-iphoneos\/PWUsage\.app/);
        expect(log).toContain('devicectl device process launch --device Test-Phone --terminate-existing fm.rodeo.pwusage');
        expect(await project()).toContain(POINTED_AT_THE_MAC);
        expect(log).not.toMatch(OPENED_XCODE);
        expect(log).not.toContain('osascript');
    });

    // The phone is an extra: whatever goes wrong with it, the web app is still served.
    const served = () => read(path.join(home, 'server'));
    const saying = (...parts: string[]) => ({ stderr: expect.stringMatching(new RegExp(parts.join('[\\s\\S]*'))) });

    it('serves without installing when there is no iPhone', async () => {
        await devices(['Test Pad', 'iPad']);

        await expect(sandbox(repo, '--install')).resolves.toMatchObject(saying('not installed', 'SANDBOX_DEVICE'));
        expect(await served()).not.toBe('');
        expect(await read(path.join(root, 'log'))).not.toContain('xcodebuild');
    });

    it('asks which phone when there are several, and takes the one named in the settings', async () => {
        await devices(['Test Phone', 'iPhone'], ['Other Phone', 'iPhone']);

        await expect(sandbox(repo, '--install')).resolves.toMatchObject(saying('Other Phone', 'not installed'));
        expect(await read(path.join(root, 'log'))).not.toContain('install app');

        await rm(path.join(home, 'server'));
        await put(path.join(home, 'env'), `${SETTINGS}SANDBOX_DEVICE=Other Phone\n`);
        await sandbox(repo, '--install');

        expect(await read(path.join(root, 'log'))).toContain('device install app --device Other-Phone ');
    });

    it('serves with the compiler’s errors on show when the build fails', async () => {
        await put(path.join(root, 'build-broken'), '');

        await expect(sandbox(repo, '--install')).resolves.toMatchObject(saying('error: no such thing', 'not installed', 'build\\.log'));
        expect(await served()).not.toBe('');
        expect(await read(path.join(root, 'log'))).not.toMatch(/install app|process launch/);
    });

    it('points at the log when a failed build names no error', async () => {
        await put(path.join(root, 'bin/xcodebuild'), '#!/bin/sh\nexit 70\n', true);

        await expect(sandbox(repo, '--install')).resolves.toMatchObject(saying('build\\.log'));
        expect(await served()).not.toBe('');
    });

    it('serves when the app cannot be put on the phone', async () => {
        await put(path.join(root, 'install-broken'), '');

        await expect(sandbox(repo, '--install')).resolves.toMatchObject(saying('not installed', 'nearby and unlocked'));
        expect(await served()).not.toBe('');
        expect(await read(path.join(root, 'log'))).not.toContain('process launch');
    });

    it('keeps serving when the phone is too locked to open the app', async () => {
        await put(path.join(root, 'phone-locked'), '');

        const { stdout } = await sandbox(repo, '--install');

        expect(stdout).toContain('Unlock your phone');
        expect(await read(path.join(home, 'server'))).not.toBe('');
    });

    it('names an option it does not know, rather than taking it for a folder', async () => {
        await expect(sandbox('574', '--instal')).rejects.toMatchObject({ stderr: expect.stringContaining('unknown option: --instal') });
    });

    it('snapshots, then applies new migrations with the cron jobs pointed nowhere', async () => {
        await put(app('db-migrations/002_second.sql'), "SELECT '{{CRON_SECRET}}';\n");

        await sandbox();

        expect(await read(path.join(home, 'supabase/migrations/002_second.sql'))).toBe("SELECT 'sandbox-local-only';\n");
        const log = await read(path.join(root, 'log'));
        expect(log.indexOf('before-002.tar')).toBeGreaterThan(-1);
        expect(log.indexOf('before-002.tar')).toBeLessThan(log.indexOf('supabase migration up'));
    });

    it('stops when a migration it already applied was edited', async () => {
        await put(app('db-migrations/001_first.sql'), 'SELECT 2;\n');

        await expect(sandbox()).rejects.toMatchObject({ stderr: expect.stringContaining('001_first.sql') });
        expect(await read(path.join(home, 'server'))).toBe('');
        expect(await read(path.join(root, 'log'))).not.toContain('migration up');
    });

    it('goes back to the snapshot when asked, then applies the edited migration', async () => {
        await put(app('db-migrations/001_first.sql'), 'SELECT 2;\n');
        await put(path.join(home, 'snapshots/before-001.tar'), 'snapshot');

        await sandbox(repo, '--restore');

        expect(await read(path.join(root, 'log'))).toContain('-xf /snapshots/before-001.tar');
        expect(await read(path.join(home, 'supabase/migrations/001_first.sql'))).toBe('SELECT 2;\n');
        expect(await read(path.join(home, 'server'))).not.toBe('');
    });

    it('takes a PR number to the folder that has its branch checked out', async () => {
        const folder = path.join(root, 'agent');
        await run('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false',
            'commit', '-q', '--allow-empty', '-m', 'start']);
        await run('git', ['-C', repo, 'worktree', 'add', '-q', '-b', 'feature/x', folder]);
        await put(path.join(root, 'bin/gh'), '#!/bin/sh\necho feature/x\n', true);

        // The branch's folder is the empty checkout, so it is refused by name.
        await expect(sandbox('574', '--repo', repo)).rejects.toMatchObject({ stderr: expect.stringContaining('/agent') });
    });

    it('moves its own copy of a PR to the newly pushed commit', async () => {
        const origin = path.join(root, 'origin.git');
        const git = (...args: string[]) => run('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com',
            '-c', 'commit.gpgsign=false', ...args]);
        const push = async (message: string) => {
            await git('commit', '-q', '--allow-empty', '-m', message);
            await git('push', '-q', 'origin', 'HEAD:feature/x');
            return (await git('rev-parse', 'HEAD')).stdout.trim();
        };
        await run('git', ['init', '-q', '--bare', origin]);
        await git('remote', 'add', 'origin', origin);
        await put(path.join(root, 'bin/gh'), '#!/bin/sh\necho feature/x\n', true);
        const copy = path.join(home, 'pr-574');
        const head = async () => (await run('git', ['-C', copy, 'rev-parse', 'HEAD'])).stdout.trim();
        // The pushed commits are empty, so each run stops once the copy is in place.
        const stopped = { stderr: expect.stringContaining('merge main') };

        const first = await push('first');
        await expect(sandbox('574', '--repo', repo)).rejects.toMatchObject(stopped);
        expect(await head()).toBe(first);

        const second = await push('second');
        await expect(sandbox('574', '--repo', repo)).rejects.toMatchObject(stopped);
        expect(await head()).toBe(second);
    });

    it('starts Docker Desktop when it is not running', async () => {
        await put(path.join(root, 'docker-down'), '');
        await put(path.join(root, 'bin/open'), '#!/bin/sh\necho "open $*" >> "$LOG"\n[ "$2" = Docker ] && rm "$HOME/docker-down"\nexit 0\n', true);

        const { stdout } = await sandbox();

        expect(stdout).toContain('Starting Docker Desktop');
        expect(await read(path.join(root, 'log'))).toContain('open -a Docker');
        expect(await read(path.join(home, 'server'))).not.toBe('');
    });

    it('refuses a folder whose app cannot be served to a device', async () => {
        await put(app('next.config.ts'), 'export default {};\n');

        await expect(sandbox()).rejects.toMatchObject({ stderr: expect.stringContaining('merge main') });
    });

    it('refuses settings that point at a database off this Mac', async () => {
        await put(path.join(home, 'env'), SETTINGS.replace('127.0.0.1', 'db.example.com'));

        await expect(sandbox()).rejects.toMatchObject({ stderr: expect.stringContaining('local') });
        expect(await read(path.join(home, 'server'))).toBe('');
    });
});
