import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { checkCommand, parseDescriptor, type Value } from '../src/core/index.ts';
import { HOMEY_CLASSES, HOMEY_ICONS, homeyIcon, hueSaturationToRgb, planHomey, rgbToHueSaturation, type HomeyValue, type Write } from '../src/homey/index.ts';
import { checkPlan, checkValue, classes, ours } from './homey-lib.ts';
import { spec, specFiles } from './spec.ts';

const PERCENT = { type: 'number', unit: '%', min: 0, max: 100 };
const ON = { type: 'binary', rw: true, role: 'on' };

function rig(doc: object, options = {}) {
  const desc = parseDescriptor({ il: 0, id: 'd', ...doc });
  const plan = planHomey(desc, options);
  checkPlan(plan);
  const ids = plan.capabilities.map(({ id }) => id);
  const read = (values: Record<string, Value>): Record<string, HomeyValue> => Object.fromEntries(plan.capabilities.map((capability) => {
    const value = capability.read(new Map(Object.entries(values)));
    checkValue(capability.id, capability.options, value);
    return [capability.id, value];
  }));
  /** The writes, each of which the producer would accept. */
  const write = (changed: Record<string, HomeyValue>, values: Record<string, Value> = {}): Write[] => {
    const held = new Map(Object.entries(values));
    const control = plan.controls.find(({ capabilities }) => Object.keys(changed).every((id) => capabilities.includes(id)));
    assert.ok(control, Object.keys(changed).join());
    const writes = control.write(changed, held);
    for (const { prop, value } of writes) {
      const checked = checkCommand(desc, held, prop, value);
      assert.ok(checked.ok, `${prop}=${value}: ${JSON.stringify(checked)}`);
    }
    return writes;
  };
  const options_ = (id: string) => plan.capabilities.find((capability) => capability.id === id)!.options;
  return { plan, ids, read, write, options: options_ };
}

test('every specification descriptor plans to what Homey knows', () => {
  for (const file of specFiles('examples')) checkPlan(planHomey(parseDescriptor(spec(file)), { diagnostic: true, disabled: true }));
  for (const { descriptor } of spec('vectors/composites.json').cases) checkPlan(planHomey(parseDescriptor(descriptor)));
  checkPlan(planHomey(parseDescriptor(spec('vectors/commands.json').descriptor)));
});

test('the capability definitions are complete', () => {
  for (const [id, definition] of ours) {
    for (const field of ['type', 'title', 'getable', 'setable', 'uiComponent']) assert.ok(field in definition, `${id}.${field}`);
  }
});

test('every class is one Homey accepts', () => {
  assert.deepEqual([...HOMEY_CLASSES].filter((name) => !classes.has(name)), []);
});

test('a light', () => {
  const { plan, ids, read, write } = rig({
    kind: 'light',
    props: {
      pw: ON, br: { ...PERCENT, rw: true, role: 'brightness', min: 1, step: 1 },
      ct: { type: 'number', rw: true, role: 'color_temperature', unit: 'K', min: 2000, max: 6000, step: 100 },
      col: { type: 'text', rw: true, role: 'color' }, cm: { type: 'select', role: 'color_mode', options: ['white', 'color', 'scene'] },
    },
  });
  assert.equal(plan.class, 'light');
  assert.deepEqual(ids, ['onoff', 'dim', 'light_hue', 'light_saturation', 'light_temperature', 'light_mode']);
  assert.deepEqual(read({ pw: true, br: 50, ct: 2000, col: '#00ff00', cm: 'color' }),
    { onoff: true, dim: 0.5, light_hue: 1 / 3, light_saturation: 1, light_temperature: 1, light_mode: 'color' });
  assert.equal(read({ cm: 'scene' })['light_mode'], null);
  assert.equal(read({ ct: 6000 })['light_temperature'], 0);
  assert.deepEqual(write({ dim: 0.333 }), [{ prop: 'br', value: 33 }]);
  assert.deepEqual(write({ dim: 0.001 }), [{ prop: 'br', value: 1 }]);
  assert.deepEqual(write({ dim: 0 }), [{ prop: 'pw', value: false }]);
  assert.deepEqual(write({ light_temperature: 0.37 }), [{ prop: 'ct', value: 4500 }]);
  assert.deepEqual(write({ light_hue: 0, light_saturation: 1, light_mode: 'color' }), [{ prop: 'col', value: '#ff0000' }]);
  assert.deepEqual(write({ light_hue: 2 / 3 }, { col: '#ff0000' }), [{ prop: 'col', value: '#0000ff' }]);
  assert.deepEqual(write({ light_temperature: 1, light_mode: 'temperature' }), [{ prop: 'ct', value: 2000 }]);
  assert.deepEqual(write({ light_mode: 'temperature' }), [{ prop: 'ct', value: 4000 }]);
  assert.deepEqual(write({ light_mode: 'color' }, { col: '#123456' }), [{ prop: 'col', value: '#123456' }]);
});

