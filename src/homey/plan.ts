// What a descriptor becomes in Homey: a class, capabilities and how their values convert.
// Pure: nothing here imports the Homey SDK.
//
// Ids are stable: a role of the device's own has the plain Homey capability (`onoff`), one of a
// group has the group as suffix (`onoff.light`), and every other property has its own name
// (`measure_temperature.freezer`), so adding a property does not rename another. The exceptions
// are `measure_power`, see the end, and a group's pair of temperatures, see `temperaturePairs`.
import { byRole, CommandError, composites, type Descriptor, type Prop, type Value } from '../core/index.ts';
import { homeyClass } from './classes.ts';
import { humanize, inLanguage, propTexts, titleTexts, valueTexts, type Catalogs, type Texts } from './texts.ts';

export type HomeyValue = boolean | number | string | null;
type Values = ReadonlyMap<string, Value>;

export interface Write {
  readonly prop: string;
  /** Left out for a trigger. */
  readonly value?: boolean | number | string;
}

export interface CapabilityOptions {
  title?: Texts;
  units?: { en: string };
  min?: number;
  max?: number;
  step?: number;
  decimals?: number;
  values?: { id: string; title: Texts }[];
  setable?: boolean;
  /** Offered with the device's maintenance actions instead of as a button. */
  maintenanceAction?: boolean;
  preventInsights?: boolean;
}

export interface Capability {
  readonly id: string;
  /** The whole set: Homey replaces options, it does not merge them. */
  readonly options: CapabilityOptions;
  /** The properties its value comes from; empty for a button. */
  readonly props: readonly string[];
  read(values: Values): HomeyValue;
}

/** Capabilities that are written together (a colour); most have one. */
export interface Control {
  readonly capabilities: readonly string[];
  /** The writes for the changed capabilities; `values` are what the device reports now. */
  write(changed: Readonly<Record<string, HomeyValue>>, values: Values): Write[];
}

export interface Plan {
  readonly class: string;
  /** In display order. */
  readonly capabilities: readonly Capability[];
  readonly controls: readonly Control[];
}

export interface PlanOptions {
  /** Also show the properties meant for troubleshooting (default false). */
  readonly diagnostic?: boolean;
  /** Also show the properties not enabled by default (N-2; default false). Homey cannot hold one switched off. */
  readonly disabled?: boolean;
  /** Names for properties and their values, by language; without, what the descriptor says. */
  readonly translations?: Catalogs;
  /** The Homey's language (default `en`), for values shown as plain text. */
  readonly language?: string;
}

const number = (value: Value | undefined): number | null => (typeof value === 'number' ? value : null);
const bool = (value: Value | undefined): boolean | null => (typeof value === 'boolean' ? value : null);
const text = (value: Value | undefined): string | null => (typeof value === 'string' ? value : null);
const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));
const percent = (value: Value | undefined): number | null => (typeof value === 'number' ? clamp(value / 100, 0, 1) : null);

/** A slider's position as a value the property accepts: on its step, within its range. */
function settle(prop: Prop, value: number): number {
  const step = prop.step !== null && prop.step > 0 ? prop.step : null;
  const base = prop.min ?? 0;
  let settled = step === null ? value : base + Math.round((value - base) / step) * step;
  if (prop.max !== null && settled > prop.max) {
    settled = step === null ? prop.max : base + Math.floor((prop.max - base) / step + 1e-9) * step;
  }
  if (prop.min !== null && settled < prop.min) settled = prop.min;
  return Number(settled.toFixed(6));
}
/** A percentage the property accepts; a producer that names no step takes whole ones. */
const settlePercent = (prop: Prop, fraction: number): number => {
  const value = fraction * 100;
  return settle(prop, prop.step === null ? Math.round(value) : value);
};

function decimals(...values: (number | null)[]): number {
  return Math.max(0, ...values.map((value) => (value === null ? 0 : Math.min(6, String(value).split('.')[1]?.length ?? 0))));
}
function range(prop: Prop): CapabilityOptions {
  return {
    ...(prop.min !== null && { min: prop.min }),
    ...(prop.max !== null && { max: prop.max }),
    ...(prop.step !== null && prop.step > 0 && { step: prop.step }),
  };
}

