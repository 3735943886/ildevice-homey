// The app's drivers by kind of device: app/drivers.json and what goes with it.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import Module, { createRequire } from 'node:module';
import { test } from 'node:test';
import { HOMEY_CLASSES, HOMEY_ICONS } from '../src/homey/index.ts';
import { Hub } from '../src/runtime/index.ts';

const at = (path: string) => new URL(`../${path}`, import.meta.url);
const table: Record<string, { name: { en: string; ko: string }; classes: string[]; icon: string }> =
  JSON.parse(readFileSync(at('app/drivers.json'), 'utf8'));

test('each class has one driver, with its images, its icon and its line in the README', () => {
  const classes = Object.values(table).flatMap((driver) => driver.classes);
  // Any IL device has the rest: a camera's pictures are not shown, so it is not announced as supported.
  assert.deepEqual([...classes, 'camera', 'other'].sort(), [...HOMEY_CLASSES].sort());
  assert.deepEqual(readdirSync(at('app/drivers')).sort(), ['il', ...Object.keys(table)].sort());
  const readme = readFileSync(at('README.md'), 'utf8').split('\n');
  const icons = Object.values(table).map(({ icon }) => icon);
  assert.equal(new Set(icons).size, icons.length, 'the App Store wants different images');
  for (const [id, { name, classes: own, icon }] of Object.entries(table)) {
    assert.ok(HOMEY_ICONS.has(icon), icon);
    for (const size of ['small', 'large', 'xlarge']) assert.ok(existsSync(at(`app/drivers/${id}/assets/images/${size}.png`)), `${id} ${size}`);
    const end = `| ${own.map((each) => `\`${each}\``).join(', ')} |`;
    assert.ok(readme.some((line) => line.startsWith(`| ${name.en} | `) && line.endsWith(end)), `README: ${id}`);
  }
});

test('a driver lists its kind, `il` lists all, neither what is paired', async () => {
  const resolve = (Module as any)._resolveFilename;
  (Module as any)._resolveFilename = (request: string, ...rest: unknown[]) => (request === 'homey' ? 'homey' : resolve(request, ...rest));
  const require = createRequire(import.meta.url);
  require.cache['homey'] = { id: 'homey', filename: 'homey', loaded: true, exports: { Driver: class {} } } as any;
  const Driver = require('../app/drivers/il/driver.js');
  const hub = new Hub({ send() {} });
  let mode = 'none';
  const list = async (id: string) => {
    const homey = { app: { hub, connection: () => ({ mode }) }, __: (key: string) => key };
    return (await Object.assign(new Driver(), { id, homey }).onPairListDevices()).map(({ data }: any) => data.id);
  };
  await assert.rejects(list('light'), /pair\.notConfigured/);
  mode = 'client';
  await assert.rejects(list('il'), /pair\.none$/);
  for (const [id, more] of Object.entries({ lamp: { kind: 'light' }, shade: { kind: 'cover', class: 'blind' }, robot: { kind: 'robot_arm' } })) {
    hub.receive({ msg: 'descriptor', descriptor: { il: 0, id, ...more, props: { power: { type: 'binary', rw: true, role: 'on' } } } });
  }
  assert.deepEqual(await list('light'), ['lamp']);
  assert.deepEqual(await list('cover'), ['shade']);
  assert.deepEqual(await list('il'), ['lamp', 'shade', 'robot']);
  await assert.rejects(list('washer'), /pair\.noneOfKind/);
  const paired: any = new Proxy({ getData: () => ({ id: 'lamp' }), getCapabilities: () => [] } as any, { get: (own, key) => own[key] ?? (() => undefined) });
  await hub.attach(paired);
  assert.deepEqual(await list('il'), ['shade', 'robot']);
  await assert.rejects(list('light'), /pair\.noneOfKind/);
  hub.detach(paired);
  assert.deepEqual(await list('light'), ['lamp']);
});