test('colours convert back', () => {
  for (const color of ['#ff0000', '#00ff00', '#0000ff', '#ffff00', '#ff8800', '#ffffff', '#8800ff', '#00ffff']) {
    const { hue, saturation } = rgbToHueSaturation(color)!;
    assert.equal(hueSaturationToRgb(hue, saturation), color);
  }
  assert.equal(rgbToHueSaturation('red'), null);
});

test('covers', () => {
  const trigger = (role: string) => ({ type: 'trigger', role });
  const curtain = rig({ kind: 'cover', class: 'curtain', props: { pos: { ...PERCENT, rw: true, role: 'position' }, stop: trigger('stop'),
    st: { type: 'select', role: 'cover_state', options: ['opening', 'closed', 'stopped'] } } });
  assert.deepEqual([curtain.plan.class, ...curtain.ids], ['curtain', 'windowcoverings_state', 'windowcoverings_set']);
  assert.deepEqual(curtain.read({ pos: 25, st: 'opening' }), { windowcoverings_state: 'up', windowcoverings_set: 0.25 });
  assert.deepEqual(curtain.write({ windowcoverings_state: 'up' }), [{ prop: 'pos', value: 100 }]);
  assert.deepEqual(curtain.write({ windowcoverings_state: 'idle' }), [{ prop: 'stop' }]);
  assert.deepEqual(curtain.write({ windowcoverings_set: 0.5 }), [{ prop: 'pos', value: 50 }]);
  const garage = rig({ kind: 'cover', class: 'garage_door', props: { o: trigger('open'), c: trigger('close'),
    st: { type: 'select', role: 'cover_state', options: ['open', 'closed'] } } });
  assert.deepEqual([garage.plan.class, ...garage.ids], ['garagedoor', 'garagedoor_closed']);
  assert.deepEqual(garage.read({ st: 'closed' }), { garagedoor_closed: true });
  assert.deepEqual(garage.write({ garagedoor_closed: false }), [{ prop: 'o' }]);
  const fixed = rig({ kind: 'cover', props: { pos: { ...PERCENT, role: 'position' } } });
  assert.deepEqual(fixed.ids, ['windowcoverings_set']);
});