export function rgbToHueSaturation(color: string): { hue: number; saturation: number } | null {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color);
  if (!match) return null;
  const [r, g, b] = match.slice(1).map((part) => parseInt(part, 16) / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const delta = max - Math.min(r, g, b);
  if (delta === 0) return { hue: 0, saturation: 0 };
  const sector = max === r ? ((g - b) / delta + 6) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
  return { hue: sector / 6, saturation: delta / max };
}
/** At full brightness, as the `color` role has it. */
export function hueSaturationToRgb(hue: number, saturation: number): string {
  const channel = (n: number): string => {
    const k = (n + hue * 6) % 6;
    return Math.round((1 - saturation * clamp(Math.min(k, 4 - k), 0, 1)) * 255).toString(16).padStart(2, '0');
  };
  return `#${channel(5)}${channel(3)}${channel(1)}`;
}

/** D-2. */
const NAME = /^[a-z0-9_]+$/;

/** Order on the device: what it is, its controls, what it reports, settings, troubleshooting. */
const RANK = { own: 0, control: 1, report: 2, config: 3, diagnostic: 4 } as const;

class Builder {
  readonly desc: Descriptor;
  readonly options: PlanOptions;
  readonly capabilities: { rank: number; capability: Capability }[] = [];
  readonly controls: Control[] = [];
  readonly used = new Set<string>();
  /** Properties a composite or a role took. */
  readonly taken = new Set<string>();

  constructor(desc: Descriptor, options: PlanOptions) {
    this.desc = desc;
    this.options = options;
  }

  /** A select's value as text. */
  show(prop: Prop, value: Value | undefined): string | null {
    return typeof value === 'string' ? inLanguage(valueTexts(this.desc, prop, value, this.options.translations), this.options.language) : null;
  }

  add(rank: number, id: string, options: CapabilityOptions, props: Prop[], read: (values: Values) => HomeyValue): boolean {
    if (this.used.has(id)) return false;
    this.used.add(id);
    this.capabilities.push({ rank, capability: { id, options, props: props.map(({ name }) => name), read } });
    return true;
  }

  control(ids: string[], write: Control['write']): void {
    this.controls.push({ capabilities: ids, write });
  }

  /** One capability for one property. */
  simple(
    rank: number, id: string, prop: Prop, options: CapabilityOptions,
    read: (value: Value | undefined) => HomeyValue, write?: (value: HomeyValue) => Write[],
  ): void {
    if (!this.add(rank, id, options, [prop], (values) => read(values.get(prop.name)))) return;
    this.taken.add(prop.name);
    if (write) this.control([id], (changed) => (changed[id] == null ? [] : write(changed[id])));
  }
}

const set = (prop: Prop, value: boolean | number | string): Write => ({ prop: prop.name, value });

/** A role as the Homey capability that means the same. `at` puts the group's suffix on an id. */
const ROLES: Readonly<Record<string, (b: Builder, prop: Prop, at: (id: string) => string, title: CapabilityOptions) => void>> = {
  on: (b, prop, at, title) => b.simple(RANK.own, at('onoff'), prop, { ...title, ...(!prop.writable && { setable: false }) }, bool,
    prop.writable ? (value) => [set(prop, value === true)] : undefined),
  target_temperature: (b, prop, at, title) => b.simple(RANK.own, at('target_temperature'), prop,
    { ...title, ...range(prop), decimals: decimals(prop.step) }, number,
    prop.writable ? (value) => [set(prop, settle(prop, Number(value)))] : undefined),
  current_temperature: (b, prop, at, title) => b.simple(RANK.report, at('measure_temperature'), prop, title, number),
  current_humidity: (b, prop, at, title) => b.simple(RANK.report, at('measure_humidity'), prop, title, number),
  // Homey shows a `%` capability as a percentage only while its range is 0 to 1: the device's own range is kept on writing.
  target_humidity: (b, prop, at, title) => b.simple(RANK.own, at('target_humidity'), prop,
    { ...title, ...(prop.step !== null && prop.step > 0 && { step: Number((prop.step / 100).toFixed(6)) }) }, percent,
    prop.writable ? (value) => [set(prop, settlePercent(prop, Number(value)))] : undefined),
  battery: (b, prop, at, title) => b.simple(RANK.report, at('measure_battery'), prop, title, number),
  oscillate: (b, prop, at, title) => b.simple(RANK.own, at('oscillating'), prop, title, bool,
    prop.writable ? (value) => [set(prop, value === true)] : undefined),
  speed: (b, prop, at, title) => b.simple(RANK.own, at('fan_speed'), prop, title, percent,
    prop.writable ? (value) => [set(prop, settlePercent(prop, Number(value)))] : undefined),
  locked: (b, prop, at, title) => b.simple(RANK.own, at('locked'), prop, title, bool,
    prop.writable ? (value) => [set(prop, value === true)] : undefined),
  // A valve has no capability of its own in Homey: on is open.
  opened: (b, prop, at, title) => b.simple(RANK.own, at('onoff'), prop, title, bool,
    prop.writable ? (value) => [set(prop, value === true)] : undefined),
};
const role = (b: Builder, name: string, prop: Prop | undefined, at: (id: string) => string, title: CapabilityOptions): void => {
  if (prop && !b.taken.has(prop.name)) ROLES[name]?.(b, prop, at, title);
};

