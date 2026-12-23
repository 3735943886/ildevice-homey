// Simulated devices that speak the MQTT mapping in this process, as an embedded producer does.
const number = (unit, min, max, step, more = {}) => ({ type: 'number', rw: true, unit, min, max, step, ...more });
const sensor = (unit, more = {}) => ({ type: 'number', unit, ...more });
const select = (options, more = {}) => ({ type: 'select', rw: true, options, ...more });
const state = (options, more = {}) => ({ type: 'select', options, ...more });
const toggle = (more = {}) => ({ type: 'binary', rw: true, ...more });
const flag = (more = {}) => ({ type: 'binary', ...more });

const WASHER_OPTIONS = ['child_lock', 'pre_wash', 'turbo_wash', 'steam', 'steam_softener', 'extra_rinse', 'rinse_hold', 'crease_care',
  'eco_hybrid', 'cold_wash', 'add_item', 'smart_rinse', 'medic_rinse', 'night_dry', 'remote_start'];
const WASHER_STATES = ['detergent_low', 'softener_low', 'drum_clean_needed', 'standby', 'initial_bit', 'smart_grid'];

/** [descriptor, initial values] */
const DEVICES = [
  [{
    id: 'fake-washer', kind: 'washer', label: 'Fake washer (40 properties)', vendor: 'Fake', model: 'W40',
    props: {
      power: toggle({ role: 'on' }),
      start: { type: 'trigger', label: 'Start', requires: 'power' },
      pause: { type: 'trigger', label: 'Pause', requires: 'power' },
      state: state(['off', 'idle', 'washing', 'rinsing', 'spinning', 'done'], { label: 'State' }),
      course: select(['cotton', 'mixed', 'easy_care', 'wool', 'quick_30'], { requires: 'power' }),
      temperature: select(['cold', 't20', 't30', 't40', 't60', 't95'], { requires: 'power' }),
      spin: select(['none', 'rpm_400', 'rpm_800', 'rpm_1200', 'rpm_1400'], { requires: 'power' }),
      rinse: select(['normal', 'plus_1', 'plus_2'], { requires: 'power' }),
      soil: select(['light', 'normal', 'heavy'], { requires: 'power' }),
      delay: number('min', 0, 1140, 60, { class: 'duration', label: 'Delayed end' }),
      remaining: sensor('min', { class: 'duration', label: 'Remaining time' }),
      total: sensor('min', { class: 'duration', label: 'Total time' }),
      door: flag({ class: 'door' }),
      error: flag({ class: 'problem' }),
      energy: sensor('W', { class: 'power', label: 'Power use' }),
      water: sensor('L', { series: 'counter', label: 'Water used' }),
      load: sensor('kg', { label: 'Load' }),
      ...Object.fromEntries(WASHER_OPTIONS.map((name) => [name, toggle()])),
      ...Object.fromEntries(WASHER_STATES.map((name) => [name, flag()])),
      beep: toggle({ category: 'config' }),
      tub_clean: { type: 'trigger', category: 'config', label: 'Tub clean' },
      cycles: sensor(null, { category: 'diagnostic' }),
      cycle: { type: 'event', options: ['started', 'finished', 'error'], label: 'Cycle' },
    },
  }, { power: true, state: 'idle', course: 'cotton', temperature: 't40', spin: 'rpm_1200', rinse: 'normal', soil: 'normal', delay: 0,
    remaining: 0, total: 95, door: false, error: false, energy: 2.5, water: 120, load: 3.5, beep: true, cycles: 212 }],
  [{
    id: 'fake-fridge', kind: 'fridge', label: 'Fake fridge', vendor: 'Fake', model: 'F1',
    groups: { fridge: { label: 'Fridge' }, freezer: { label: 'Freezer' } },
    props: {
      fridge_target: number('°C', 1, 7, 1, { class: 'temperature', group: 'fridge' }),
      freezer_target: number('°C', -23, -15, 1, { class: 'temperature', group: 'freezer' }),
      freezer_temperature: sensor('°C', { class: 'temperature', group: 'freezer' }),
      door: flag({ class: 'door' }),
      express_freeze: toggle(), eco: toggle(),
      ice_plus: select(['off', 'on', 'rapid']),
      filter: sensor('%', { label: 'Filter life' }),
      alarm_tone: number(null, 0, 10, 1, { category: 'config' }),
      note: { type: 'text', rw: true, label: 'Note (set by Flow)' },
      threshold: { type: 'number', rw: true, unit: 'W', label: 'Threshold (set by Flow)' },
    },
  }, { fridge_target: 3, freezer_target: -18, freezer_temperature: -18.2, door: false, express_freeze: false, eco: true, ice_plus: 'off',
    filter: 73, alarm_tone: 5, note: 'hello', threshold: 100 }],
  [{
    id: 'fake-ac', kind: 'climate', class: 'air_conditioner', label: 'Fake air conditioner', vendor: 'Fake', model: 'AC1',
    props: {
      power: toggle({ role: 'on' }),
      mode: select(['cool', 'dry', 'fan_only', 'heat', 'auto'], { role: 'mode' }),
      target: number('°C', 16, 30, 0.5, { role: 'target_temperature', requires: { prop: 'mode', in: ['cool', 'heat', 'auto'] } }),
      current: sensor('°C', { role: 'current_temperature' }),
      humidity: sensor('%', { role: 'current_humidity' }),
      fan: select(['low', 'mid', 'high', 'auto'], { role: 'fan_mode' }),
      swing: toggle(),
      pm25: sensor('μg/m³', { class: 'pm25' }),
      energy: sensor('W', { class: 'power', label: 'Power use' }),
    },
  }, { power: true, mode: 'cool', target: 24, current: 26.5, humidity: 55, fan: 'auto', swing: false, pm25: 12, energy: 820 }],
  [{
    id: 'fake-light', kind: 'light', label: 'Fake colour light', vendor: 'Fake', model: 'L1',
    props: {
      power: toggle({ role: 'on' }), level: number('%', 1, 100, 1, { role: 'brightness' }),
      white: number('K', 2700, 6500, 100, { role: 'color_temperature' }), color: { type: 'text', rw: true, role: 'color' },
      mode: state(['white', 'color'], { role: 'color_mode' }), effect: select(['none', 'party', 'sleep']),
    },
  }, { power: true, level: 60, white: 4000, color: '#ff8000', mode: 'white', effect: 'none' }],
  [{
    id: 'fake-hood', kind: 'fan', label: 'Fake hood with a grouped light', vendor: 'Fake', model: 'H1',
    groups: { light: { kind: 'light', label: 'Hood light' } },
    props: {
      power: toggle({ role: 'on' }), speed: number('%', 0, 100, 25, { role: 'speed' }), oscillate: toggle({ role: 'oscillate' }),
      light_power: toggle({ role: 'on', group: 'light' }), light_level: number('%', 1, 100, 1, { role: 'brightness', group: 'light' }),
      light_color: { type: 'text', rw: true, role: 'color', group: 'light' },
      light_white: number('K', 2700, 6500, 100, { role: 'color_temperature', group: 'light' }),
      light_mode: state(['white', 'color'], { role: 'color_mode', group: 'light' }),
      outlet: toggle({ label: 'Second switch' }),
    },
  }, { power: true, speed: 50, oscillate: false, light_power: true, light_level: 40, light_color: '#0040ff', light_white: 3000,
    light_mode: 'color', outlet: false }],
  [{
    id: 'fake-lab', kind: 'switch', label: 'Fake lab (refusals, offline)', vendor: 'Fake', model: 'X1',
    props: {
      power: toggle({ role: 'on', label: 'Switch' }),
      refused: toggle({ label: 'Always refused' }),
      needs_power: number('%', 0, 100, 5, { requires: 'power', label: 'Needs the switch on' }),
      clamped: number('%', 0, 100, 1, { label: 'At most 50' }),
      occupied: flag({ label: 'Yes or no' }),
      offline: { type: 'trigger', label: 'Offline for 30 s' },
      redefine: { type: 'trigger', label: 'Change the descriptor' },
      button: { type: 'event', options: ['single', 'double'], label: 'Button' },
      ring: { type: 'trigger', label: 'Raise an event' },
      available: flag({ role: 'available' }),
    },
  }, { power: true, refused: false, needs_power: 20, clamped: 10, occupied: true, available: true }],
];