test('a climate, a humidifier and a fan', () => {
  const climate = rig({
    kind: 'climate', class: 'air_conditioner',
    props: {
      pw: ON, m: { type: 'select', rw: true, role: 'mode', options: ['cool', 'fan_only'] },
      t: { type: 'number', rw: true, role: 'target_temperature', unit: '°C', min: 16, max: 30, step: 0.5 },
      cur: { type: 'number', role: 'current_temperature', unit: '°C' }, sw: { type: 'binary', rw: true, role: 'swing_vertical' },
      act: { type: 'select', role: 'action', options: ['idle'] },
    },
  });
  assert.equal(climate.plan.class, 'airconditioning');
  assert.deepEqual(climate.ids, ['onoff', 'target_temperature', 'il_enum.m', 'il_switch.sw', 'measure_temperature', 'il_text.act']);
  assert.deepEqual(climate.options('target_temperature'), { min: 16, max: 30, step: 0.5, decimals: 1 });
  assert.deepEqual(climate.options('il_enum.m').values, [{ id: 'cool', title: { en: 'Cool' } }, { id: 'fan_only', title: { en: 'Fan only' } }]);
  assert.equal(climate.read({ m: 'unlisted' })['il_enum.m'], null);
  assert.deepEqual(climate.write({ target_temperature: 22.4 }), [{ prop: 't', value: 22.5 }]);
  const humid = rig({ kind: 'humidifier', class: 'dehumidifier', props: { pw: ON, th: { type: 'number', rw: true, role: 'target_humidity', unit: '%', min: 30, max: 70, step: 5 } } });
  assert.deepEqual([humid.plan.class, ...humid.ids], ['dehumidifier', 'onoff', 'target_humidity']);
  // Homey shows it as a percentage only with its range left at 0 to 1; the device's range applies on writing.
  assert.deepEqual(humid.options('target_humidity'), { step: 0.05 });
  assert.deepEqual(humid.write({ target_humidity: 0.57 }), [{ prop: 'th', value: 55 }]);
  assert.deepEqual(humid.write({ target_humidity: 0.1 }), [{ prop: 'th', value: 30 }]);
  assert.deepEqual(humid.write({ target_humidity: 0.95 }), [{ prop: 'th', value: 70 }]);
  const fan = rig({ kind: 'fan', props: { pw: ON, sp: { ...PERCENT, rw: true, role: 'speed', min: 1 }, o: { type: 'binary', rw: true, role: 'oscillate' } } });
  assert.deepEqual(fan.ids, ['onoff', 'fan_speed', 'oscillating']);
  assert.deepEqual(fan.write({ fan_speed: 0 }), [{ prop: 'sp', value: 1 }]);
});

test('locks, valves, alarms and vacuums', () => {
  assert.deepEqual(rig({ kind: 'lock', props: { l: { type: 'binary', rw: true, role: 'locked' }, s: { type: 'select', role: 'lock_state', options: ['jammed'] } } }).ids,
    ['locked', 'il_text.s']);
  // S-3: a lock that cannot be operated is only a state.
  assert.deepEqual(rig({ kind: 'lock', props: { l: { type: 'binary', role: 'locked' } } }).ids, ['il_flag.l']);
  assert.deepEqual(rig({ kind: 'valve', props: { v: { type: 'binary', rw: true, role: 'opened' } } }).ids, ['onoff']);
  const alarm = rig({ kind: 'alarm', props: { st: { type: 'select', role: 'alarm_state', options: ['disarmed', 'armed_home', 'triggered'] },
    h: { type: 'trigger', role: 'arm_home' }, n: { type: 'trigger', role: 'arm_night' }, a: { type: 'trigger', role: 'arm_away' }, x: { type: 'trigger', role: 'disarm' } } });
  assert.deepEqual(alarm.ids, ['homealarm_state', 'button.n', 'il_text.st']);
  assert.equal(alarm.read({ st: 'armed_home' })['homealarm_state'], 'partially_armed');
  assert.equal(alarm.read({ st: 'triggered' })['homealarm_state'], null);
  assert.deepEqual(alarm.write({ homealarm_state: 'armed' }), [{ prop: 'a' }]);
  assert.deepEqual(rig({ kind: 'vacuum', props: { s: { type: 'select', role: 'vacuum_state', options: ['docked'] }, go: { type: 'trigger', role: 'start' }, b: { type: 'number', role: 'battery', unit: '%' } } }).ids,
    ['button.go', 'measure_battery', 'il_text.s']);
});