function light(b: Builder, roles: ReadonlyMap<string, Prop>, at: (id: string) => string, title: CapabilityOptions): void {
  const on = roles.get('on');
  role(b, 'on', on, at, title);
  const brightness = roles.get('brightness');
  if (brightness?.writable) {
    b.simple(RANK.own, at('dim'), brightness, title, percent, (value) => {
      const level = Number(value);
      // Homey's dim 0 is off; a lamp's lowest level is its `min`.
      if (level <= 0 && on?.writable) return [set(on, false)];
      return [set(brightness, settlePercent(brightness, level))];
    });
  }
  const temperature = roles.get('color_temperature');
  const color = roles.get('color');
  const mode = roles.get('color_mode');
  const hasTemperature = temperature?.writable === true && temperature.min !== null && temperature.max !== null && temperature.max > temperature.min;
  const hasColor = color?.writable === true;
  const ids: string[] = [];
  if (hasColor) {
    const part = (key: 'hue' | 'saturation') => (values: Values): HomeyValue =>
      rgbToHueSaturation(text(values.get(color.name)) ?? '')?.[key] ?? null;
    ids.push(at('light_hue'), at('light_saturation'));
    b.add(RANK.own, at('light_hue'), title, [color], part('hue'));
    b.add(RANK.own, at('light_saturation'), title, [color], part('saturation'));
    b.taken.add(color.name);
  }
  const min = temperature?.min ?? 0;
  const span = (temperature?.max ?? 0) - min;
  if (hasTemperature) {
    ids.push(at('light_temperature'));
    // Homey: 0 is the coldest, 1 the warmest.
    b.add(RANK.own, at('light_temperature'), title, [temperature], (values) => {
      const kelvin = number(values.get(temperature.name));
      return kelvin === null ? null : clamp((min + span - kelvin) / span, 0, 1);
    });
    b.taken.add(temperature.name);
  }
  if (hasColor && hasTemperature) {
    ids.push(at('light_mode'));
    b.add(RANK.own, at('light_mode'), title, mode ? [mode] : [], (values) => {
      const showing = mode ? text(values.get(mode.name)) : null;
      return showing === 'color' ? 'color' : showing === 'white' ? 'temperature' : null;
    });
    if (mode) b.taken.add(mode.name);
  }
  if (ids.length === 0) return;
  b.control(ids, (changed, values) => {
    const hue = changed[at('light_hue')];
    const saturation = changed[at('light_saturation')];
    const warmth = changed[at('light_temperature')];
    const wanted = changed[at('light_mode')];
    const kelvin = (value: number): Write => set(temperature!, settle(temperature!, Math.round(min + span * (1 - value))));
    if (hasColor && wanted !== 'temperature' && (typeof hue === 'number' || typeof saturation === 'number')) {
      const now = rgbToHueSaturation(text(values.get(color.name)) ?? '') ?? { hue: 0, saturation: 1 };
      return [set(color, hueSaturationToRgb(typeof hue === 'number' ? hue : now.hue, typeof saturation === 'number' ? saturation : now.saturation))];
    }
    if (hasTemperature && typeof warmth === 'number') return [kelvin(warmth)];
    // Only the mode: writing a level of that mode switches to it.
    if (wanted === 'color' && hasColor) return [set(color, text(values.get(color.name)) ?? '#ffffff')];
    if (wanted === 'temperature' && hasTemperature) {
      return [set(temperature, number(values.get(temperature.name)) ?? settle(temperature, Math.round(min + span / 2)))];
    }
    return [];
  });
}

