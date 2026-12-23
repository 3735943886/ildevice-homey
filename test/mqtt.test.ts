import assert from 'node:assert/strict';
import { createServer, type AddressInfo } from 'node:net';
import test from 'node:test';
import { Aedes } from 'aedes';
import mqtt from 'mqtt';
import type { Message } from '../src/core/index.ts';
import { brokerUrl, checkConnection, checkPrefixes, link, type Link } from '../src/mqtt/index.ts';

const DOC = { il: 0, id: 'd1', source: 'prod', props: { power: { type: 'binary', rw: true, role: 'on' } } };

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

function until<T>(find: () => T | undefined, what: string): Promise<T> {
  const deadline = Date.now() + 5000;
  return new Promise((resolve, reject) => {
    const look = () => {
      const found = find();
      if (found !== undefined) return resolve(found);
      if (Date.now() > deadline) return reject(new Error(`no ${what}`));
      setTimeout(look, 20);
    };
    look();
  });
}

async function producer(port: number, options: mqtt.IClientOptions = {}, sets_ = 'il/+/+/set'): Promise<{ client: mqtt.MqttClient; sets: string[] }> {
  const client = await mqtt.connectAsync(`mqtt://127.0.0.1:${port}`, { reconnectPeriod: 0, ...options });
  const sets: string[] = [];
  client.on('message', (topic, payload) => sets.push(`${topic} ${payload}`));
  await client.subscribeAsync(sets_, { qos: 1 });
  return { client, sets };
}

async function roundTrip(il: Link, heard: Message[], port: number): Promise<void> {
  const { client, sets } = await producer(port);
  try {
    await client.publishAsync('il/d1', JSON.stringify(DOC), { qos: 1, retain: true });
    await client.publishAsync('il/d1/power', 'true', { qos: 1, retain: true });
    await until(() => heard.find((m) => m.msg === 'value'), 'value');
    assert.deepEqual(heard.map((m) => m.msg), ['descriptor', 'value']);
    await il.send({ msg: 'command', id: 'il/d1', prop: 'power', value: false });
    assert.equal(await until(() => sets[0], 'command'), 'il/d1/power/set false');
    await assert.rejects(il.send({ msg: 'command', id: 'nope', prop: 'power', value: true }), /unknown device/);
  } finally {
    await client.endAsync();
  }
}

test('broker mode: a producer connects to the app', async () => {
  const port = await freePort();
  const heard: Message[] = [];
  const il = link({ mode: 'broker', host: '127.0.0.1', port }, { prefixes: ['il'], deliver: (m) => heard.push(m) });
  await il.start();
  try {
    assert.equal(il.status.connected, true);
    await roundTrip(il, heard, port);
  } finally {
    await il.stop();
  }
  assert.equal(il.status.connected, false);
});

test('broker mode: a username keeps others out', async () => {
  const port = await freePort();
  const il = link({ mode: 'broker', host: '127.0.0.1', port, username: 'u', password: 'p' }, { prefixes: ['il'], deliver: () => {} });
  await il.start();
  try {
    await assert.rejects(mqtt.connectAsync(`mqtt://127.0.0.1:${port}`, { reconnectPeriod: 0, username: 'u', password: 'x' }));
    const { client } = await producer(port, { username: 'u', password: 'p' });
    await client.endAsync();
  } finally {
    await il.stop();
  }
});

test('broker mode: a port in use fails start', async () => {
  const blocker = createServer();
  await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', resolve));
  const { port } = blocker.address() as AddressInfo;
  const il = link({ mode: 'broker', host: '127.0.0.1', port }, { prefixes: ['il'], deliver: () => {} });
  try {
    await assert.rejects(il.start(), /EADDRINUSE/);
    assert.match(il.status.error ?? '', /EADDRINUSE/);
  } finally {
    await new Promise<void>((resolve) => blocker.close(() => resolve()));
  }
});

