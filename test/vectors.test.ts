import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  checkCommand, composites, decodeState, encodeCommand, messageValue, parseDescriptor, presenceTopic, rejectTopic,
  setTopic, stateTopic, TopicMapping, validDeviceId, type Prop, type Value,
} from '../src/core/index.ts';
import { spec, specFiles } from './spec.ts';

const propOf = (type: string, extra: object = {}): Prop =>
  parseDescriptor({ il: 0, id: 'd', props: { p: { type, ...extra } } }).props.get('p')!;

const commands = spec('vectors/commands.json');
for (const { name, state, prop, value, expect } of commands.cases) {
  test(`command: ${name}`, () => {
    const checked = checkCommand(parseDescriptor(commands.descriptor), new Map(Object.entries(state) as [string, Value][]), prop, value);
    assert.deepEqual(checked, 'reject' in expect ? { ok: false, code: expect.reject } : { ok: true, value: expect.accept });
  });
}

for (const { name, descriptor, composites: wanted, no_composite: none } of spec('vectors/composites.json').cases) {
  test(`composite: ${name}`, () => {
    const formed = composites(parseDescriptor(descriptor));
    assert.equal(formed.length, wanted.length);
    for (const want of wanted) {
      const found = formed.find(({ kind, group }) => kind === want.kind && group === want.group);
      assert.ok(found, `${want.kind} of ${want.group}`);
      const roles = Object.fromEntries([...found.roles].map(([role, prop]) => [role, prop.name]));
      for (const [role, prop] of Object.entries(want.roles)) assert.equal(roles[role], prop);
      const allowed: Record<string, string> = { ...want.roles, ...want.optional };
      for (const [role, prop] of Object.entries(roles)) assert.equal(allowed[role], prop, `${role} may be used`);
    }
    for (const { kind } of none) assert.ok(!formed.some((composite) => composite.kind === kind));
  });
}

const wire = spec('vectors/wire-values.json');
const jsonValue = (type: string, value: any): any => (type === 'image' && value !== null ? new Uint8Array(Buffer.from(value, 'base64')) : value);
const payloadOf = (type: string, payload: string): string | Uint8Array => (type === 'image' ? new Uint8Array(Buffer.from(payload, 'base64')) : payload);
for (const { type, payload, value } of wire.state_decode) {
  test(`decode ${type} ${JSON.stringify(payload)}`, () => {
    assert.deepEqual(decodeState(propOf(type), payloadOf(type, payload)), jsonValue(type, value));
  });
}
for (const { type, value, payload } of wire.write_encode) {
  test(`encode ${type} ${JSON.stringify(value)}`, () => {
    assert.equal(encodeCommand({ msg: 'command', id: 'd', prop: 'p', value }), payload);
  });
}
// The producer's side, as far as the same checks serve it.
for (const { type, payload, value } of wire.write_decode) {
  test(`write ${type} ${JSON.stringify(payload)}`, () => {
    const desc = parseDescriptor({ il: 0, id: 'd', props: { p: { type, rw: true, options: ['jet'] } } });
    assert.deepEqual(checkCommand(desc, new Map(), 'p', payload), { ok: true, value });
  });
}
test('an image in a message is base64', () => {
  assert.deepEqual(Buffer.from(messageValue(propOf('image'), 'iVBORw0KGgo=') as Uint8Array).toString('base64'), 'iVBORw0KGgo=');
});

const topics = spec('vectors/topics.json');
for (const { name, il_prefix: prefix, descriptor, state, set, reject } of topics.layouts) {
  test(`topics: ${name}`, () => {
    const desc = parseDescriptor(descriptor);
    for (const [prop, topic] of Object.entries(state)) assert.equal(stateTopic(desc, prefix, prop), topic);
    for (const [prop, topic] of Object.entries(set)) assert.equal(setTopic(desc, prefix, prop), topic);
    assert.equal(rejectTopic(desc, prefix), reject);
  });
}
test('presence topics', () => {
  for (const { il_prefix: prefix, source, topic } of topics.presence) {
    assert.equal(presenceTopic(prefix, source), topic);
    const got: unknown[] = [];
    new TopicMapping(prefix, (message) => got.push(message)).receive({ topic, payload: 'offline', retain: true });
    assert.deepEqual(got, [{ msg: 'presence', source, online: false }]);
  }
});
test('device ids', () => {
  for (const id of topics.device_ids.valid) assert.ok(validDeviceId(id), id);
  for (const id of topics.device_ids.invalid) assert.ok(!validDeviceId(id), id);
});

test('the example descriptors parse whole', () => {
  const files = specFiles('examples');
  assert.ok(files.length > 0);
  for (const file of files) {
    const doc = spec(file);
    assert.deepEqual([...parseDescriptor(doc).props.keys()], Object.keys(doc.props), file);
  }
});
