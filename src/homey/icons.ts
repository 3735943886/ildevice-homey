// The icon a device gets when it is paired: a name from Material Design Icons (Pictogrammers), whose SVG
// the app ships. Null keeps the driver's own icon. Homey keeps a device's icon from its pairing.
import type { Descriptor } from '../core/index.ts';
import type { Plan } from './plan.ts';

const BY_CLASS: Readonly<Record<string, string>> = {
  light: 'lightbulb', windowcoverings: 'window-shutter', curtain: 'curtains', blinds: 'blinds-horizontal',
  garagedoor: 'garage', lock: 'lock', watervalve: 'valve', siren: 'alarm-light', socket: 'power-socket-eu',
  thermostat: 'thermostat', airconditioning: 'air-conditioner', humidifier: 'air-humidifier',
  dehumidifier: 'air-humidifier', fan: 'fan', airpurifier: 'air-purifier', homealarm: 'shield-home',
  vacuumcleaner: 'robot-vacuum', washer: 'washing-machine', dryer: 'tumble-dryer', dishwasher: 'dishwasher',
  fridge: 'fridge', oven: 'toaster-oven', microwave: 'microwave', cooktop: 'induction', camera: 'cctv',
  waterpurifier: 'faucet',
};
/** Kinds Homey has no class for. */
const BY_KIND: Readonly<Record<string, string>> = { clothing_care: 'hanger', dispenser: 'faucet' };
/** A sensor by what it reports first: its alarm, else its reading. */
const SENSORS: readonly [string, string][] = [
  ['alarm_smoke', 'smoke-detector'], ['alarm_co', 'smoke-detector'], ['alarm_gas', 'smoke-detector'],
  ['alarm_water', 'leak'], ['alarm_motion', 'motion-sensor'], ['alarm_contact', 'door-open'],
  ['measure_temperature', 'thermometer'], ['measure_humidity', 'thermometer'],
];
const own = (table: Readonly<Record<string, string>>, key: string | null): string | undefined =>
  (key !== null && Object.hasOwn(table, key) ? table[key] : undefined);

export function homeyIcon(desc: Descriptor, plan: Plan): string | null {
  const byClass = own(BY_CLASS, plan.class) ?? own(BY_KIND, desc.kind);
  if (byClass) return byClass;
  if (plan.class !== 'sensor') return null;
  const ids = plan.capabilities.map(({ id }) => id.split('.')[0]);
  return SENSORS.find(([capability]) => ids.includes(capability))?.[1] ?? null;
}

/** Every name `homeyIcon` can give: the files an app ships. */
export const HOMEY_ICONS: ReadonlySet<string> = new Set([...Object.values(BY_CLASS), ...Object.values(BY_KIND), ...SENSORS.map(([, icon]) => icon)]);