function cover(b: Builder, klass: string | null, roles: ReadonlyMap<string, Prop>, at: (id: string) => string, title: CapabilityOptions): void {
  const position = roles.get('position');
  const state = roles.get('cover_state');
  const [open, close, stop] = [roles.get('open'), roles.get('close'), roles.get('stop')];
  const go = (trigger: Prop | undefined, target: number): Write[] =>
    trigger ? [{ prop: trigger.name }] : position?.writable ? [set(position, settle(position, target))] : [];
  const opens = go(open, 100).length > 0;
  const closes = go(close, 0).length > 0;
  if (klass === 'garage_door' || klass === 'gate') {
    const closed = (values: Values): HomeyValue => {
      const at_ = position ? number(values.get(position.name)) : null;
      if (at_ !== null) return at_ === 0; // K-7
      const showing = state ? text(values.get(state.name)) : null;
      return showing === null ? null : showing === 'closed';
    };
    const id = at('garagedoor_closed');
    b.add(RANK.own, id, { ...title, ...(!opens && !closes && { setable: false }) }, [position, state].filter((prop) => prop !== undefined), closed);
    if (opens || closes) b.control([id], (changed) => (changed[id] === true ? go(close, 0) : go(open, 100)));
  } else if (opens || closes) {
    const id = at('windowcoverings_state');
    b.add(RANK.own, id, title, state ? [state] : [], (values) => {
      const showing = state ? text(values.get(state.name)) : null;
      return showing === null ? null : showing === 'opening' ? 'up' : showing === 'closing' ? 'down' : 'idle';
    });
    b.control([id], (changed) => {
      if (changed[id] === 'up') return go(open, 100);
      if (changed[id] === 'down') return go(close, 0);
      return stop ? [{ prop: stop.name }] : [];
    });
  }
  for (const prop of [open, close, stop, state]) if (prop) b.taken.add(prop.name);
  for (const [id, prop] of [['windowcoverings_set', position], ['windowcoverings_tilt_set', roles.get('tilt')]] as const) {
    if (!prop) continue;
    b.simple(RANK.own, at(id), prop, { ...title, ...(!prop.writable && { setable: false }) }, percent,
      prop.writable ? (value) => [set(prop, settlePercent(prop, Number(value)))] : undefined);
  }
}

/**
 * K-9: a lock locks with its `lock` trigger, else by writing `locked`, and unlocks likewise. Homey's `locked` always
 * offers both: the one the lock lacks is answered as a failure, with nothing written. The state is `lock_state`
 * (K-8), else `locked`; a lock with neither does not report it.
 */
function lock(b: Builder, roles: ReadonlyMap<string, Prop>, at: (id: string) => string, title: CapabilityOptions): void {
  const locked = roles.get('locked');
  const state = roles.get('lock_state');
  const writable = locked?.writable ? locked : undefined;
  const [lockTrigger, unlockTrigger] = [roles.get('lock'), roles.get('unlock')];
  const id = at('locked');
  const shown = [state ?? locked].filter((prop): prop is Prop => prop !== undefined);
  b.add(RANK.own, id, title, shown, (values) => {
    if (state) {
      const showing = text(values.get(state.name));
      if (showing === 'locked') return true;
      if (showing === 'unlocked' || showing === 'open') return false;
      return locked ? bool(values.get(locked.name)) : null;
    }
    return locked ? bool(values.get(locked.name)) : null;
  });
  b.control([id], (changed) => {
    const want = changed[id];
    if (want == null) return [];
    const trigger = want === true ? lockTrigger : unlockTrigger;
    if (trigger) return [{ prop: trigger.name }];
    if (writable) return [set(writable, want === true)];
    throw new CommandError('read_only', want === true ? 'lock' : 'unlock');
  });
  for (const prop of [locked, lockTrigger, unlockTrigger]) if (prop) b.taken.add(prop.name);
}

