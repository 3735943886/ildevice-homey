import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkCommand, CommandError, composites, DescriptorError, IlModel, parseDescriptor, TopicMapping, type Message } from '../src/core/index.ts';

const DOC = {
  il: 0, id: 'd1', source: 'prod', kind: 'light', label: 'Lamp',
  props: {
    available: { type: 'binary', role: 'available' },
    power: { type: 'binary', rw: true, role: 'on' },
    level: { type: 'number', rw: true, min: 0, max: 10, step: 2 },
    go: { type: 'trigger' },
    click: { type: 'event', options: ['single'] },
    mode: { type: 'select', options: ['a'] },
  },
};

function rig() {
  const heard: string[] = [];
  const model = new IlModel({
    described: (device, previous) => heard.push(`described ${device.desc.id} ${previous ? 'again' : 'new'}`),
    removed: (id) => heard.push(`removed ${id}`),
    changed: (_, prop, value) => heard.push(`${prop.name}=${value}`),
    available: (_, available) => heard.push(available ? 'up' : 'down'),
    event: (_, prop, kind, data) => heard.push(`event ${prop.name} ${kind}${Object.keys(data).length ? ' ' + JSON.stringify(data) : ''}`),
    rejected: (_, { prop, code }) => heard.push(`rejected ${prop} ${code}`),
  });
  const invalid: string[] = [];
  const mapping = new TopicMapping('il', (message) => model.receive(message), (topic) => invalid.push(topic));
  const publish = (topic: string, payload: string, retain = true) => mapping.receive({ topic, payload, retain });
  const describe = (doc: object = DOC, topic = 'il/d1') => publish(topic, JSON.stringify(doc));
  const take = () => heard.splice(0);
  return { model, mapping, publish, describe, take, invalid };
}

test('a descriptor sets up a device and values follow', () => {
  const { model, describe, publish, take } = rig();
  describe();
  assert.deepEqual(take(), ['described d1 new']);
  assert.equal(model.devices.get('d1')!.available, false);
  publish('il/d1/power', 'true');
  publish('il/d1/available', 'true');
  publish('il/d1/power', 'true');
  assert.deepEqual(take(), ['power=true', 'available=true', 'up']);
  publish('il/d1/power', '');
  publish('il/d1/available', 'false');
  assert.deepEqual(take(), ['power=null', 'available=false', 'down']);
  publish('il/d1/mode', 'unlisted');
  assert.deepEqual(take(), ['mode=unlisted']);
});

test('a device without an availability property is available', () => {
  const { model } = rig();
  model.receive({ msg: 'descriptor', descriptor: { il: 0, id: 'x', props: {} } });
  assert.equal(model.devices.get('x')!.available, true);
});

test('a value published before its descriptor arrives with it, an event does not', () => {
  const { describe, publish, take } = rig();
  publish('il/d1/power', 'true');
  publish('il/d1/click', 'single');
  publish('il/d1/level', '4', false);
  describe();
  assert.deepEqual(take(), ['described d1 new', 'power=true']);
  publish('il/d1/click', 'single', false);
  publish('il/d1/click', 'single', false);
  assert.deepEqual(take(), ['event click single', 'event click single']);
});

test('an event that declares data arrives as one JSON object (M-16, V-6)', () => {
  const { describe, publish, take } = rig();
  describe({ ...DOC, props: { ...DOC.props, door: { type: 'event', options: ['unlocked', 'locked'], data: {
    method: { type: 'select', options: ['fingerprint', 'card'] }, user: { type: 'text' }, slot: { type: 'number' } } } } });
  take();
  publish('il/d1/door', JSON.stringify({ kind: 'unlocked', data: { method: 'fingerprint', user: 'Mum', secret: 'x', slot: 'two' } }), false);
  publish('il/d1/door', '{"kind":"locked"}', false);
  publish('il/d1/door', JSON.stringify({ kind: 'unlocked', data: { method: 'face' } }), false);
  // Chosen by the descriptor: a bare kind or broken JSON is no occurrence; a retained one is old (M-3).
  publish('il/d1/door', 'locked', false);
  publish('il/d1/door', '{"kind":', false);
  publish('il/d1/door', '{"kind":"locked"}', true);
  // Without data the bare kind is still the form.
  publish('il/d1/click', 'single', false);
  assert.deepEqual(take(), ['event door unlocked {"method":"fingerprint","user":"Mum"}', 'event door locked',
    'event door unlocked', 'event click single']);
});

