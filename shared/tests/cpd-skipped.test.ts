/**
 * `scripts/cpd-skipped.sh` names the files the duplication gate never reads
 * (AFPP-261). The dangerous failures are silent ones: a false "no file is
 * skipped", or a listing pass that changes what the gate's exit code says. So
 * these run the real script, the real jscpd and the real duplication command
 * against planted files in a scratch directory.
 */
/* eslint-disable n/no-sync, security/detect-non-literal-fs-filename */
/* eslint-disable @typescript-eslint/restrict-template-expressions, @typescript-eslint/no-confusing-void-expression */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const SCRIPT = join(ROOT, 'scripts/cpd-skipped.sh');
const JSCPD_BIN = join(ROOT, 'node_modules/.bin');
const PATH_WITH_JSCPD = `${JSCPD_BIN}${delimiter}${process.env['PATH']}`;
const NONE_SKIPPED = 'no file is skipped';

// The repository's own manifest and config: the limits under test are the real ones.
const readJson = (file: string): unknown => JSON.parse(readFileSync(join(ROOT, file), 'utf8'));
const { scripts } = readJson('package.json') as {
  scripts: { dupes: string };
};
const { maxLines } = readJson('.jscpd.json') as { maxLines: number };

/** Lines that are all different, so no fixture is a clone by accident. */
const lines = (tag: string, count: number, padding = 0): string =>
  Array.from({ length: count }, (_, i) => {
    const hash = createHash('sha256').update(`${tag}${i}`).digest('hex');
    return `export const ${tag}${i} = '${hash}'; // ${'x'.repeat(padding)}`;
  }).join('\n') + '\n';

let tree: string;

const plant = (name: string, content: string): void => writeFileSync(join(tree, name), content);

const run = (command: string, path = PATH_WITH_JSCPD) => {
  const proc = spawnSync('/bin/sh', ['-c', command], {
    cwd: tree,
    encoding: 'utf8',
    env: { ...process.env, PATH: path },
  });
  return { status: proc.status, out: proc.stdout + proc.stderr };
};

const list = (path?: string) => run('bash scripts/cpd-skipped.sh', path);

/** Put a fake command first on PATH. */
const fake = (name: string, body: string, path = process.env['PATH']): string => {
  const bin = join(tree, 'fake-bin');
  mkdirSync(bin);
  writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(bin, name), 0o755);
  return `${bin}${delimiter}${path}`;
};

const fakeJscpd = (body: string): string => fake('jscpd', body);

/** A jscpd whose listing is exactly these lines. */
const listingJscpd = (...output: string[]): string =>
  fakeJscpd(`cat <<'LISTING'\n${output.join('\n')}\nLISTING`);

beforeEach(() => {
  tree = mkdtempSync(join(tmpdir(), 'cpd-skipped-'));
  mkdirSync(join(tree, 'scripts'));
  copyFileSync(SCRIPT, join(tree, 'scripts/cpd-skipped.sh'));
  copyFileSync(join(ROOT, '.jscpd.json'), join(tree, '.jscpd.json'));
  plant('ordinary.js', lines('ordinary', 60));
});

afterEach(() => rmSync(tree, { recursive: true, force: true }));