function alarm(b: Builder, roles: ReadonlyMap<string, Prop>, at: (id: string) => string, title: CapabilityOptions): void {
  const state = roles.get('alarm_state');
  if (!state) return;
  const id = at('homealarm_state');
  const [home, away, night, disarm] = ['arm_home', 'arm_away', 'arm_night', 'disarm'].map((name) => roles.get(name));
  const action = (value: HomeyValue | undefined): Prop | undefined =>
    value === 'armed' ? away : value === 'disarmed' ? disarm : value === 'partially_armed' ? (home ?? night) : undefined;
  const can = home || away || night || disarm;
  b.add(RANK.own, id, { ...title, ...(!can && { setable: false }) }, [state], (values) => {
    const showing = text(values.get(state.name));
    if (showing === 'disarmed') return 'disarmed';
    if (showing === 'armed_away') return 'armed';
    return showing === 'armed_home' || showing === 'armed_night' ? 'partially_armed' : null;
  });
  if (can) {
    b.control([id], (changed) => {
      const trigger = action(changed[id]);
      return trigger ? [{ prop: trigger.name }] : [];
    });
  }
  // `alarm_state` stays a property too: arming, pending and triggered have no Homey state.
  for (const prop of [home ?? night, away, disarm]) if (prop) b.taken.add(prop.name);
}

/** A reading's Homey capability, and its units with what each is divided by to be in Homey's. */
const SENSORS: Readonly<Record<string, { id: string; units: Readonly<Record<string, number>> }>> = {
  temperature: { id: 'measure_temperature', units: { '°C': 1 } }, humidity: { id: 'measure_humidity', units: { '%': 1 } },
  power: { id: 'measure_power', units: { W: 1 } }, energy: { id: 'meter_power', units: { kWh: 1, Wh: 1000 } },
  current: { id: 'measure_current', units: { A: 1, mA: 1000 } }, voltage: { id: 'measure_voltage', units: { V: 1 } },
  frequency: { id: 'measure_frequency', units: { Hz: 1 } }, illuminance: { id: 'measure_luminance', units: { lx: 1 } },
  battery: { id: 'measure_battery', units: { '%': 1 } }, pm1: { id: 'measure_pm1', units: { 'μg/m³': 1 } },
  pm25: { id: 'measure_pm25', units: { 'μg/m³': 1 } }, pm10: { id: 'measure_pm10', units: { 'μg/m³': 1 } },
  carbon_dioxide: { id: 'measure_co2', units: { ppm: 1 } }, carbon_monoxide: { id: 'measure_co', units: { ppm: 1 } },
  ozone: { id: 'measure_o3', units: { 'μg/m³': 1 } }, formaldehyde: { id: 'measure_ch2o', units: { 'μg/m³': 1 } },
  volatile_organic_compounds: { id: 'measure_tvoc', units: { 'μg/m³': 1 } }, radon: { id: 'measure_radon', units: { 'Bq/m³': 1 } },
};
const LEVELS: Readonly<Record<string, string>> = {
  air_quality: 'level_aqi', pm1: 'level_pm1', pm25: 'level_pm25', pm10: 'level_pm10', carbon_dioxide: 'level_co2',
  carbon_monoxide: 'level_co', ozone: 'level_o3', formaldehyde: 'level_ch2o', volatile_organic_compounds: 'level_tvoc', radon: 'level_radon',
};
const ALARMS: Readonly<Record<string, string>> = {
  problem: 'alarm_problem', door: 'alarm_contact', heat: 'alarm_heat', smoke: 'alarm_smoke', gas: 'alarm_gas',
  carbon_monoxide: 'alarm_co', moisture: 'alarm_water', motion: 'alarm_motion', occupancy: 'alarm_occupancy',
  tamper: 'alarm_tamper', safety: 'alarm_safety',
};
const BATTERY_LEVELS = ['critical', 'low', 'medium', 'high', 'full'];
const LEVEL_VALUES = ['good', 'fair', 'moderate', 'poor', 'very_poor', 'extremely_poor', 'low', 'medium', 'high', 'critical'];
const own = <T>(table: Readonly<Record<string, T>>, key: string | null): T | undefined =>
  key !== null && Object.hasOwn(table, key) ? table[key] : undefined;

/** A read-only number Homey has a capability for, in a unit it converts from. */
function reading(prop: Prop): { id: string; scale: number } | null {
  const sensor = prop.writable || prop.type !== 'number' ? undefined : own(SENSORS, prop.class);
  const unit = prop.unit?.replaceAll('\u00b5', 'μ') ?? null; // U-2
  const scale = sensor && unit !== null ? own(sensor.units, unit) : undefined;
  return sensor && scale !== undefined ? { id: sensor.id, scale } : null;
}

const ranged = (prop: Prop): prop is Prop & { min: number; max: number } =>
  prop.writable && prop.min !== null && prop.max !== null && prop.max > prop.min;
const celsius = (prop: Prop): boolean => prop.type === 'number' && prop.class === 'temperature' && prop.unit === '°C';

