import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { TopicMapping } from '../src/core/index.ts';
import type { CapabilityOptions, HomeyValue } from '../src/homey/index.ts';
import { fromText, Hub, type HomeyDevice, type PairEntry } from '../src/runtime/index.ts';
import { parseDescriptor } from '../src/core/index.ts';
// @ts-expect-error -- plain JavaScript
import { FakeProducer } from './fake.mjs';
import { checkPlan, checkValue } from './homey-lib.ts';
import { planHomey } from '../src/homey/index.ts';

/** Homey as it behaves on a real device: refuses what is not there, replaces options, stores a command after the listener. */
class FakeHomey implements HomeyDevice {
  id: string;
  klass = 'other';
  caps: string[] = [];
  options = new Map<string, CapabilityOptions>();
  values = new Map<string, HomeyValue>();
  available = true;
  failing = new Set<string>();
  calls: string[] = [];
  #listeners = new Map<string, (values: Record<string, HomeyValue>) => Promise<void>>();
  constructor(id: string, entry?: PairEntry) {
    this.id = id;
    if (!entry) return;
    this.klass = entry.class;
    this.caps = [...entry.capabilities];
    this.options = new Map(Object.entries(entry.capabilitiesOptions));
  }
  getData() { return { id: this.id }; }
  getClass() { return this.klass; }
  async setClass(name: string) { this.calls.push('class'); this.klass = name; }
  getCapabilities() { return [...this.caps]; }
  hasCapability(id: string) { return this.caps.includes(id); }
  async addCapability(id: string) {
    this.calls.push(`add ${id}`);
    if (this.failing.has(id)) throw new Error('refused');
    this.caps.push(id);
  }
  async removeCapability(id: string) {
    this.calls.push(`remove ${id}`);
    this.caps = this.caps.filter((each) => each !== id);
    this.values.delete(id);
  }
  getCapabilityOptions(id: string) {
    const options = this.options.get(id);
    if (!options) throw new Error('none');
    return options;
  }
  async setCapabilityOptions(id: string, options: CapabilityOptions) { this.calls.push(`options ${id}`); this.options.set(id, options); }
  getCapabilityValue(id: string) { return this.values.get(id) ?? null; }
  async setCapabilityValue(id: string, value: HomeyValue) {
    assert.ok(this.hasCapability(id), id);
    await null;
    checkValue(id, this.options.get(id) ?? {}, value);
    this.values.set(id, value);
  }
  registerCapabilityListener(id: string, listener: (value: HomeyValue) => Promise<void>) {
    assert.ok(this.hasCapability(id), id);
    this.#listeners.set(id, (values) => listener(values[id]!));
  }
  registerMultipleCapabilityListener(ids: string[], listener: (values: Record<string, HomeyValue>) => Promise<void>) {
    for (const id of ids) this.#listeners.set(id, listener);
  }
  getAvailable() { return this.available; }
  async setAvailable() { this.available = true; }
  async setUnavailable() { this.available = false; }
  async user(values: Record<string, HomeyValue>) {
    const listener = this.#listeners.get(Object.keys(values)[0]!);
    assert.ok(listener, `${Object.keys(values)[0]} has a listener`);
    await listener(values);
    for (const [id, value] of Object.entries(values)) this.values.set(id, value);
  }
}

