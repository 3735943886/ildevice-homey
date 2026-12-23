// An IL descriptor as typed objects (il.md sections 2 and 3).

export const TYPES = ['binary', 'number', 'select', 'text', 'trigger', 'event', 'image'] as const;
export type PropType = (typeof TYPES)[number];

/** A condition on another property for a write to be accepted: a binary that is true, or a select in `in`. */
export interface Requires {
  readonly prop: string;
  readonly in: readonly string[] | null;
}

export interface Prop {
  readonly name: string;
  readonly type: PropType;
  /** Accepts writes; always true of a trigger, never of an event or an image. */
  readonly writable: boolean;
  readonly role: string | null;
  readonly requires: Requires | null;
  /** A `requires` that could not be read: nothing can satisfy it. */
  readonly requiresInvalid: boolean;
  readonly group: string | null;
  readonly unit: string | null;
  readonly min: number | null;
  readonly max: number | null;
  readonly step: number | null;
  readonly options: readonly string[];
  readonly label: string | null;
  readonly class: string | null;
  readonly series: 'gauge' | 'counter' | null;
  readonly category: 'diagnostic' | 'config' | null;
  /** False for a property most owners do not need (N-1). */
  readonly enabledByDefault: boolean;
  /** Media type of an image. */
  readonly contentType: string | null;
  /** The fields an `event` occurrence may carry (P-9, V-6); null when it declares none. */
  readonly data: ReadonlyMap<string, DataField> | null;
  readonly xMqtt: ReadonlyMap<string, string>;
}

/** One field of an event's `data`. */
export interface DataField {
  readonly type: 'binary' | 'number' | 'select' | 'text';
  readonly options: readonly string[];
}

/** A group that has a `kind`, and so is a composite of its own. */
export interface Group {
  readonly name: string;
  readonly kind: string;
  readonly class: string | null;
  readonly label: string | null;
}

export interface Descriptor {
  readonly il: number;
  readonly id: string;
  readonly source: string | null;
  readonly kind: string | null;
  readonly class: string | null;
  readonly label: string | null;
  readonly vendor: string | null;
  readonly model: string | null;
  readonly identifiers: ReadonlyMap<string, string>;
  readonly props: ReadonlyMap<string, Prop>;
  readonly groups: ReadonlyMap<string, Group>;
  /** Labels of the groups without a kind. */
  readonly groupLabels: ReadonlyMap<string, string>;
  readonly xMqtt: ReadonlyMap<string, string>;
}

/** The document is not a usable descriptor. */
export class DescriptorError extends Error {}

type Doc = Record<string, unknown>;
const isDoc = (value: unknown): value is Doc => typeof value === 'object' && value !== null && !Array.isArray(value);
const str = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);
const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const oneOf = <T extends string>(value: unknown, allowed: readonly T[]): T | null =>
  allowed.find((item) => item === value) ?? null;
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
const strMap = (value: unknown): Map<string, string> =>
  new Map(isDoc(value) ? Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string') : []);

function parseRequires(value: unknown): Requires | null {
  const prop = str(value);
  if (prop !== null) return { prop, in: null };
  if (!isDoc(value)) return null;
  const target = str(value['prop']);
  const allowed = strings(value['in']);
  return target !== null && allowed.length > 0 ? { prop: target, in: allowed } : null;
}

function parseData(value: unknown): Map<string, DataField> {
  const fields = new Map<string, DataField>();
  for (const [name, body] of isDoc(value) ? Object.entries(value) : []) {
    const type = isDoc(body) ? oneOf(body['type'], ['binary', 'number', 'select', 'text'] as const) : null;
    if (type !== null && /^[a-z0-9_]+$/.test(name)) fields.set(name, { type, options: type === 'select' ? strings((body as Doc)['options']) : [] });
  }
  return fields;
}

function parseProp(name: string, doc: unknown): Prop | null {
  if (!isDoc(doc)) return null;
  const type = oneOf(doc['type'], TYPES);
  if (type === null) return null; // X-2
  const number = type === 'number';
  const requires = parseRequires(doc['requires']);
  const contentType = str(doc['content_type'])?.toLowerCase() ?? null;
  return {
    name,
    type,
    writable: type === 'trigger' || (doc['rw'] === true && type !== 'event' && type !== 'image'), // P-3, P-7
    role: str(doc['role']),
    requires,
    requiresInvalid: requires === null && doc['requires'] !== undefined && doc['requires'] !== null,
    group: str(doc['group']),
    unit: number ? (str(doc['unit'])?.replaceAll('µ', 'μ') ?? null) : null, // U-2
    min: number ? num(doc['min']) : null, // P-2
    max: number ? num(doc['max']) : null,
    step: number ? num(doc['step']) : null,
    options: type === 'select' || type === 'event' ? strings(doc['options']) : [],
    label: str(doc['label']),
    class: str(doc['class']),
    series: number ? oneOf(doc['series'], ['gauge', 'counter'] as const) : null,
    category: oneOf(doc['category'], ['diagnostic', 'config'] as const),
    enabledByDefault: doc['enabled_by_default'] !== false,
    contentType: type === 'image' ? (contentType?.startsWith('image/') ? contentType : 'image/png') : null, // P-8
    xMqtt: strMap(doc['x-mqtt']),
    data: type === 'event' && isDoc(doc['data']) ? parseData(doc['data']) : null, // P-9
  };
}

/** Parse a JSON-decoded descriptor. What is unknown is ignored (X-1, X-2). */
export function parseDescriptor(doc: unknown): Descriptor {
  if (!isDoc(doc)) throw new DescriptorError('a descriptor is a JSON object');
  const id = str(doc['id']);
  if (id === null) throw new DescriptorError('a descriptor needs an id');
  const rawProps = doc['props'];
  if (!isDoc(rawProps)) throw new DescriptorError('a descriptor needs props');
  const props = new Map<string, Prop>();
  for (const [name, body] of Object.entries(rawProps)) {
    const prop = parseProp(name, body);
    if (prop) props.set(name, prop);
  }
  const groups = new Map<string, Group>();
  const groupLabels = new Map<string, string>();
  for (const [name, body] of isDoc(doc['groups']) ? Object.entries(doc['groups']) : []) {
    if (!isDoc(body)) continue;
    const kind = str(body['kind']);
    const label = str(body['label']);
    if (kind !== null) groups.set(name, { name, kind, class: str(body['class']), label });
    else if (label !== null) groupLabels.set(name, label);
  }
  const il = doc['il'];
  return {
    il: typeof il === 'number' && Number.isInteger(il) ? il : 0,
    id,
    source: str(doc['source']),
    kind: str(doc['kind']),
    class: str(doc['class']),
    label: str(doc['label']),
    vendor: str(doc['vendor']),
    model: str(doc['model']),
    identifiers: strMap(doc['identifiers']),
    props,
    groups,
    groupLabels,
    xMqtt: strMap(doc['x-mqtt']),
  };
}

export const displayName = (desc: Descriptor): string => desc.label ?? desc.model ?? desc.id;

/** The property with the `available` role, if the device has one (A-1). */
export function availabilityProp(desc: Descriptor): Prop | null {
  for (const prop of desc.props.values()) if (prop.role === 'available' && prop.type === 'binary') return prop;
  return null;
}
