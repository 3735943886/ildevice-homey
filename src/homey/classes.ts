// The Homey device class of a descriptor. Homey's list is closed: an unknown name is rejected.
import type { Descriptor } from '../core/index.ts';

const BY_KIND: Readonly<Record<string, string>> = {
  light: 'light', cover: 'windowcoverings', lock: 'lock', valve: 'watervalve', siren: 'siren', switch: 'socket',
  climate: 'thermostat', humidifier: 'humidifier', fan: 'fan', alarm: 'homealarm', vacuum: 'vacuumcleaner',
  washer: 'washer', dryer: 'dryer', dishwasher: 'dishwasher', fridge: 'fridge', oven: 'oven', microwave: 'microwave',
  cooktop: 'cooktop', camera: 'camera',
};
/** `kind/class`, where the class changes it. */
const BY_CLASS: Readonly<Record<string, string>> = {
  'climate/air_conditioner': 'airconditioning', 'humidifier/dehumidifier': 'dehumidifier', 'fan/air_purifier': 'airpurifier',
  'cover/curtain': 'curtain', 'cover/blind': 'blinds', 'cover/garage_door': 'garagedoor', 'cover/gate': 'garagedoor',
  'washer/dishwasher': 'dishwasher', 'dispenser/water_purifier': 'waterpurifier',
};
const own = (table: Readonly<Record<string, string>>, key: string): string | undefined => (Object.hasOwn(table, key) ? table[key] : undefined);

/** Null for a device of no kind: what it is depends on its properties (`planHomey` decides). */
export function homeyClass(desc: Descriptor): string | null {
  if (desc.kind === null) return null;
  return own(BY_CLASS, `${desc.kind}/${desc.class}`) ?? own(BY_KIND, desc.kind) ?? 'other';
}

/** Every class `homeyClass` can give. */
export const HOMEY_CLASSES: ReadonlySet<string> = new Set([...Object.values(BY_KIND), ...Object.values(BY_CLASS), 'socket', 'sensor', 'other']);
