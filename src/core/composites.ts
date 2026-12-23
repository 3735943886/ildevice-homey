// Which composites a descriptor forms (il.md sections 9 and 10).
import type { Descriptor, Prop, PropType } from './descriptor.ts';

/** The type each role has; a property of another type has no role (O-5). */
export const ROLE_TYPES: ReadonlyMap<string, PropType> = new Map<string, PropType>([
  ...(['available', 'on', 'oscillate', 'swing_vertical', 'swing_horizontal', 'locked', 'opened']
    .map((role) => [role, 'binary'] as const)),
  ...(['mode', 'fan_speed', 'direction', 'action', 'color_mode', 'cover_state', 'lock_state', 'alarm_state', 'vacuum_state',
    'operation_state']
    .map((role) => [role, 'select'] as const)),
  ...(['speed', 'target_humidity', 'current_humidity', 'current_temperature', 'target_temperature', 'brightness',
    'color_temperature', 'position', 'tilt', 'battery', 'remaining_time'].map((role) => [role, 'number'] as const)),
  ...(['open', 'close', 'stop', 'unlatch', 'lock', 'unlock', 'arm_home', 'arm_away', 'arm_night', 'disarm', 'start', 'pause',
    'return_home', 'locate'].map((role) => [role, 'trigger'] as const)),
  ['color', 'text'],
]);

interface Rule {
  readonly all?: readonly string[];
  readonly any?: readonly string[];
  /** A required role that must be writable (K-6). */
  readonly writable?: string;
  /** Roles any of which stands in for `writable` (K-6: a lock operated by its triggers). */
  readonly orAny?: readonly string[];
  readonly optional: readonly string[];
}

const RULES: ReadonlyMap<string, Rule> = new Map<string, Rule>([
  ['light', { all: ['on'], optional: ['brightness', 'color_temperature', 'color', 'color_mode'] }],
  ['cover', { any: ['position', 'open', 'close'], optional: ['tilt', 'cover_state', 'stop'] }],
  ['lock', { writable: 'locked', orAny: ['lock', 'unlock'], optional: ['locked', 'lock_state', 'unlatch', 'lock', 'unlock'] }],
  ['valve', { writable: 'opened', optional: [] }],
  ['siren', { all: ['on'], optional: [] }],
  ['switch', { all: ['on'], optional: [] }],
  ['climate', {
    all: ['target_temperature'],
    optional: ['on', 'mode', 'fan_speed', 'current_temperature', 'current_humidity', 'swing_vertical', 'swing_horizontal', 'action'],
  }],
  ['humidifier', {
    all: ['on', 'target_humidity'], optional: ['mode', 'fan_speed', 'current_humidity', 'current_temperature'],
  }],
  ['fan', { all: ['on'], optional: ['mode', 'fan_speed', 'speed', 'oscillate', 'direction'] }],
  ['alarm', { all: ['alarm_state'], optional: ['arm_home', 'arm_away', 'arm_night', 'disarm'] }],
  ['vacuum', { all: ['vacuum_state'], optional: ['start', 'pause', 'return_home', 'locate', 'fan_speed', 'battery'] }],
]);

export interface Composite {
  readonly kind: string;
  readonly class: string | null;
  /** Null for the device's own. */
  readonly group: string | null;
  /** Null for the device's own: it takes the device's name (G-3). */
  readonly label: string | null;
  /** Role to property. */
  readonly roles: ReadonlyMap<string, Prop>;
}

/** The properties by role; the first wins where a producer repeats one (O-4). */
export function byRole(props: Iterable<Prop>): Map<string, Prop> {
  const found = new Map<string, Prop>();
  for (const prop of props) {
    if (prop.role !== null && ROLE_TYPES.get(prop.role) === prop.type && !found.has(prop.role)) found.set(prop.role, prop);
  }
  return found;
}

function form(kind: string, props: Iterable<Prop>): Map<string, Prop> | null {
  const rule = RULES.get(kind);
  if (!rule) return null;
  const roles = byRole(props);
  if (rule.all?.some((role) => !roles.has(role))) return null;
  if (rule.any && !rule.any.some((role) => roles.has(role))) return null;
  if (rule.writable && !roles.get(rule.writable)?.writable && !rule.orAny?.some((role) => roles.has(role))) return null;
  const used = new Set([...(rule.all ?? []), ...(rule.any ?? []), ...(rule.writable ? [rule.writable] : []), ...rule.optional]);
  return new Map([...roles].filter(([role]) => used.has(role)));
}

/** The composites, the device's own first. Properties in none are plain (K-4). */
export function composites(desc: Descriptor): Composite[] {
  const props = [...desc.props.values()];
  const found: Composite[] = [];
  // G-1: the device's own composite leaves out the properties of kinded groups.
  const own = desc.kind === null ? null : form(desc.kind, props.filter((prop) => prop.group === null || !desc.groups.has(prop.group)));
  if (desc.kind !== null && own) found.push({ kind: desc.kind, class: desc.class, group: null, label: null, roles: own });
  for (const group of desc.groups.values()) {
    const roles = form(group.kind, props.filter((prop) => prop.group === group.name));
    if (roles) found.push({ kind: group.kind, class: group.class, group: group.name, label: group.label, roles });
  }
  return found;
}