test('a kept value follows later live updates', () => {
  const { describe, publish, take } = rig();
  describe();
  publish('il/d1/power', 'true');
  publish('il/d1/power', 'false', false);
  publish('il/d1', '');
  take();
  describe();
  assert.deepEqual(take(), ['described d1 new', 'power=false']);
});

test('reset forgets kept payloads', () => {
  const { describe, publish, mapping, take } = rig();
  publish('il/d1/power', 'true');
  mapping.reset();
  describe();
  assert.deepEqual(take(), ['described d1 new']);
});

test('an identical descriptor changes nothing; a new one drops redefined and removed values', () => {
  const { model, describe, publish, take } = rig();
  describe();
  publish('il/d1/power', 'true');
  publish('il/d1/level', '4');
  take();
  describe();
  assert.deepEqual(take(), []);
  const { mode: _, ...props } = DOC.props;
  publish('il/d1/level', '');
  describe({ ...DOC, props: { ...props, level: { type: 'text' } } });
  assert.deepEqual(take(), ['level=null', 'described d1 again']);
  assert.deepEqual([...model.devices.get('d1')!.values], [['power', true]]);
});

test('the /descriptor path, moved topics and removal', () => {
  const { model, mapping, describe, publish, take } = rig();
  describe({ ...DOC, 'x-mqtt': { state: 'a/{id}/{prop}', set: 'a/{id}/{prop}/set' } }, 'il/d1/descriptor');
  publish('il/d1/power', 'true');
  publish('a/d1/power', 'false');
  assert.deepEqual(take(), ['described d1 new', 'power=false']);
  assert.ok(mapping.topics('d1').includes('a/d1/power') && !mapping.topics('d1').includes('a/d1/go'));
  publish('a/d1/available', 'true');
  assert.deepEqual(mapping.publication(model.command('d1', 'power', 'on')), { topic: 'a/d1/power/set', payload: 'true' });
  publish('il/d1/descriptor', '');
  publish('a/d1/power', 'true');
  assert.equal(take().at(-1), 'removed d1');
  assert.deepEqual(mapping.topics('d1'), []);
});

test('an unusable descriptor is reported and keeps the known device', () => {
  const { model, publish, describe, invalid } = rig();
  describe();
  for (const bad of ['{', '[]', '{"il":0,"id":"d1"}', JSON.stringify({ ...DOC, id: 'other' })]) publish('il/d1', bad);
  assert.equal(invalid.length, 4);
  assert.deepEqual([...model.devices.keys()], ['d1']);
  assert.throws(() => model.receive({ msg: 'descriptor', descriptor: 1 }), DescriptorError);
});

test('presence covers every device of its source', () => {
  const { describe, publish, take } = rig();
  publish('il/_producer/prod', 'offline');
  describe();
  publish('il/d1/available', 'true');
  assert.deepEqual(take(), ['described d1 new', 'available=true']);
  publish('il/_producer/prod', 'online');
  publish('il/_producer/other', 'offline');
  assert.deepEqual(take(), ['up']);
});

test('commands are checked before they are sent', () => {
  const { model, mapping, describe, publish } = rig();
  const code = (run: () => unknown) => {
    try { run(); return null; } catch (error) { return (error as CommandError).code; }
  };
  assert.equal(code(() => model.command('d1', 'power', true)), 'unknown_device');
  describe();
  assert.equal(code(() => model.command('d1', 'power', true)), 'unavailable');
  publish('il/d1/available', 'true');
  assert.equal(code(() => model.command('d1', 'level', 3)), 'bad_step');
  assert.equal(code(() => model.command('d1', 'mode', 'a')), 'read_only');
  assert.deepEqual(model.command('d1', 'go'), { msg: 'command', id: 'd1', prop: 'go' });
  assert.deepEqual(mapping.publication(model.command('d1', 'go')), { topic: 'il/d1/go/set', payload: '' });
  assert.deepEqual(mapping.publication(model.command('d1', 'level', '4')), { topic: 'il/d1/level/set', payload: '4' });
});