/**
 * Homey shows a set and a measured temperature as one thermostat when their suffix is the same.
 * A group with one of each gets its name as theirs; another temperature there would undo it.
 */
function temperaturePairs(b: Builder, props: readonly Prop[]): Map<string, string> {
  const pairs = new Map<string, string>();
  for (const group of new Set(props.map((prop) => prop.group))) {
    if (group === null || !NAME.test(group)) continue;
    const inside = props.filter((prop) => prop.group === group && celsius(prop));
    const targets = inside.filter(ranged);
    const measured = inside.filter((prop) => !prop.writable);
    const [target, measure] = [targets[0], measured[0]];
    if (!target || !measure || targets.length + measured.length !== 2) continue;
    // The name may be another's: a property, or a composite's suffix.
    const namesake = b.desc.props.get(group);
    if (namesake && celsius(namesake) && namesake !== target && namesake !== measure) continue;
    if (b.used.has(`target_temperature.${group}`) || b.used.has(`measure_temperature.${group}`)) continue;
    pairs.set(target.name, group).set(measure.name, group);
  }
  return pairs;
}

function plain(b: Builder, prop: Prop, suffix = prop.name): void {
  const at = (id: string): string => `${id}.${suffix}`;
  const title: CapabilityOptions = { title: propTexts(b.desc, prop, b.options.translations) };
  const rank = prop.category === 'diagnostic' ? RANK.diagnostic : prop.category === 'config' ? RANK.config
    : prop.writable ? RANK.control : RANK.report;
  switch (prop.type) {
    case 'binary':
      if (prop.writable) b.simple(rank, at('il_switch'), prop, title, bool, (value) => [set(prop, value === true)]);
      else b.simple(rank, at(own(ALARMS, prop.class) ?? 'il_flag'), prop, title, bool);
      return;
    case 'number': {
      const units: CapabilityOptions = prop.unit === null ? {} : { units: { en: prop.unit } };
      if (ranged(prop)) {
        const options = { ...title, ...range(prop), decimals: decimals(prop.step, prop.min) };
        const write = (value: HomeyValue): Write[] => [set(prop, settle(prop, Number(value)))];
        if (celsius(prop)) b.simple(rank, at('target_temperature'), prop, options, number, write);
        else b.simple(rank, at('il_number'), prop, { ...options, ...units }, number, write);
        return;
      }
      // Homey has no component for a number without a range: shown, and set from a Flow.
      const sensor = reading(prop);
      if (sensor) {
        const { id, scale } = sensor;
        b.simple(rank, at(id), prop, title, scale === 1 ? number : (value) => (typeof value === 'number' ? Number((value / scale).toFixed(6)) : null));
      }
      else b.simple(rank, at('il_measure'), prop, { ...title, ...units, ...(prop.class === 'duration' && { preventInsights: true }) }, number);
      return;
    }
    case 'select': {
      if (prop.writable && prop.options.length > 0) {
        // An enum value Homey does not list is refused: an unlisted report (V-3) shows as none.
        b.simple(rank, at('il_enum'), prop, { ...title, values: prop.options.map((id) => ({ id, title: valueTexts(b.desc, prop, id, b.options.translations) })) },
          (value) => (typeof value === 'string' && prop.options.includes(value) ? value : null),
          (value) => [set(prop, String(value))]);
        return;
      }
      const level = own(LEVELS, prop.class);
      if (prop.class === 'battery') {
        // L-6: Homey warns of a low battery from the plain alarm_battery, unless a percentage gives it.
        const alarm = b.used.has('measure_battery') || b.used.has('alarm_battery') ? at('alarm_battery') : 'alarm_battery';
        b.simple(rank, alarm, prop, title, (value) => (typeof value === 'string' && BATTERY_LEVELS.includes(value)
          ? value === 'low' || value === 'critical' : null));
        b.add(rank, at('il_text'), title, [prop], (values) => b.show(prop, values.get(prop.name)));
      } else if (level) {
        b.simple(rank, at(level), prop, title, (value) => (typeof value === 'string' && LEVEL_VALUES.includes(value) ? value : null));
      } else {
        b.simple(rank, at('il_text'), prop, title, (value) => b.show(prop, value));
      }
      return;
    }
    case 'text': b.simple(rank, at('il_text'), prop, title, text); return;
    case 'trigger': {
      const maintenance = prop.category !== null;
      const id = at('button');
      if (!b.add(rank, id, { ...title, ...(maintenance && { maintenanceAction: true }) }, [], () => null)) return;
      b.control([id], () => [{ prop: prop.name }]);
      return;
    }
    default: return; // an event is a Flow trigger, an image is not a capability
  }
}

