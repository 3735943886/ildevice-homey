// The ildevice specification's files at the commit this library is tested against
// (package.json `ildevice.commit`), from a checkout at $ILDEVICE or ../ildevice.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('..', import.meta.url);
const { ildevice } = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));
const checkout = process.env['ILDEVICE'] ?? fileURLToPath(new URL('../ildevice', root));

export const spec = (path: string): any =>
  JSON.parse(execFileSync('git', ['-C', checkout, 'show', `${ildevice.commit}:${path}`], { encoding: 'utf8' }));
export const specFiles = (path: string): string[] =>
  execFileSync('git', ['-C', checkout, 'ls-tree', '--name-only', ildevice.commit, `${path}/`], { encoding: 'utf8' })
    .split('\n').filter((name) => name.endsWith('.json'));
