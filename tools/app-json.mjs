// Write an app's app.json: its app.base.json with this library's capabilities and Flow cards, and a driver
// for each kind of device in app/drivers.json, beside the app's own `il` driver. A kind's driver is the `il`
// driver with a name, a picture and a pairing list of its own; the app's drivers/il/driver.js picks that
// list by the `drivers.json` left in the app.
// usage: node tools/app-json.mjs <assembled app> [<JSON file: the ids of the kinds the app has, default all>]
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const [out, only] = process.argv.slice(2);
const root = fileURLToPath(new URL('..', import.meta.url));
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (file, value) => fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);

const all = read(`${root}/app/drivers.json`);
const ids = only ? read(only) : Object.keys(all);
const unknown = ids.filter((id) => !Object.hasOwn(all, id));
if (unknown.length > 0) throw new Error(`not in app/drivers.json: ${unknown.join(', ')}`);
const kinds = Object.fromEntries(ids.map((id) => [id, all[id]]));

const base = read(`${out}/app.base.json`);
const [il] = base.drivers;
const icons = `${root}/app/drivers/il/assets/icons`;
fs.cpSync(icons, `${out}/drivers/il/assets/icons`, { recursive: true });
for (const [id, { name, classes, icon }] of Object.entries(kinds)) {
  const dir = `${out}/drivers/${id}`;
  const own = JSON.parse(JSON.stringify(il).replaceAll('/drivers/il/', `/drivers/${id}/`));
  base.drivers.push({ ...own, id, name, class: classes[0] });
  fs.cpSync(`${root}/app/drivers/${id}`, dir, { recursive: true });
  for (const file of ['device', 'driver']) fs.writeFileSync(`${dir}/${file}.js`, `"use strict";\nmodule.exports = require("../il/${file}.js");\n`);
  // Homey looks for icons in the assets of the driver of the device.
  fs.cpSync(icons, `${dir}/assets/icons`, { recursive: true });
  fs.copyFileSync(`${icons}/${icon}.svg`, `${dir}/assets/icon.svg`);
}
write(`${out}/drivers.json`, kinds);

const capabilities = Object.fromEntries(fs.readdirSync(`${root}/capabilities`)
  .map((file) => [file.slice(0, -5), read(`${root}/capabilities/${file}`)]));
const drivers = base.drivers.map(({ id }) => id).join('|');
const flow = JSON.parse(fs.readFileSync(`${root}/flow/flow.json`, 'utf8').replaceAll('driver_id=il', `driver_id=${drivers}`));
write(`${out}/app.json`, { ...base, capabilities, flow });