describe('cpd-skipped.sh', () => {
  it('names a file over maxLines, and only that file', () => {
    plant('tooLong.js', lines('long', maxLines + 50));
    const { status, out } = list();
    expect(status).toBe(0);
    expect(out).toContain('1 file(s) are NOT checked');
    expect(out).toContain('tooLong.js skipped! Code lines=');
    expect(out).not.toContain('ordinary.js');
  });

  it('names a file over maxSize', () => {
    plant('tooBig.js', lines('big', 300, 500));
    const { status, out } = list();
    expect(status).toBe(0);
    expect(out).toContain('tooBig.js skipped! Size more then limit');
  });

  it('says so when no file is skipped', () => {
    const { status, out } = list();
    expect(status).toBe(0);
    expect(out).toContain(NONE_SKIPPED);
    expect(out).not.toContain('WARNING');
  });

  it('leaves out a file under minLines', () => {
    plant('tiny.js', 'export const tiny = 1;\n');
    const { out } = list();
    expect(out).toContain(NONE_SKIPPED);
    expect(out).not.toContain('tiny.js');
  });

  it('keeps names with spaces, shell syntax and line breaks', () => {
    plant('a b $(touch pwned) "q".js', lines('odd', maxLines + 1));
    plant('two\nlines.js', lines('split', maxLines + 1));
    plant('-n *.js', lines('dash', maxLines + 1));
    const { out } = list();
    expect(out).toContain('3 file(s) are NOT checked');
    expect(out).toContain('a b $(touch pwned) "q".js skipped!');
    expect(out).toContain('lines.js skipped!');
    expect(out).toContain('-n *.js skipped!');
    expect(run('ls').out).not.toMatch(/^pwned$/m);
  });

  it('reads coloured output and strips control characters from names', () => {
    const skip = 'File a\\007b.js skipped! Code lines=2000 not in limits (5:1000)';
    const { out } = list(
      fakeJscpd(`printf '\\033[90m${skip}\\033[39m\\nFound 1 files to detect.\\n'`),
    );
    expect(out).toContain('  File ab.js skipped! Code lines=2000 not in limits (5:1000)\n');
  });

  it("respects the config's ignore list", () => {
    mkdirSync(join(tree, 'dist'));
    plant('dist/built.js', lines('built', maxLines + 50));
    expect(list().out).toContain(NONE_SKIPPED);
  });

  it('lists with the arguments it is given', () => {
    writeFileSync(join(tree, 'strict.json'), JSON.stringify({ maxLines: 40 }));
    const { out } = run('bash scripts/cpd-skipped.sh . --config strict.json');
    expect(out).toContain('ordinary.js skipped! Code lines=61');
  });

  it('warns, and still exits 0, when jscpd is missing', () => {
    const { status, out } = list('/usr/bin:/bin');
    expect(status).toBe(0);
    expect(out).toContain('WARNING: could not determine');
    expect(out).not.toContain(NONE_SKIPPED);
  });

  it('warns when the listing run fails', () => {
    const { status, out } = list(fakeJscpd('echo "Found 1 files to detect."; exit 3'));
    expect(status).toBe(0);
    expect(out).toContain('the listing run failed');
    expect(out).not.toContain(NONE_SKIPPED);
  });

  it('warns when the output has no file list, as on jscpd 5', () => {
    const { status, out } = list(fakeJscpd(`echo '{ "debug": true, "maxLines": 1000 }'`));
    expect(status).toBe(0);
    expect(out).toContain('WARNING: could not determine');
    expect(out).not.toContain(NONE_SKIPPED);
  });

  it('gives the error line, not the options dump, when the listing fails', () => {
    const { out } = list(
      fakeJscpd(
        `printf "Options:\\n  '**/yarn-error.log*',\\n  '**/error *',\\n\\033[31mSyntaxError: bad\\007 config\\033[39m\\n    at x\\n"; exit 1`,
      ),
    );
    expect(out).toContain('the listing run failed (SyntaxError: bad config).');
  });

  it('gives the first line when no line is an error', () => {
    const { out } = list(fakeJscpd('echo "boom" >&2; echo "more" >&2; exit 1'));
    expect(out).toContain('the listing run failed (boom).');
  });

  it('passes over the "Using config from" line of jscpd 5', () => {
    const { out } = list(
      fakeJscpd('echo "Using config from .jscpd.json"; echo "key must be a string"; exit 1'),
    );
    expect(out).toContain('the listing run failed (key must be a string).');
  });

  it('warns when it has no arguments and there is no .jscpd.json', () => {
    rmSync(join(tree, '.jscpd.json'));
    const { status, out } = list();
    expect(status).toBe(0);
    expect(out).toContain('there is no .jscpd.json');
    expect(out).not.toContain(NONE_SKIPPED);
  });

  it('takes a skip only from the end of a line', () => {
    const tail = '.md skipped! Format "markdown" does not included to supported formats.';
    const { out } = list(
      listingJscpd(
        `File a skipped! Size more then limit (1.2MB > 100kb)${tail}`,
        `File b skipped! Code lines=9999 not in limits (5:1000)${tail}`,
        'Found 2 files to detect.',
      ),
    );
    expect(out).toContain(NONE_SKIPPED);
  });

  it('takes the file-list line only from the start of a line', () => {
    const { out } = list(listingJscpd('File Found 1 files to detect.'));
    expect(out).toContain('printed no file list');
    expect(out).not.toContain(NONE_SKIPPED);
  });

  it('takes the file-list line only when nothing follows it', () => {
    const { out } = list(listingJscpd('Found 1 files to detect.md'));
    expect(out).toContain('printed no file list');
    expect(out).not.toContain(NONE_SKIPPED);
  });

  it('warns when the listing cannot be read', () => {
    const path = fake('awk', 'exit 2', PATH_WITH_JSCPD);
    const { status, out } = list(path);
    expect(status).toBe(0);
    expect(out).toContain('the listing could not be read');
    expect(out).not.toContain(NONE_SKIPPED);
  });
});

describe.each(['dupes'] as const)('npm run %s', (name) => {
  const gate = () => run(scripts[name]);

  beforeEach(() => plant('tooLong.js', lines('long', maxLines + 50)));

  it('names the skipped file and passes a tree with no clone', () => {
    const { status, out } = gate();
    expect(out).toContain('tooLong.js skipped! Code lines=');
    expect(status).toBe(0);
  });

  it('still exits 1 when duplication is over the threshold', () => {
    plant('copyA.js', lines('copy', 200));
    plant('copyB.js', lines('copy', 200));
    const { status, out } = gate();
    expect(out).toContain('tooLong.js skipped! Code lines=');
    expect(out).toContain('too many duplicates');
    expect(status).toBe(1);
  });
});