test('a lock operated by its triggers (K-9)', () => {
  // Unlocked by a command, locks itself: unlocking works, locking fails without writing anything.
  const door = rig({ kind: 'lock', props: { lk: { type: 'binary', role: 'locked' },
    ls: { type: 'select', role: 'lock_state', options: ['locked', 'unlocked', 'jammed'] }, ul: { type: 'trigger', role: 'unlock' } } });
  assert.deepEqual(door.ids, ['locked', 'il_text.ls']);
  assert.deepEqual(door.write({ locked: false }), [{ prop: 'ul' }]);
  assert.throws(() => door.write({ locked: true }), /read_only/);
  assert.equal(door.read({ ls: 'unlocked', lk: true })['locked'], false);
  assert.equal(door.read({ ls: 'jammed', lk: true })['locked'], true);
  // Both triggers and no state: operated, its state unknown.
  const both = rig({ kind: 'lock', props: { l: { type: 'trigger', role: 'lock' }, u: { type: 'trigger', role: 'unlock' } } });
  assert.deepEqual(both.ids, ['locked']);
  assert.deepEqual(both.write({ locked: true }), [{ prop: 'l' }]);
  assert.equal(both.read({})['locked'], null);
  // A writable locked still writes, and a trigger takes precedence over it.
  const mixed = rig({ kind: 'lock', props: { lk: { type: 'binary', rw: true, role: 'locked' }, u: { type: 'trigger', role: 'unlock' } } });
  assert.deepEqual(mixed.write({ locked: true }), [{ prop: 'lk', value: true }]);
  assert.deepEqual(mixed.write({ locked: false }), [{ prop: 'u' }]);
});

test('a battery level warns of a low battery (L-6)', () => {
  const level = { type: 'select', class: 'battery', options: ['critical', 'low', 'medium', 'high'] };
  const vacuum = rig({ kind: 'vacuum', props: { s: { type: 'select', role: 'vacuum_state', options: ['docked'] }, lv: level } });
  assert.deepEqual(vacuum.ids, ['il_text.s', 'alarm_battery', 'il_text.lv']);
  assert.deepEqual(vacuum.read({ lv: 'low' }), { 'il_text.s': null, alarm_battery: true, 'il_text.lv': 'Low' });
  assert.equal(vacuum.read({ lv: 'medium' })['alarm_battery'], false);
  assert.equal(vacuum.read({ lv: 'empty' })['alarm_battery'], null);
  // A percentage already gives Homey its warning: the level's alarm keeps a suffix.
  const both = rig({ props: { b: { type: 'number', role: 'battery', unit: '%' }, lv: level } });
  assert.deepEqual(both.ids, ['measure_battery', 'alarm_battery.lv', 'il_text.lv']);
});

test('operation_state and remaining_time are registered roles', () => {
  const washer = rig({ kind: 'washer', props: {
    st: { type: 'select', role: 'operation_state', options: ['stopped', 'running', 'paused', 'error'] },
    left: { type: 'number', role: 'remaining_time', unit: 'min', class: 'duration' } } });
  assert.deepEqual(washer.ids, ['onoff', 'il_text.st', 'il_measure.left']);
  assert.equal(washer.read({ st: 'running' })['il_text.st'], 'Running');
  // Homey draws a device as on unless a boolean says otherwise: onoff is whether a cycle is under way, never set.
  assert.deepEqual(washer.options('onoff'), { title: { en: 'St' }, setable: false });
  assert.deepEqual(['stopped', 'running', 'paused', 'error', 'spinning'].map((st) => washer.read({ st }).onoff), [false, true, true, false, true]);
  assert.equal(washer.read({}).onoff, null);
  assert.equal(washer.plan.controls.length, 0);
  // A device that has a switch keeps it.
  const switched = rig({ kind: 'washer', props: { pw: ON, st: { type: 'select', role: 'operation_state', options: ['stopped', 'running'] } } });
  assert.deepEqual(switched.ids, ['onoff', 'il_text.st']);
  assert.equal(switched.read({ pw: false, st: 'running' }).onoff, false);
});