export class FakeProducer {
  #prefix;
  #publish;
  #devices = new Map();
  #ticks = 0;

  constructor(prefix, publish) {
    this.#prefix = prefix;
    this.#publish = publish;
  }

  start() {
    for (const [doc, values] of DEVICES) {
      const device = { doc: structuredClone({ il: 0, source: 'fake', ...doc }), values: { ...values } };
      for (const name of Object.keys(doc.props)) {
        const { type } = doc.props[name];
        if (type === 'binary') device.values[name] ??= false;
      }
      this.#devices.set(doc.id, device);
      this.#describe(device);
      for (const name of Object.keys(device.values)) this.#state(device, name);
    }
  }

  /** Values that drift, as appliances report. */
  tick() {
    this.#ticks += 1;
    const wave = Math.sin(this.#ticks / 5);
    this.#set('fake-ac', 'current', Number((25 + wave).toFixed(1)));
    this.#set('fake-ac', 'energy', Math.round(800 + 100 * wave));
    this.#set('fake-ac', 'pm25', Math.round(15 + 10 * wave));
    this.#set('fake-fridge', 'freezer_temperature', Number((-18 + wave / 2).toFixed(1)));
    this.#set('fake-lab', 'occupied', this.#ticks % 2 === 0);
    const washer = this.#devices.get('fake-washer');
    if (washer.values.state === 'washing') {
      const left = Math.max(0, washer.values.remaining - 5);
      this.#set('fake-washer', 'remaining', left);
      if (left === 0) {
        this.#set('fake-washer', 'state', 'done');
        this.#event('fake-washer', 'cycle', 'finished');
      }
    }
  }

  receive(topic, payload) {
    const [, id, name] = topic.split('/');
    const device = this.#devices.get(id);
    const prop = device?.doc.props[name];
    if (!prop) return;
    if (prop.type === 'trigger') return this.#press(device, name);
    if (name === 'refused') {
      this.#send(`${id}/reject`, JSON.stringify({ prop: name, code: 'invalid_value', reason: 'always refused' }), false);
      return;
    }
    let value = prop.type === 'binary' ? payload === 'true' : prop.type === 'number' ? Number(payload) : payload;
    if (name === 'clamped') value = Math.min(50, value);
    this.#set(id, name, value);
    const mode = prop.role === 'color' ? 'color' : prop.role === 'color_temperature' ? 'white' : null;
    const modeProp = Object.keys(device.doc.props).find((each) => device.doc.props[each].role === 'color_mode');
    if (mode && modeProp) this.#set(id, modeProp, mode);
  }

  #press(device, name) {
    const { id } = device.doc;
    if (name === 'start') {
      this.#set(id, 'state', 'washing');
      this.#set(id, 'remaining', 60);
      this.#event(id, 'cycle', 'started');
    } else if (name === 'pause') this.#set(id, 'state', 'idle');
    else if (name === 'ring') this.#event(id, 'button', 'single');
    else if (name === 'offline') {
      this.#set(id, 'available', false);
      setTimeout(() => this.#set(id, 'available', true), 30_000).unref?.();
    } else if (name === 'redefine') {
      // Adds a property and takes it away again.
      if (device.doc.props.extra) delete device.doc.props.extra;
      else device.doc.props.extra = select(['one', 'two', 'three'], { label: 'Appeared later' });
      device.values.extra = 'two';
      this.#describe(device);
      if (device.doc.props.extra) this.#state(device, 'extra');
    }
  }

  #describe(device) {
    this.#send(device.doc.id, JSON.stringify(device.doc), true);
  }

  #set(id, name, value) {
    const device = this.#devices.get(id);
    device.values[name] = value;
    this.#state(device, name);
  }

  #state(device, name) {
    this.#send(`${device.doc.id}/${name}`, String(device.values[name]), true);
  }

  #event(id, name, kind) {
    this.#send(`${id}/${name}`, kind, false);
  }

  #send(path, payload, retain) {
    this.#publish({ topic: `${this.#prefix}/${path}`, payload, retain });
  }
}