class FakeFlow {
  cards = new Map<string, any>();
  fired: { card: string; tokens: any; state: any }[] = [];
  #card(id: string) {
    const card = this.cards.get(id) ?? {
      auto: new Map(),
      registerRunListener(run: unknown) { this.run = run; },
      registerArgumentAutocompleteListener(name: string, listener: unknown) { this.auto.set(name, listener); },
      trigger: async (_: unknown, tokens: object, state: object) => { this.fired.push({ card: id, tokens, state }); },
    };
    this.cards.set(id, card);
    return card;
  }
  getDeviceTriggerCard(id: string) { return this.#card(id); }
  getConditionCard(id: string) { return this.#card(id); }
  getActionCard(id: string) { return this.#card(id); }
}

function rig() {
  const log: string[] = [];
  const hub: Hub = new Hub({
    send: (command) => { const { topic, payload } = mapping.publication(command)!; fake.receive(topic, payload); },
    log: (...message) => log.push(message.join(' ')),
    icon: (name) => `/icons/${name}.svg`,
  });
  const mapping = new TopicMapping('fake', (message) => hub.receive(message), (_, error) => { throw error; });
  const fake = new FakeProducer('fake', (publication: any) => mapping.receive(publication));
  const flow = new FakeFlow();
  hub.registerFlow(flow);
  const pair = async (id: string) => {
    const homey = new FakeHomey(id, hub.pairList().find(({ data }) => data.id === id));
    await hub.attach(homey);
    return homey;
  };
  return { hub, mapping, fake, flow, log, pair };
}
const settled = () => sleep(1200);

test('every simulated device pairs and needs nothing more', async () => {
  const { hub, fake, log, pair } = rig();
  fake.start();
  assert.equal(hub.pairList().length, 6);
  // Each simulated device is a kind with an icon.
  assert.deepEqual(hub.pairList().filter(({ icon }) => !icon?.match(/^\/icons\/[a-z-]+\.svg$/)), []);
  for (const { data } of hub.pairList()) {
    checkPlan(planHomey(hub.model.devices.get(data.id)!.desc));
    const homey = await pair(data.id);
    assert.deepEqual(homey.calls, [], data.id);
    assert.equal(homey.available, true);
    for (const id of homey.caps.filter((each) => !each.startsWith('button.'))) {
      assert.ok(homey.values.has(id) || id.startsWith('light_mode'), `${data.id} ${id}`);
    }
  }
  assert.deepEqual(log, []);
});

test('a device restored before its producer appears', async () => {
  const { fake, pair } = rig();
  const homey = await pair('fake-ac');
  assert.equal(homey.available, false);
  fake.start();
  await sleep(20);
  assert.equal(homey.available, true);
  assert.equal(homey.klass, 'airconditioning');
  assert.equal(homey.values.get('target_temperature'), 24);
});

test('commands, and what the device makes of them', async () => {
  const { fake, pair } = rig();
  fake.start();
  const lab = await pair('fake-lab');
  await lab.user({ 'il_number.needs_power': 55 });
  assert.equal(lab.values.get('il_number.needs_power'), 55);
  await lab.user({ 'il_number.clamped': 90 });
  await lab.user({ 'il_switch.refused': true });
  await settled();
  assert.equal(lab.values.get('il_number.clamped'), 50);
  assert.equal(lab.values.get('il_switch.refused'), false);
  await lab.user({ onoff: false });
  await assert.rejects(lab.user({ 'il_number.needs_power': 60 }), /current state/);
  await lab.user({ 'button.offline': true });
  await sleep(20);
  assert.equal(lab.available, false);
  await assert.rejects(lab.user({ onoff: true }), /not available/);
});

test('a changed descriptor changes only what it must', async () => {
  const { fake, pair } = rig();
  fake.start();
  const lab = await pair('fake-lab');
  await lab.user({ 'button.redefine': true });
  await sleep(20);
  assert.deepEqual(lab.calls, ['add il_enum.extra', 'options il_enum.extra']);
  assert.equal(lab.values.get('il_enum.extra'), 'two');
  await lab.user({ 'il_enum.extra': 'three' });
  await lab.user({ 'button.redefine': true });
  await sleep(20);
  assert.equal(lab.calls.at(-1), 'remove il_enum.extra');
  await lab.user({ 'button.redefine': true });
  await sleep(20);
  await lab.user({ 'il_enum.extra': 'one' }); // listened to again
  assert.equal(lab.values.get('il_enum.extra'), 'one');
});

test('a capability this Homey refuses does not stop the others', async () => {
  const { hub, fake, log } = rig();
  fake.start();
  const hood = new FakeHomey('fake-hood');
  hood.failing.add('fan_speed');
  await hub.attach(hood);
  assert.equal(hood.caps.includes('fan_speed'), false);
  await hood.user({ onoff: false });
  assert.deepEqual(log, ['fake-hood: add fan_speed: refused']);
});

test('a colour is one command', async () => {
  const { fake, pair } = rig();
  fake.start();
  const light = await pair('fake-light');
  await light.user({ light_hue: 1 / 3, light_saturation: 1 });
  await settled();
  assert.equal(light.values.get('light_mode'), 'color');
  assert.ok(Math.abs(Number(light.values.get('light_hue')) - 1 / 3) < 0.01);
  await light.user({ light_temperature: 1 });
  await settled();
  assert.equal(light.values.get('light_mode'), 'temperature');
});

test('removed and back', async () => {
  const { mapping, hub, fake, pair } = rig();
  fake.start();
  const homey = await pair('fake-fridge');
  mapping.receive({ topic: 'fake/fake-fridge', payload: '', retain: true });
  await sleep(20);
  assert.equal(homey.available, false);
  assert.ok(homey.caps.length > 5, 'its capabilities stay');
  fake.start();
  await sleep(20);
  assert.equal(homey.available, true);
  hub.detach(homey);
  mapping.receive({ topic: 'fake/fake-fridge/eco', payload: 'false', retain: true });
  await sleep(20);
  assert.equal(homey.values.get('il_switch.eco'), true);
});

test('Flow cards', async () => {
  const { fake, flow, pair } = rig();
  fake.start();
  const device = await pair('fake-fridge');
  const lab = await pair('fake-lab');
  assert.equal(flow.fired.length, 0); // what it reports first is no change
  const run = (card: string, args: object, state?: object) => flow.cards.get(card).run({ device, ...args }, state);
  await run('il_set', { property: { id: 'threshold' }, value: ' 150 ' });
  await run('il_set', { property: { id: 'ice_plus' }, value: 'Rapid' });
  assert.deepEqual(flow.fired.filter(({ card }) => card === 'il_changed').map(({ card, tokens, state }) => [card, state.property, tokens.value]),
    [['il_changed', 'threshold', '150'], ['il_changed', 'ice_plus', 'rapid']]);
  assert.equal(await run('il_changed', { property: { id: 'threshold' } }, { property: 'threshold' }), true);
  assert.equal(await run('il_changed', { property: { id: 'eco' } }, { property: 'threshold' }), false);
  assert.equal(await run('il_is', { property: { id: 'ice_plus' }, value: 'RAPID' }), true);
  assert.equal(await run('il_is', { property: { id: 'eco' }, value: 'off' }), false);
  await assert.rejects(run('il_set', { property: { id: 'fridge_target' }, value: '99' }), /out of range/);
  await assert.rejects(run('il_set', { property: { id: 'ice_plus' }, value: 'nope' }), /does not accept/);
  await assert.rejects(run('il_set', { property: { id: 'freezer_temperature' }, value: '1' }), /cannot be changed/);
  flow.fired.length = 0;
  await run('il_press', { device: lab, property: { id: 'ring' } });
  assert.deepEqual(flow.fired, [{ card: 'il_event', tokens: { kind: 'single', data: '' }, state: { event: 'button', kind: 'single' } }]);
  const state = flow.fired[0]!.state;
  for (const [kind, expected] of [['', true], ['single', true], ['double', false]]) {
    assert.equal(await run('il_event', { event: { id: 'button' }, kind: { id: kind } }, state), expected);
  }
  const auto = (card: string, name: string, query: string, args: object = {}) => flow.cards.get(card).auto.get(name)(query, { device: lab, ...args });
  assert.deepEqual((await auto('il_press', 'property', 'RAISE')).map(({ id }: any) => id), ['ring']);
  assert.deepEqual((await auto('il_event', 'kind', '', { event: { id: 'button' } })).map(({ id }: any) => id), ['', 'single', 'double']);
  assert.ok(!(await auto('il_set', 'property', '')).some(({ id }: any) => id === 'ring' || id === 'occupied'));
});

test('Flow cards by type of property', async () => {
  const { fake, flow, pair } = rig();
  fake.start();
  const device = await pair('fake-fridge');
  const card = (id: string) => flow.cards.get(id);
  const run = (id: string, args: object, state?: object) => card(id).run({ device, ...args }, state);
  const list = async (id: string, name = 'property', args: object = {}) => (await card(id).auto.get(name)('', { device, ...args })).map((item: any) => item.id);
  const last = (id: string) => flow.fired.filter((each) => each.card === id).at(-1)!;

  await run('il_switch_to', { property: { id: 'eco' }, state: 'off' });
  assert.equal(await run('il_switched', { property: { id: 'eco' }, state: 'off' }, last('il_switched').state), true);
  assert.equal(await run('il_switched', { property: { id: 'eco' }, state: 'on' }, last('il_switched').state), false);
  assert.equal(await run('il_switched', { property: { id: 'door' }, state: 'off' }, last('il_switched').state), false);
  assert.equal(await run('il_is_on', { property: { id: 'eco' } }), false);

  const ice = { id: 'ice_plus' };
  await run('il_choose', { property: ice, value: { id: 'rapid' } });
  assert.deepEqual(last('il_became').tokens, { value: 'rapid', previous: 'off' });
  for (const [value, expected] of [['', true], ['rapid', true], ['on', false]]) {
    assert.equal(await run('il_became', { property: ice, value: { id: value } }, last('il_became').state), expected);
  }
  assert.equal(await run('il_option_is', { property: ice, value: { id: 'rapid' } }), true);

  const threshold = { id: 'threshold' };
  const crossed = (id: string, value: number) => run(id, { property: threshold, value }, last(id).state);
  await run('il_set_number', { property: threshold, value: 150 }); // from 100
  assert.deepEqual(last('il_number_changed').tokens, { value: 150, previous: 100 });
  assert.deepEqual([await crossed('il_rose', 99), await crossed('il_rose', 100), await crossed('il_rose', 149), await crossed('il_rose', 150)], [false, true, true, false]);
  assert.ok(!flow.fired.some(({ card: id }) => id === 'il_fell'));
  assert.deepEqual([await run('il_above', { property: threshold, value: 149 }), await run('il_above', { property: threshold, value: 150 })], [true, false]);
  await run('il_set_number', { property: threshold, value: 100 });
  assert.deepEqual([await crossed('il_fell', 100), await crossed('il_fell', 101), await crossed('il_fell', 150), await crossed('il_fell', 151)], [false, true, true, false]);
  await assert.rejects(run('il_set_number', { property: { id: 'fridge_target' }, value: 99 }), /out of range/);

  assert.deepEqual(await list('il_switched'), ['door', 'express_freeze', 'eco']);
  assert.deepEqual(await list('il_switch_to'), ['express_freeze', 'eco']);
  assert.ok((await list('il_rose')).includes('filter') && !(await list('il_set_number')).includes('filter'));
  assert.deepEqual(await list('il_became', 'value', { property: ice }), ['', 'off', 'on', 'rapid']);
  assert.deepEqual(await list('il_choose', 'value', { property: ice }), ['off', 'on', 'rapid']);
  assert.deepEqual(await list('il_choose', 'value'), [], 'no property chosen yet');
});

test('Flow cards for online and offline', async () => {
  const flow = new FakeFlow();
  const hub = new Hub({ send() {} });
  hub.registerFlow(flow);
  const heard = () => flow.fired.splice(0).map(({ card }) => card).filter((card) => card.endsWith('connected'));
  const say = (id: string, value: boolean) => hub.receive({ msg: 'value', id, prop: 'available', value });
  const presence = (online: boolean) => hub.receive({ msg: 'presence', source: 's', online });
  for (const id of ['own', 'plain', 'down']) {
    hub.receive({ msg: 'descriptor', descriptor: { il: 0, id, source: 's', props: { power: { type: 'binary' },
      ...(id !== 'plain' && { available: { type: 'binary', role: 'available' } }) } } });
    await hub.attach(new FakeHomey(id, hub.pairList().find(({ data }) => data.id === id)));
  }
  say('own', true);
  say('down', false);
  presence(true);
  assert.deepEqual(heard(), [], 'what is said first is no change');
  const online = (id: string) => flow.cards.get('il_is_online').run({ device: { getData: () => ({ id }) } });
  assert.deepEqual([await online('own'), await online('plain'), await online('down')], [true, true, false]);
  say('down', true);
  assert.deepEqual(heard(), ['il_connected']);
  say('down', false);
  assert.deepEqual(heard(), ['il_disconnected']);
  presence(false);
  assert.deepEqual(heard(), ['il_disconnected', 'il_disconnected'], 'not the one that was offline already');
  presence(true);
  assert.deepEqual(heard(), ['il_connected', 'il_connected']);

  const late = new FakeFlow();
  const other = new Hub({ send() {} });
  other.registerFlow(late);
  other.receive({ msg: 'descriptor', descriptor: { il: 0, id: 'plain', source: 's', props: { power: { type: 'binary' } } } });
  await other.attach(new FakeHomey('plain'));
  other.receive({ msg: 'presence', source: 's', online: false });
  assert.deepEqual(late.fired, [], 'offline since before the start');
  other.receive({ msg: 'presence', source: 's', online: true });
  assert.deepEqual(late.fired.map(({ card }) => card), ['il_connected']);
});

test('the Flow definitions are the cards the hub registers', () => {
  const { flow } = rig();
  const definitions = JSON.parse(readFileSync(new URL('../flow/flow.json', import.meta.url), 'utf8'));
  const all = [...definitions.triggers, ...definitions.conditions, ...definitions.actions];
  assert.equal(new Set(all.map(({ id }) => id)).size, all.length);
  assert.deepEqual(all.map(({ id }) => id).sort(), [...flow.cards.keys()].sort());
  for (const card of all) {
    const auto = card.args.filter(({ type }: any) => type === 'autocomplete').map(({ name }: any) => name);
    assert.deepEqual(auto.sort(), [...flow.cards.get(card.id).auto.keys()].sort(), card.id);
  }
});

test('typed text', () => {
  const { props } = parseDescriptor({ il: 0, id: 'd', props: {
    b: { type: 'binary' }, n: { type: 'number' }, s: { type: 'select', options: ['a_b', 'A_B'] }, t: { type: 'text' } } });
  assert.equal(fromText(props.get('b')!, ' Yes'), true);
  assert.equal(fromText(props.get('n')!, ''), '');
  assert.equal(fromText(props.get('n')!, '-1.5'), -1.5);
  assert.equal(fromText(props.get('s')!, 'A_B'), 'A_B');
  assert.equal(fromText(props.get('s')!, 'a b'), 'a_b');
  assert.equal(fromText(props.get('t')!, ' x '), ' x ');
});
