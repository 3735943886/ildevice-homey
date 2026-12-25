#!/usr/bin/env bash
# Assemble the MQTT app in a directory outside this repository (inside, the Homey CLI tries to copy
# the repository into the app): the built library, its MQTT dependencies, and app.json.
# usage: app/build.sh <empty or earlier output directory>
set -euo pipefail
out=$(realpath -m "${1:?output directory}")
cd "$(dirname "$0")/.."
case $out/ in "$PWD"/*) echo "$out is inside the repository" >&2; exit 1;; esac
if [ -d "$out" ] && [ -n "$(ls -A "$out")" ] && [ ! -f "$out/app.base.json" ]; then echo "$out is something else" >&2; exit 1; fi
rm -rf dist "$out"
npm run -s build
mkdir -p "$out"
cp -r app/. "$out"
rm "$out/build.sh"
OUT=$out node -e '
const fs = require("fs"), { OUT } = process.env;
const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const library = read("package.json");
const app = read(OUT + "/package.json");
app.dependencies = Object.fromEntries(["aedes", "mqtt"].map((name) => [name, library.peerDependencies[name]]));
fs.writeFileSync(OUT + "/package.json", JSON.stringify(app, null, 2) + "\n");
const capabilities = Object.fromEntries(fs.readdirSync("capabilities").map((file) => [file.slice(0, -5), read("capabilities/" + file)]));
// A driver for each kind of device in drivers.json: the `il` driver with a name, a picture and a pairing list of its own.
const base = read("app/app.base.json"), [il] = base.drivers, kinds = read("app/drivers.json");
const own = (id, value) => JSON.parse(JSON.stringify(value).replaceAll("/drivers/il/", `/drivers/${id}/`));
for (const [id, { name, classes, icon }] of Object.entries(kinds)) {
  const dir = `${OUT}/drivers/${id}`;
  base.drivers.push({ ...own(id, il), id, name, class: classes[0] });
  for (const file of ["device", "driver"]) fs.writeFileSync(`${dir}/${file}.js`, `"use strict";\nmodule.exports = require("../il/${file}.js");\n`);
  // Homey looks for icons in the assets of the driver of the device.
  fs.cpSync(`${OUT}/drivers/il/assets/icons`, `${dir}/assets/icons`, { recursive: true });
  fs.copyFileSync(`${dir}/assets/icons/${icon}.svg`, `${dir}/assets/icon.svg`);
}
const flow = JSON.parse(JSON.stringify(read("flow/flow.json")).replaceAll("driver_id=il", "driver_id=" + base.drivers.map(({ id }) => id).join("|")));
fs.writeFileSync(OUT + "/app.json", JSON.stringify({ ...base, capabilities, flow }, null, 2) + "\n");
'
(cd "$out" && npm install --omit=dev --no-audit --no-fund --silent)
# The library, where Node looks for it; copied, because a linked directory is not packed.
lib=$out/node_modules/ildevice-homey
mkdir -p "$lib"
cp -r package.json LICENSE dist capabilities flow "$lib"
node tools/mjs.mjs "$lib"
OUT=$out node -e '
const fs = require("fs"), { OUT } = process.env;
const app = JSON.parse(fs.readFileSync(OUT + "/package.json", "utf8"));
app.dependencies["ildevice-homey"] = JSON.parse(fs.readFileSync("package.json", "utf8")).version;
fs.writeFileSync(OUT + "/package.json", JSON.stringify(app, null, 2) + "\n");
'