test('a kinded group has its own capabilities', () => {
  const { ids, options, write } = rig({
    kind: 'cover', groups: { light: { kind: 'light', label: 'Lamp' } },
    props: { pos: { ...PERCENT, rw: true, role: 'position' }, led: { ...ON, group: 'light' }, br: { ...PERCENT, rw: true, role: 'brightness', group: 'light' } },
  });
  assert.deepEqual(ids, ['windowcoverings_state', 'windowcoverings_set', 'onoff.light', 'dim.light']);
  assert.deepEqual(options('dim.light').title, { en: 'Lamp' });
  assert.deepEqual(write({ 'dim.light': 0 }), [{ prop: 'led', value: false }]);
});

test('plain properties, in order', () => {
  const doc = {
    kind: 'washer',
    props: {
      available: { type: 'binary', role: 'available' }, power: ON, door: { type: 'binary', class: 'door' }, busy: { type: 'binary', class: 'running' },
      left: { type: 'number', class: 'duration', unit: 'min' }, temp: { type: 'number', class: 'temperature', unit: '°C' },
      tempf: { type: 'number', class: 'temperature', unit: '°F' }, set: { type: 'number', rw: true, class: 'temperature', unit: '°C', min: -23, max: -15, step: 1 },
      setf: { type: 'number', rw: true, class: 'temperature', unit: '°F', min: -8, max: 5, step: 1 }, spin: { type: 'number', rw: true, min: 400, max: 1200, step: 200 },
      free: { type: 'number', rw: true }, course: { type: 'select', rw: true, options: ['a b', 'c'] }, stage: { type: 'select', options: ['rinse'] },
      note: { type: 'text' }, start: { type: 'trigger', label: 'Go' }, reset: { type: 'trigger', category: 'config' },
      lock: { type: 'binary', rw: true, category: 'config' }, code: { type: 'text', category: 'diagnostic' },
      click: { type: 'event', options: ['x'] }, pic: { type: 'image' }, air: { type: 'select', class: 'air_quality', options: ['good'] }, w: { type: 'number', class: 'power', unit: 'W' },
    },
  };
  const { ids, options, read, write } = rig(doc);
  assert.deepEqual(ids, [
    'onoff', 'target_temperature.set', 'il_number.setf', 'il_number.spin', 'il_measure.free', 'il_enum.course', 'button.start',
    'alarm_contact.door', 'il_flag.busy', 'il_measure.left', 'measure_temperature.temp', 'il_measure.tempf', 'il_text.stage', 'il_text.note',
    'level_aqi.air', 'measure_power', 'button.reset', 'il_switch.lock',
  ]);
  assert.deepEqual(options('button.reset'), { title: { en: 'Reset' }, maintenanceAction: true });
  assert.deepEqual(options('button.start'), { title: { en: 'Go' } });
  assert.deepEqual(options('il_number.spin'), { title: { en: 'Spin' }, min: 400, max: 1200, step: 200, decimals: 0 });
  assert.deepEqual(options('il_measure.left'), { title: { en: 'Left' }, units: { en: 'min' }, preventInsights: true });
  assert.equal(read({ stage: 'deep_rinse' })['il_text.stage'], 'Deep rinse');
  assert.equal(read({ air: 'odd' })['level_aqi.air'], null);
  assert.deepEqual(write({ 'il_number.spin': 1150 }), [{ prop: 'spin', value: 1200 }]);
  assert.deepEqual(write({ 'il_enum.course': 'a b' }), [{ prop: 'course', value: 'a b' }]);
  assert.deepEqual(write({ 'button.start': true }), [{ prop: 'start' }]);
  assert.equal(rig(doc, { diagnostic: true }).ids.at(-1), 'il_text.code');
});

test('a property not enabled by default is left out', () => {
  const doc = {
    props: {
      w: { type: 'number', class: 'power', unit: 'W' }, beep: { type: 'binary', rw: true, category: 'config', enabled_by_default: true },
      refresh: { type: 'number', rw: true, category: 'config', unit: 's', min: 0, max: 3600, step: 1, enabled_by_default: false },
    },
  };
  assert.deepEqual(rig(doc).ids, ['measure_power', 'il_switch.beep']);
  assert.deepEqual(rig(doc, { disabled: true }).ids, ['measure_power', 'il_switch.beep', 'il_number.refresh']);
});