test('client mode: retained state is replayed, commands go out', async () => {
  const port = await freePort();
  const broker = await Aedes.createBroker();
  const server = createServer(broker.handle);
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  const heard: Message[] = [];
  const il = link({ mode: 'client', url: `127.0.0.1:${port}` }, { prefixes: ['il'], deliver: (m) => heard.push(m) });
  try {
    // Published before the app connects: the value arrives only with its device's subscription.
    const { client, sets } = await producer(port);
    await client.publishAsync('il/d1', JSON.stringify(DOC), { qos: 1, retain: true });
    await client.publishAsync('il/d1/power', 'true', { qos: 1, retain: true });
    await il.start();
    await until(() => heard.find((m) => m.msg === 'value'), 'value');
    assert.deepEqual(heard.map((m) => m.msg), ['descriptor', 'value']);
    assert.equal(il.status.connected, true);
    await il.send({ msg: 'command', id: 'il/d1', prop: 'power', value: false });
    assert.equal(await until(() => sets[0], 'command'), 'il/d1/power/set false');
    await client.endAsync();
  } finally {
    await il.stop();
    await new Promise<void>((resolve) => broker.close(resolve));
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('two prefixes keep the same device id apart', async () => {
  const port = await freePort();
  const heard: Message[] = [];
  const il = link({ mode: 'broker', host: '127.0.0.1', port }, { prefixes: ['il/tuya', 'il/thinq'], deliver: (m) => heard.push(m) });
  await il.start();
  const { client, sets } = await producer(port, {}, 'il/+/+/+/set');
  try {
    for (const prefix of ['il/tuya', 'il/thinq']) {
      await client.publishAsync(`${prefix}/d1`, JSON.stringify(DOC), { qos: 1, retain: true });
      await client.publishAsync(`${prefix}/d1/power`, prefix === 'il/tuya' ? 'true' : 'false', { qos: 1 });
    }
    await client.publishAsync('il/d1', JSON.stringify(DOC), { qos: 1, retain: true });
    await client.publishAsync('il/tuya/_producer/prod', 'offline', { qos: 1, retain: true });
    await until(() => heard.find((m) => m.msg === 'presence'), 'presence');
    const ids = heard.map((m) => (m.msg === 'descriptor' ? `${(m.descriptor as { id: string; source: string }).id} ${(m.descriptor as { source: string }).source}`
      : m.msg === 'value' ? `${m.id} ${m.value}` : m.msg === 'presence' ? `${m.source} ${m.online}` : m.msg));
    assert.deepEqual(ids, ['il/tuya/d1 il/tuya/prod', 'il/tuya/d1 true', 'il/thinq/d1 il/thinq/prod', 'il/thinq/d1 false', 'il/tuya/prod false']);
    await il.send({ msg: 'command', id: 'il/thinq/d1', prop: 'power', value: true });
    assert.equal(await until(() => sets[0], 'command'), 'il/thinq/d1/power/set true');
    await assert.rejects(il.send({ msg: 'command', id: 'il/d1', prop: 'power', value: true }), /unknown device/);
  } finally {
    await client.endAsync();
    await il.stop();
  }
});

test('prefixes are checked', () => {
  assert.equal(checkPrefixes(['il']), null);
  assert.equal(checkPrefixes(['il/tuya', 'il/thinq', 'ilx']), null);
  assert.match(checkPrefixes([]) ?? '', /at least one/);
  assert.match(checkPrefixes(['il', 'il/tuya']) ?? '', /lies under/);
  assert.match(checkPrefixes(['il', 'il']) ?? '', /twice/);
  for (const bad of ['', '/il', 'il/', 'i+l', 'il/#', 'a//b']) assert.match(checkPrefixes([bad]) ?? '', /may not/);
});

test('connections are checked', () => {
  assert.equal(checkConnection({ mode: 'client', url: 'mqtt://h:1883' }), null);
  assert.match(checkConnection({ mode: 'client', url: 'http://h' }) ?? '', /mqtt:\/\//);
  assert.equal(checkConnection({ mode: 'client', url: '192.168.1.10' }), null);
  assert.equal(checkConnection({ mode: 'client', url: ' homey.local:1883 ' }), null);
  assert.match(checkConnection({ mode: 'client', url: '' }) ?? '', /no host/);
  assert.match(checkConnection({ mode: 'client', url: 'a b' }) ?? '', /not a host/);
  assert.equal(brokerUrl('192.168.1.10:1883'), 'mqtt://192.168.1.10:1883');
  assert.equal(brokerUrl('mqtts://h:8883'), 'mqtts://h:8883');
  assert.match(checkConnection({ mode: 'broker', host: '0.0.0.0', port: 443 }) ?? '', /1024/);
  assert.match(checkConnection({ mode: 'broker', host: '0.0.0.0', port: 1883, password: 'p' }) ?? '', /username/);
  assert.throws(() => link({ mode: 'broker', host: '0.0.0.0', port: 80 }, { prefixes: ['il'], deliver: () => {} }), /1024/);
});
