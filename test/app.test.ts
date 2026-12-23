// The MQTT app (app/app.js) on a stand-in for the Homey SDK, whose App has read-only `log` and
// `error` methods as the real one: assigning either throws.
import assert from 'node:assert/strict';
import Module, { createRequire, register } from 'node:module';
import { createServer, type AddressInfo } from 'node:net';
import test from 'node:test';

class App {
  homey: unknown;
  constructor(homey: unknown) {
    this.homey = homey;
  }
}
for (const name of ['log', 'error']) Object.defineProperty(App.prototype, name, { value() {}, writable: false });
Object.freeze(App.prototype);

const resolve = (Module as any)._resolveFilename;
(Module as any)._resolveFilename = function (request: string, ...rest: unknown[]) {
  return request === 'homey' ? 'homey' : resolve.call(this, request, ...rest);
};
// In a Homey build the library sits in the app's node_modules; here, its sources.
const src = new URL('../src/', import.meta.url).href;
register(`data:text/javascript,${encodeURIComponent(`export async function resolve(specifier, context, next) {
  const match = /^ildevice-homey\\/(\\w+)$/.exec(specifier);
  return match ? next(${JSON.stringify(src)} + match[1] + '/index.ts', context) : next(specifier, context);
}`)}`);
const require = createRequire(import.meta.url);
require.cache['homey'] = { id: 'homey', filename: 'homey', loaded: true, exports: { App } } as any;
const MqttApp = require('../app/app.js');

function homey() {
  const settings = new Map<string, unknown>();
  return {
    settings: { get: (key: string) => settings.get(key), set: (key: string, value: unknown) => settings.set(key, value) },
    i18n: { getLanguage: () => 'ko' },
    cloud: { getLocalAddress: async () => '192.168.1.5:80' },
    // Every Flow card, with whatever it is asked to do done.
    // Not thenable: `await` would wait on a card for ever.
    flow: new Proxy({}, { get: (_, key) => (key === 'then' ? undefined : () => new Proxy({}, { get: (__, name) => (name === 'then' ? undefined : () => Promise.resolve()) })) }),
  };
}

test('settings save, and a failed connection shows in the status', { timeout: 20_000 }, async () => {
  const app = new MqttApp(homey());
  // A port already taken: the broker cannot start.
  const taken = createServer();
  await new Promise<void>((done) => taken.listen(0, '127.0.0.1', done));
  try {
    await app.onInit();
    const first = await app.status();
    assert.deepEqual(first.link, { connected: false });
    assert.equal(first.address, '192.168.1.5');
    assert.equal((await app.configure({ mode: 'none', prefixes: 'il\nil2' })).connection.mode, 'none');
    const { port } = taken.address() as AddressInfo;
    await assert.rejects(app.configure({ mode: 'broker', host: '127.0.0.1', port, prefixes: 'il' }));
    const { connection, link } = await app.status();
    assert.equal(connection.mode, 'broker');
    assert.equal(link.connected, false);
    assert.equal(typeof link.error, 'string');
  } finally {
    await app.onUninit();
    taken.close();
  }
});
