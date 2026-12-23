// The consumer's state: IL messages in (il-messages.md), what changed out. No transport, no clock.
import { isDeepStrictEqual } from 'node:util';
import { availabilityProp, parseDescriptor, type Descriptor, type Prop } from './descriptor.ts';
import { checkCommand, messageValue, type RejectCode, type Value } from './values.ts';

export type Message =
  | { msg: 'descriptor'; descriptor: unknown }
  | { msg: 'remove'; id: string }
  | { msg: 'value'; id: string; prop: string; value: unknown }
  | { msg: 'absent'; id: string; prop: string }
  | { msg: 'event'; id: string; prop: string; kind: string; data?: EventData }
  | { msg: 'reject'; id: string; prop: string; code: string; reason?: string }
  | { msg: 'presence'; source: string; online: boolean };

export interface Command {
  readonly msg: 'command';
  readonly id: string;
  readonly prop: string;
  /** Canonical; left out for a trigger. */
  readonly value?: boolean | number | string;
}

export interface Device {
  readonly desc: Descriptor;
  readonly values: ReadonlyMap<string, Value>;
  /** The producer is reachable and the device says it is available (A-1, A-3, W-6). */
  readonly available: boolean;
}

/** What a host hears. A listener must not throw. */
export interface Listener {
  /** A new device, or a changed descriptor (`previous`). */
  described?(device: Device, previous: Descriptor | null): void;
  removed?(id: string): void;
  /** A property's value changed; null when it became absent. */
  changed?(device: Device, prop: Prop, value: Value | null): void;
  available?(device: Device, available: boolean): void;
  /** One occurrence of an `event` property. */
  event?(device: Device, prop: Prop, kind: string, data: EventData): void;
  /** The producer refused a write. */
  rejected?(device: Device, reject: { prop: string; code: string; reason: string | null }): void;
}

/** A write that would be refused. */
/** An occurrence's data (V-6): the declared fields it reported. */
export type EventData = Readonly<Record<string, boolean | number | string>>;

export class CommandError extends Error {
  readonly code: RejectCode | 'unknown_device' | 'unavailable';
  constructor(code: CommandError['code'], prop: string) {
    super(`${prop}: ${code}`);
    this.code = code;
  }
}

interface Entry extends Device {
  desc: Descriptor;
  doc: unknown;
  values: Map<string, Value>;
  available: boolean;
  /** What the device's own `available` property last said; null before it did. */
  reported: boolean | null;
}

export class IlModel {
  #entries = new Map<string, Entry>();
  #offline = new Set<string>();
  #listener: Listener;

  constructor(listener: Listener = {}) {
    this.#listener = listener;
  }

  get devices(): ReadonlyMap<string, Device> {
    return this.#entries;
  }

  /** Throws DescriptorError for an unusable descriptor; everything else that does not fit is ignored (W-3, W-5). */
  receive(message: Message): void {
    switch (message.msg) {
      case 'descriptor': return this.#describe(message.descriptor);
      case 'remove':
        if (this.#entries.delete(message.id)) this.#listener.removed?.(message.id);
        return;
      case 'presence': return this.#presence(message.source, message.online);
      case 'value': return this.#value(message.id, message.prop, message.value);
      case 'absent': return this.#value(message.id, message.prop, null);
      case 'event': {
        const entry = this.#entries.get(message.id);
        const prop = entry?.desc.props.get(message.prop);
        if (entry && prop?.type === 'event' && typeof message.kind === 'string' && message.kind !== '') {
          this.#listener.event?.(entry, prop, message.kind, eventData(prop, message.data));
        }
        return;
      }
      case 'reject': {
        const entry = this.#entries.get(message.id);
        const { prop, code, reason } = message;
        if (entry) this.#listener.rejected?.(entry, { prop, code, reason: reason ?? null });
        return;
      }
      default: return;
    }
  }

  /** A write to send to the producer; throws CommandError when it would be refused. */
  command(id: string, name: string, value?: unknown): Command {
    const entry = this.#entries.get(id);
    if (!entry) throw new CommandError('unknown_device', name);
    const checked = checkCommand(entry.desc, entry.values, name, value);
    if (!checked.ok) throw new CommandError(checked.code, name);
    if (!entry.available) throw new CommandError('unavailable', name);
    return checked.value === null ? { msg: 'command', id, prop: name } : { msg: 'command', id, prop: name, value: checked.value };
  }

  #describe(doc: unknown): void {
    const desc = parseDescriptor(doc);
    const known = this.#entries.get(desc.id);
    if (!known) {
      const entry: Entry = { desc, doc, values: new Map(), available: false, reported: null };
      entry.available = this.#availability(entry);
      this.#entries.set(desc.id, entry);
      this.#listener.described?.(entry, null);
      return;
    }
    if (isDeepStrictEqual(known.doc, doc)) return; // not a command to clear the cache
    const previous = known.desc;
    known.desc = desc;
    known.doc = doc;
    // A removed or redefined property must not keep its value.
    for (const name of [...known.values.keys()]) {
      const was = previous.props.get(name);
      const is = desc.props.get(name);
      if (!was || !is || was.type !== is.type || was.unit !== is.unit || was.role !== is.role) known.values.delete(name);
    }
    if (availabilityProp(previous)?.name !== availabilityProp(desc)?.name) known.reported = null;
    this.#listener.described?.(known, previous);
    this.#update(known);
  }

  #value(id: string, name: string, raw: unknown): void {
    const entry = this.#entries.get(id);
    const prop = entry?.desc.props.get(name);
    if (!entry || !prop) return;
    const value = raw === null ? null : messageValue(prop, raw);
    const before = entry.values.get(name) ?? null;
    if (value === null) entry.values.delete(name);
    else entry.values.set(name, value);
    if (availabilityProp(entry.desc)?.name === name) entry.reported = value === true;
    if (!isDeepStrictEqual(before, value)) this.#listener.changed?.(entry, prop, value);
    this.#update(entry);
  }

  #presence(source: string, online: boolean): void {
    if (online) this.#offline.delete(source);
    else this.#offline.add(source);
    for (const entry of this.#entries.values()) if (entry.desc.source === source) this.#update(entry);
  }

  #availability(entry: Entry): boolean {
    if (entry.desc.source !== null && this.#offline.has(entry.desc.source)) return false;
    return availabilityProp(entry.desc) === null || entry.reported === true;
  }

  #update(entry: Entry): void {
    const available = this.#availability(entry);
    if (available === entry.available) return;
    entry.available = available;
    this.#listener.available?.(entry, available);
  }
}

/** V-6: only the fields the property declares, each of its type; a select value it does not list is left out (V-3). */
export function eventData(prop: Prop, data: unknown): EventData {
  const out: Record<string, boolean | number | string> = {};
  if (prop.data === null || typeof data !== 'object' || data === null || Array.isArray(data)) return out;
  for (const [name, value] of Object.entries(data)) {
    const field = prop.data.get(name);
    if (!field) continue;
    const fits = field.type === 'binary' ? typeof value === 'boolean'
      : field.type === 'number' ? typeof value === 'number' && Number.isFinite(value)
        : typeof value === 'string' && (field.type === 'text' || field.options.includes(value));
    if (fits) out[name] = value as boolean | number | string;
  }
  return out;
}