test('a plug, a sensor and their readings', () => {
  const plug = rig({
    props: {
      available: { type: 'binary', role: 'available' }, switch_1: { type: 'binary', rw: true, class: 'outlet' },
      lock: { type: 'binary', rw: true, category: 'config' }, add_ele: { type: 'number', class: 'energy', unit: 'kWh', series: 'counter' },
      cur_current: { type: 'number', class: 'current', unit: 'mA' }, cur_voltage: { type: 'number', class: 'voltage', unit: 'V' },
      cur_power: { type: 'number', class: 'power', unit: 'W' },
    },
  });
  assert.equal(plug.plan.class, 'socket');
  assert.deepEqual(plug.ids, ['onoff', 'meter_power', 'measure_current.cur_current', 'measure_voltage.cur_voltage', 'measure_power', 'il_switch.lock']);
  assert.deepEqual(plug.read({ switch_1: true, cur_current: 1234, add_ele: 1.5 }),
    { onoff: true, meter_power: 1.5, 'measure_current.cur_current': 1.234, 'measure_voltage.cur_voltage': null, measure_power: null, 'il_switch.lock': null });
  assert.deepEqual(plug.write({ onoff: false }), [{ prop: 'switch_1', value: false }]);

  // Two outlets are a power strip: no one of them is the device's switch.
  const strip = rig({ props: { a: { type: 'binary', rw: true, class: 'outlet' }, b: { type: 'binary', rw: true, class: 'outlet' } } });
  assert.deepEqual([strip.plan.class, ...strip.ids], ['other', 'il_switch.a', 'il_switch.b']);

  const sensor = rig({
    props: {
      t: { type: 'number', class: 'temperature', unit: '°C' }, bat: { type: 'number', class: 'battery', unit: '%', category: 'diagnostic' },
      smoke: { type: 'binary', class: 'smoke' }, pir: { type: 'binary', class: 'motion' }, leak: { type: 'binary', class: 'moisture' },
      tamper: { type: 'binary', class: 'tamper', category: 'diagnostic' }, unit: { type: 'select', rw: true, category: 'config', options: ['c', 'f'] },
    },
  });
  assert.equal(sensor.plan.class, 'sensor');
  assert.deepEqual(sensor.ids, ['measure_battery', 'measure_temperature.t', 'alarm_smoke.smoke', 'alarm_motion.pir', 'alarm_water.leak', 'il_enum.unit']);
  assert.ok(rig({ props: { x: { type: 'binary', class: 'tamper', category: 'diagnostic' } } }, { diagnostic: true }).ids.includes('alarm_tamper.x'));
  // A kind keeps its class; a switch that is not a load's is no socket.
  assert.equal(rig({ kind: 'washer', props: { o: { type: 'binary', rw: true, class: 'outlet' } } }).plan.class, 'washer');
  assert.equal(rig({ props: { o: { type: 'binary', rw: true } } }).plan.class, 'other');
});

test('a slider never leaves what the property accepts', () => {
  const { write } = rig({ props: { odd: { type: 'number', rw: true, min: 1, max: 10, step: 4 }, fine: { type: 'number', rw: true, min: 0, max: 1, step: 0.1 } } });
  for (const at of [1, 4, 8, 9.9, 10]) write({ 'il_number.odd': at });
  assert.deepEqual(write({ 'il_number.odd': 10 }), [{ prop: 'odd', value: 9 }]);
  for (let i = 0; i <= 10; i += 1) write({ 'il_number.fine': i / 10 });
});

test('titles name the sub-unit', () => {
  const { options } = rig({ groups: { ch1: { label: 'Left' } }, props: { ch1_x: { type: 'binary', group: 'ch1' }, zone_y: { type: 'binary', group: 'other' } } });
  assert.deepEqual([options('il_flag.ch1_x').title, options('il_flag.zone_y').title], [{ en: 'Left x' }, { en: 'Other zone y' }]);
});