test('rejects reach the device, in any shape', () => {
  const { describe, publish, take } = rig();
  describe();
  take();
  publish('il/d1/reject', '{"prop":"level","code":"out_of_range"}', false);
  publish('il/d1/reject', 'no', false);
  publish('il/d1/reject', 'null', false);
  assert.deepEqual(take(), ['rejected level out_of_range', 'rejected  ', 'rejected  ']);
});

test('messages that do not fit are ignored', () => {
  const { model, describe, publish, take } = rig();
  describe();
  take();
  for (const message of [
    { msg: 'value', id: 'd1', prop: 'go', value: true }, { msg: 'value', id: 'd1', prop: 'click', value: 'single' },
    { msg: 'value', id: 'd1', prop: 'power', value: 'on' }, { msg: 'value', id: 'nope', prop: 'power', value: true },
    { msg: 'event', id: 'd1', prop: 'power', kind: 'x' }, { msg: 'absent', id: 'd1', prop: 'nope' }, { msg: 'future' },
  ]) model.receive(message as Message);
  publish('il/d1/level', 'NaN');
  publish('il/d1/power', 'perhaps');
  publish('other/d1/power', 'true');
  publish('il/_hidden', JSON.stringify({ ...DOC, id: '_hidden' }));
  assert.deepEqual(take(), []);
});

test('names that JavaScript objects treat specially are ordinary properties', () => {
  const { model, describe, publish, take } = rig();
  publish('il/d1/__proto__', 'x');
  describe(JSON.parse('{"il":0,"id":"d1","props":{"__proto__":{"type":"text"},"constructor":{"type":"binary"}}}'));
  publish('il/d1/constructor', 'true');
  assert.deepEqual(take(), ['described d1 new', '__proto__=x', 'constructor=true']);
  assert.throws(() => model.command('d1', 'toString', 1), (error: CommandError) => error.code === 'unknown_property');
});

test('fields of the wrong shape are ignored, an unreadable requires is never satisfied', () => {
  const desc = parseDescriptor({
    il: 'x', id: 'd', label: 3, kind: 'light', groups: { g: null, h: { label: 'H' } },
    props: {
      a: { type: 'text', rw: true, min: 1, options: ['x'], category: 'other' }, b: { type: 'future' }, c: null,
      d: { type: 'number', unit: 'µg/m³', min: '1' }, e: { type: 'image', rw: true, content_type: 'text/html' },
      f: { type: 'trigger', requires: { prop: 'a' } },
    },
  });
  assert.deepEqual([...desc.props.keys()], ['a', 'd', 'e', 'f']);
  assert.deepEqual([desc.il, desc.label, desc.groups.size, desc.groupLabels.get('h')], [0, null, 0, 'H']);
  assert.deepEqual([desc.props.get('a')!.min, desc.props.get('a')!.options.length], [null, 0]);
  assert.deepEqual([desc.props.get('d')!.unit, desc.props.get('d')!.min], ['μg/m³', null]);
  assert.deepEqual([desc.props.get('e')!.writable, desc.props.get('e')!.contentType], [false, 'image/png']);
  const model = new IlModel();
  model.receive({ msg: 'descriptor', descriptor: { il: 0, id: 'd', props: { f: { type: 'trigger', requires: { prop: 'a' } } } } });
  assert.throws(() => model.command('d', 'f'), (error: CommandError) => error.code === 'requires_unmet');
  assert.deepEqual(composites(desc), []);
});

test('a long number-like command value is checked in linear time', () => {
  const desc = parseDescriptor({ il: 0, id: 'd', props: { n: { type: 'number', rw: true } } });
  const started = Date.now();
  assert.deepEqual(checkCommand(desc, new Map(), 'n', `9${'99'.repeat(100_000)}x`), { ok: false, code: 'invalid_value' });
  assert.deepEqual(checkCommand(desc, new Map(), 'n', '12.5e2'), { ok: true, value: 1250 });
  assert.ok(Date.now() - started < 500);
});
