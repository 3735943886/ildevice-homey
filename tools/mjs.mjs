// Rename a built package's .js modules to .mjs, with its relative imports and package.json exports:
// Homey Pro's app runtime does not honour a nested package.json "type": "module".
// usage: node tools/mjs.mjs <directory>...
import fs from 'node:fs';
import path from 'node:path';

const relative = /((?:from|import)\s*\(?\s*["'](?:\.{1,2}\/)[^"']*?)\.js(["'])/g;

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules') walk(file);
    } else if (entry.name.endsWith('.js')) {
      fs.writeFileSync(`${file.slice(0, -3)}.mjs`, fs.readFileSync(file, 'utf8').replace(relative, '$1.mjs$2'));
      fs.unlinkSync(file);
    }
  }
}

for (const dir of process.argv.slice(2)) {
  walk(dir);
  const manifest = path.join(dir, 'package.json');
  if (!fs.existsSync(manifest)) continue;
  const pkg = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  if (pkg.exports) pkg.exports = JSON.parse(JSON.stringify(pkg.exports).replace(/\.js"/g, '.mjs"'));
  if (typeof pkg.main === 'string') pkg.main = pkg.main.replace(/\.js$/, '.mjs');
  fs.writeFileSync(manifest, `${JSON.stringify(pkg, null, 2)}\n`);
}