export function planHomey(desc: Descriptor, options: PlanOptions = {}): Plan {
  const b = new Builder(desc, options);
  for (const composite of composites(desc)) {
    const suffix = composite.group;
    const at = (id: string): string => (suffix === null ? id : `${id}.${suffix}`);
    const title: CapabilityOptions = suffix === null ? {} : { title: titleTexts(composite.label ?? humanize(suffix), options.translations) };
    if (composite.kind === 'light') light(b, composite.roles, at, title);
    else if (composite.kind === 'cover') cover(b, composite.class, composite.roles, at, title);
    else if (composite.kind === 'alarm') alarm(b, composite.roles, at, title);
    else if (composite.kind === 'lock') lock(b, composite.roles, at, title);
    else for (const [name, prop] of composite.roles) role(b, name, prop, at, title);
  }
  // Outside a composite a role still has its standard meaning, where nothing has to be operated.
  const loose = byRole([...desc.props.values()].filter((prop) => prop.group === null && !b.taken.has(prop.name)));
  // A device of no kind that switches one load is that switch, as its `kind` would have said.
  const switches = desc.kind === null && !loose.has('on')
    ? [...desc.props.values()].filter((prop) => prop.group === null && !b.taken.has(prop.name) && prop.type === 'binary'
      && prop.writable && prop.category === null && (prop.class === 'outlet' || prop.class === 'switch'))
    : [];
  if (switches.length === 1) loose.set('on', switches[0]!);
  // So is a battery reading without its role; Homey warns of a low battery from it, diagnostic or not.
  if (!loose.has('battery')) {
    const battery = [...desc.props.values()].find((prop) => prop.group === null && !b.taken.has(prop.name)
      && reading(prop)?.id === 'measure_battery');
    if (battery) loose.set('battery', battery);
  }
  for (const name of ['on', 'current_temperature', 'current_humidity', 'battery']) role(b, name, loose.get(name), (id) => id, {});
  // Homey draws a device as on unless a boolean it can read says otherwise. An appliance with a cycle has no
  // switch: its `onoff` is whether a cycle is under way, shown and never set. The text stays for the details.
  const operation = loose.get('operation_state');
  if (operation && operation.type === 'select' && !b.used.has('onoff')) {
    b.add(RANK.own, 'onoff', { title: propTexts(desc, operation, options.translations), setable: false }, [operation], (values) => {
      const state = values.get(operation.name);
      return typeof state === 'string' ? state !== 'stopped' && state !== 'error' : null;
    });
  }
  const rest = [...desc.props.values()].filter((prop) => !b.taken.has(prop.name)
    && !(prop.role === 'available' && prop.type === 'binary')
    && (prop.category !== 'diagnostic' || options.diagnostic === true)
    && (prop.enabledByDefault || options.disabled === true)
    && NAME.test(prop.name));
  const pairs = temperaturePairs(b, rest);
  for (const prop of rest) plain(b, prop, pairs.get(prop.name));
  // Homey Energy reads the plain `measure_power` and `meter_power` only: the one value of each gets it.
  for (const plain_ of ['measure_power', 'meter_power']) {
    const found = b.capabilities.filter(({ capability }) => capability.id.startsWith(`${plain_}.`));
    if (found.length === 1 && found[0] && !b.used.has(plain_)) {
      const entry = found[0];
      entry.capability = { ...entry.capability, id: plain_ };
    }
  }
  const capabilities = b.capabilities.map((entry, index) => ({ ...entry, index }))
    .sort((x, y) => x.rank - y.rank || x.index - y.index).map(({ capability }) => capability);
  return { class: homeyClass(desc) ?? inferClass(b, switches.length === 1), capabilities, controls: b.controls };
}

/** A device of no kind: one load's switch is a socket, one that only reports is a sensor. */
function inferClass(b: Builder, socket: boolean): string {
  if (socket) return 'socket';
  const ranks = b.capabilities.map(({ rank }) => rank);
  return ranks.includes(RANK.report) && ranks.every((rank) => rank >= RANK.report) ? 'sensor' : 'other';
}