test('odd kinds, classes and names are harmless', () => {
  const { plan, ids } = rig({ kind: 'constructor', class: 'toString', props: { 'a.b': { type: 'binary' }, __proto__x: { type: 'number', class: 'constructor', unit: 'x' } } });
  assert.deepEqual([plan.class, ...ids], ['other', 'il_measure.__proto__x']);
});

test('the set and the measured temperature of a group are one thermostat', () => {
  const T = { type: 'number', unit: '°C', class: 'temperature' };
  const target = { ...T, rw: true, min: -23, max: -15, step: 1, group: 'freezer' };
  const measured = { ...T, group: 'freezer' };
  const { ids, read, write, options } = rig({ groups: { freezer: { label: 'Freezer' } }, props: { set_to: target, now: measured } });
  assert.deepEqual(ids, ['target_temperature.freezer', 'measure_temperature.freezer']);
  assert.deepEqual(read({ set_to: -18, now: -17 }), { 'target_temperature.freezer': -18, 'measure_temperature.freezer': -17 });
  assert.deepEqual(write({ 'target_temperature.freezer': -20 }), [{ prop: 'set_to', value: -20 }]);
  assert.equal(options('measure_temperature.freezer').title!.en, 'Freezer now');

  const idsOf = (props: object, more = {}) => rig({ props, ...more }).ids;
  assert.deepEqual(idsOf({ set_to: target }), ['target_temperature.set_to']);
  // Which of two it is, is not known.
  assert.deepEqual(idsOf({ set_to: target, a: measured, b: measured }),
    ['target_temperature.set_to', 'measure_temperature.a', 'measure_temperature.b']);
  // Outside a group nothing says that they belong together.
  assert.deepEqual(idsOf({ a: { ...target, group: undefined }, b: T }), ['target_temperature.a', 'measure_temperature.b']);
  // The name is another property's.
  assert.deepEqual(idsOf({ set_to: target, now: measured, freezer: T }),
    ['target_temperature.set_to', 'measure_temperature.now', 'measure_temperature.freezer']);
  // One that is not shown makes no pair.
  assert.deepEqual(idsOf({ set_to: target, now: { ...measured, category: 'diagnostic' } }), ['target_temperature.set_to']);
});

test('a device gets the icon of what it is, and the app ships every icon', () => {
  const icon = (doc: object) => {
    const desc = parseDescriptor({ il: 0, id: 'd', ...doc });
    return homeyIcon(desc, planHomey(desc));
  };
  assert.equal(icon({ kind: 'washer', props: {} }), 'washing-machine');
  assert.equal(icon({ kind: 'washer', class: 'dishwasher', props: {} }), 'dishwasher');
  assert.equal(icon({ kind: 'clothing_care', props: {} }), 'hanger');
  assert.equal(icon({ kind: 'dispenser', class: 'water_purifier', props: {} }), 'faucet');
  assert.equal(icon({ props: { m: { type: 'binary', class: 'motion' }, t: { type: 'number', unit: '°C', class: 'temperature' } } }), 'motion-sensor');
  assert.equal(icon({ props: { t: { type: 'number', unit: '°C', class: 'temperature' } } }), 'thermometer');
  assert.equal(icon({ kind: 'robot_arm', props: {} }), null);
  // Every class a device can have but `other` has one, and the app has its file.
  const kinds = ['light', 'cover', 'lock', 'valve', 'siren', 'switch', 'climate', 'humidifier', 'fan', 'alarm', 'vacuum', 'washer',
    'dryer', 'dishwasher', 'fridge', 'oven', 'microwave', 'cooktop', 'camera'];
  for (const kind of kinds) assert.ok(icon({ kind, props: {} }), kind);
  const dir = new URL('../app/drivers/il/assets/icons/', import.meta.url);
  for (const name of HOMEY_ICONS) assert.ok(existsSync(new URL(`${name}.svg`, dir)), name);
  assert.deepEqual(readdirSync(dir).filter((file) => file.endsWith('.svg')).map((file) => file.slice(0, -4)).sort(), [...HOMEY_ICONS].sort());
});
