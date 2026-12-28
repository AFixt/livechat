/**
 * Fixture test for the `suspected` secret-scan tier (issue #82, AC#6).
 *
 * The suspected tier's whole value is being a future-failure guard: it must
 * actually surface a detector hit that verification can't confirm, WITHOUT
 * blocking (exit 0). This test exercises the real `scripts/secret-scan.sh`
 * against a throwaway git repo so a regression that silently no-ops the tier
 * (or turns it into a blocking gate) fails CI.
 *
 * It is deliberately hermetic: it copies the script into a scratch repo that
 * contains ONLY a synthetic, high-entropy, AWS-shaped fake credential (randomly
 * generated at run time — never a real secret), so the assertions never depend
 * on the livechat repo's own contents.
 *
 * trufflehog is an external binary; when it is absent the suite skips with a
 * clear message, mirroring the script's own fallback.
 */
/*
 * This is a shell-integration test: it spins up throwaway git repos on disk and
 * invokes a bash script, so synchronous fs/child_process and computed temp
 * paths are intentional. Those two rules are disabled for this file only.
 */
/* eslint-disable n/no-sync, security/detect-non-literal-fs-filename */
import { execFileSync, spawnSync } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, describe, expect, it } from 'vitest';

const HERE = dirname(fileURLToPath(import.meta.url));

/** Walk up from `start` until the directory holding `scripts/secret-scan.sh`. */
function findRepoRoot(start: string): string {
  let dir = start;
  for (let i = 0; i < 8; i += 1) {
    if (existsSync(join(dir, 'scripts', 'secret-scan.sh'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error('could not locate scripts/secret-scan.sh from ' + start);
}

const REPO_ROOT = findRepoRoot(HERE);
const SCRIPT = join(REPO_ROOT, 'scripts', 'secret-scan.sh');

/** trufflehog is an optional external tool; skip cleanly when it is missing. */
function trufflehogAvailable(): boolean {
  const probe = spawnSync('trufflehog', ['--version'], { encoding: 'utf8' });
  return probe.status === 0 || probe.status === 1; // some versions exit 1 on --version
}

// Built from char codes rather than literals so the entropy scanner doesn't
// flag the alphabets themselves as secrets.
const UPPER = Array.from({ length: 26 }, (_, i) => String.fromCharCode(65 + i)).join('');
const DIGITS = Array.from({ length: 10 }, (_, i) => String(i)).join('');

/** `count` random characters from `from`, none of them taken twice. */
function draw(from: string, count: number): string[] {
  const pool = Array.from(from);
  return Array.from({ length: count }, () => pool.splice(randomInt(pool.length), 1).join(''));
}

/*
 * trufflehog silently drops an AWS pair whose key id contains a common word
 * (`TEST`, `CRON`, ...) or whose id or secret has too little entropy. Never
 * repeating a character keeps the entropy up.
 */

/**
 * A random AWS access-key id — matches the AKIA shape, not real. Digits and
 * letters alternate, so no two letters touch to spell a word.
 */
function fakeAwsAccessKeyId(): string {
  const digits = draw(DIGITS, 8);
  return `AKIA${draw(UPPER, 8)
    .map((letter, i) => `${digits.at(i) ?? ''}${letter}`)
    .join('')}`;
}

/** A random 40-char AWS-secret-shaped string — not a real secret. */
function fakeAwsSecret(): string {
  return draw(`${UPPER}${UPPER.toLowerCase()}${DIGITS}`, 40).join('');
}

const scratchDirs: string[] = [];

/**
 * Build a throwaway git repo containing `files`, drop in the real script, run
 * the given tier, and return the combined output + exit status.
 */
function runTierAgainst(
  files: Record<string, string>,
  tier: string,
  {
    fromWorktree = false,
    detachedFiles,
  }: { fromWorktree?: boolean; detachedFiles?: Record<string, string> } = {},
): { output: string; status: number | null } {
  const dir = mkdtempSync(join(tmpdir(), 'secret-scan-'));
  scratchDirs.push(dir);
  mkdirSync(join(dir, 'scripts'), { recursive: true });
  copyFileSync(SCRIPT, join(dir, 'scripts', 'secret-scan.sh'));
  for (const [name, contents] of Object.entries(files)) writeFileSync(join(dir, name), contents);

  // Git exports GIT_DIR / GIT_WORK_TREE / GIT_INDEX_FILE (and friends) to any
  // process it spawns from a hook. Inheriting them would point these fixture
  // commands at the *real* repository instead of the throwaway one below —
  // running this suite from a pre-push hook then rewrites the developer's
  // branch. Rebuild the env without them so `cwd` alone decides which repo
  // git touches.
  const GIT_ENV_KEYS = new Set([
    'GIT_DIR',
    'GIT_WORK_TREE',
    'GIT_INDEX_FILE',
    'GIT_COMMON_DIR',
    'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES',
    'GIT_NAMESPACE',
    'GIT_CEILING_DIRECTORIES',
  ]);
  const gitEnv: NodeJS.ProcessEnv = {
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !GIT_ENV_KEYS.has(k))),
    GIT_TERMINAL_PROMPT: '0',
  };

  const git = (args: string[], cwd: string = dir): void => {
    execFileSync('git', args, { cwd, env: gitEnv, stdio: 'ignore' });
  };
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 'fixture@example.test']);
  git(['config', 'user.name', 'fixture']);
  git(['add', '-A']);
  git(['commit', '-q', '-m', 'fixture']);

  // A linked worktree's `.git` is a pointer file, not a directory. Running the
  // script from one is how the pre-push gate runs in a worktree, which is the
  // shape the script once could not scan at all.
  let root = dir;
  if (fromWorktree) {
    root = mkdtempSync(join(tmpdir(), 'secret-scan-wt-'));
    scratchDirs.push(root);
    rmSync(root, { recursive: true, force: true });
    if (detachedFiles) {
      // A detached worktree's HEAD lives in its own per-worktree git dir, not
      // under refs/ in the common dir, so commits made there are reachable
      // from no ref the common dir holds. They are exactly what a push from
      // that worktree (`git push origin HEAD:<branch>`) sends.
      git(['worktree', 'add', '-q', '--detach', root]);
      for (const [name, contents] of Object.entries(detachedFiles)) {
        writeFileSync(join(root, name), contents);
      }
      git(['add', '-A'], root);
      git(['commit', '-q', '-m', 'detached fixture'], root);
    } else {
      git(['worktree', 'add', '-q', '-b', 'wt', root]);
    }
  }

  // Same reasoning as `gitEnv` above: the script shells out to git/trufflehog,
  // so it must not inherit the outer repository's git environment either.
  const run = spawnSync('bash', [join(root, 'scripts', 'secret-scan.sh'), tier], {
    cwd: root,
    encoding: 'utf8',
    env: gitEnv,
  });
  return { output: [run.stdout, run.stderr].join(''), status: run.status };
}

afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true });
});

const skip = !trufflehogAvailable();
if (skip) {
  console.warn('skip: trufflehog not installed — suspected-tier fixture test not run.');
}

describe('fake AWS credential pair', () => {
  it('has a shape that trufflehog does not filter out', () => {
    const key = fakeAwsAccessKeyId();
    expect(key).toMatch(/^AKIA(?:\d[A-Z]){8}$/);
    expect(new Set(key.slice(4)).size).toBe(16);
    expect(new Set(fakeAwsSecret()).size).toBe(40);
  });
});

describe.skipIf(skip)('secret-scan.sh suspected tier', () => {
  it('surfaces an unverified fake secret and still exits 0 (warn, not fail)', () => {
    const accessKey = fakeAwsAccessKeyId();
    const { output, status } = runTierAgainst(
      {
        'config.txt': `aws_access_key_id = ${accessKey}\naws_secret_access_key = ${fakeAwsSecret()}\n`,
      },
      'suspected',
    );
    // Warn tier must never block, even when it finds something.
    expect(status).toBe(0);
    // The finding must actually be surfaced (the tier is not a silent no-op).
    expect(output).toMatch(/Found (unverified|unknown) result/i);
    expect(output).toContain('Detector Type: AWS');
    // The exact synthetic key we planted was reported — proves discrimination.
    expect(output).toContain(accessKey);
    expect(output).toMatch(/"unverified_secrets": *1/);
  }, 60_000);

  it('reports no finding for clean input (and exits 0)', () => {
    const { output, status } = runTierAgainst(
      { 'readme.txt': 'just some ordinary prose with no credentials in it\n' },
      'suspected',
    );
    expect(status).toBe(0);
    expect(output).not.toMatch(/Found (unverified|unknown) result/i);
    expect(output).not.toContain('Detector Type:');
    expect(output).toMatch(/"unverified_secrets": *0/);
  }, 60_000);
});

describe.skipIf(skip)('secret-scan.sh run from a linked git worktree', () => {
  it('scans the repository and surfaces a planted fake secret (suspected tier)', () => {
    const accessKey = fakeAwsAccessKeyId();
    const { output, status } = runTierAgainst(
      {
        'config.txt': `aws_access_key_id = ${accessKey}\naws_secret_access_key = ${fakeAwsSecret()}\n`,
      },
      'suspected',
      { fromWorktree: true },
    );
    expect(output).not.toContain('error running scan');
    expect(status).toBe(0);
    expect(output).toContain(accessKey);
    expect(output).toMatch(/"unverified_secrets": *1/);
  }, 60_000);

  it('scans a commit that exists only on the detached HEAD of the worktree', () => {
    const accessKey = fakeAwsAccessKeyId();
    const { output, status } = runTierAgainst(
      { 'readme.txt': 'just some ordinary prose with no credentials in it\n' },
      'suspected',
      {
        fromWorktree: true,
        detachedFiles: {
          'config.txt': `aws_access_key_id = ${accessKey}\naws_secret_access_key = ${fakeAwsSecret()}\n`,
        },
      },
    );
    expect(output).not.toContain('error running scan');
    expect(status).toBe(0);
    expect(output).toContain(accessKey);
    expect(output).toMatch(/"unverified_secrets": *1/);
  }, 60_000);

  it('runs the blocking verified tier to completion on clean input (exit 0)', () => {
    const { output, status } = runTierAgainst(
      { 'readme.txt': 'just some ordinary prose with no credentials in it\n' },
      'verified',
      { fromWorktree: true },
    );
    expect(output).not.toContain('error running scan');
    expect(output).toMatch(/finished scanning/);
    expect(status).toBe(0);
  }, 60_000);
});
