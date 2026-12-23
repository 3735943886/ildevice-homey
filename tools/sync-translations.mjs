// Copy the ildevice-translations catalog into the app, unedited, with its licence as the app's.
// usage: node tools/sync-translations.mjs [checkout, default ../ildevice-translations]
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const checkout = resolve(process.argv[2] ?? join(root, '../ildevice-translations'));
const git = (...args) => execFileSync('git', ['-C', checkout, ...args], { encoding: 'utf8' }).trim();
if (git('status', '--porcelain')) throw new Error(`${checkout} has uncommitted changes: copy a commit`);

const to = join(root, 'app/translations');
rmSync(to, { recursive: true, force: true });
mkdirSync(to);
for (const file of readdirSync(join(checkout, 'translations'))) copyFileSync(join(checkout, 'translations', file), join(to, file));
copyFileSync(join(checkout, 'COPYING'), join(root, 'app/LICENSE'));
const source = { repository: 'https://github.com/3735943886/ildevice-translations', commit: git('rev-parse', 'HEAD') };
writeFileSync(join(to, 'SOURCE.json'), `${JSON.stringify(source, null, 2)}\n`);
console.log(`copied ${source.commit}`);
