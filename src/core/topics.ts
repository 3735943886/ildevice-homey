// The MQTT mapping (il-mqtt.md): topics and payloads to IL messages and back. Nothing here
// connects anywhere: the messages may come from a broker or from a producer in this process.
import { DescriptorError, parseDescriptor, type Descriptor, type Prop } from './descriptor.ts';
import type { Command, EventData, Message } from './model.ts';
import type { Value } from './values.ts';

export interface Publication {
  readonly topic: string;
  readonly payload: string | Uint8Array;
  /** From a broker: replayed on subscribe. From a producer in this process: published as retained. */
  readonly retain: boolean;
}

/** M-2. */
export function validDeviceId(id: string): boolean {
  return id !== '' && !id.startsWith('_') && !/[/+#\0]/.test(id);
}

export const presenceTopic = (prefix: string, source: string): string => `${prefix}/_producer/${source}`;

const fill = (template: string, id: string, prop: string): string =>
  template.replace(/\{(id|prop)\}/g, (_, name) => (name === 'id' ? id : prop));

function propTopic(desc: Descriptor, prefix: string, name: string, which: 'state' | 'set'): string {
  const template = desc.props.get(name)?.xMqtt.get(which) ?? desc.xMqtt.get(which)
    ?? `${prefix}/{id}/{prop}${which === 'set' ? '/set' : ''}`;
  return fill(template, desc.id, name);
}
export const stateTopic = (desc: Descriptor, prefix: string, prop: string): string => propTopic(desc, prefix, prop, 'state');
export const setTopic = (desc: Descriptor, prefix: string, prop: string): string => propTopic(desc, prefix, prop, 'set');
export const rejectTopic = (desc: Descriptor, prefix: string): string =>
  fill(desc.xMqtt.get('reject') ?? `${prefix}/{id}/reject`, desc.id, '');

const text = (payload: string | Uint8Array): string => (typeof payload === 'string' ? payload : new TextDecoder().decode(payload));

/** A state payload as a value; null when it is absent or does not fit the type (section 3). */
export function decodeState(prop: Prop, payload: string | Uint8Array): Value | null {
  if (prop.type === 'image') {
    const bytes = typeof payload === 'string' ? Buffer.from(payload) : payload;
    return bytes.length > 0 ? bytes : null;
  }
  const raw = text(payload);
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  switch (prop.type) {
    case 'binary': {
      const word = trimmed.toLowerCase();
      if (['true', 'on', '1'].includes(word)) return true;
      return ['false', 'off', '0'].includes(word) ? false : null;
    }
    case 'number': {
      let number: unknown;
      try {
        number = JSON.parse(trimmed);
      } catch {
        return null;
      }
      return typeof number === 'number' && Number.isFinite(number) ? number + 0 : null;
    }
    case 'select':
    case 'text': return raw;
    default: return null;
  }
}

/** The payload of a write. */
export const encodeCommand = (command: Command): string => (command.value === undefined ? '' : String(command.value));

interface Located {
  desc: Descriptor;
  states: string[];
  reject: string;
}

/**
 * Turns publications into messages. Retained payloads are kept, so that a value published
 * before its descriptor is delivered with it (a producer in this process has no broker to
 * replay it). `reset()` after losing the connection: the broker replays what still holds.
 */
export class TopicMapping {
  readonly prefix: string;
  #deliver: (message: Message) => void;
  #onInvalid: (topic: string, error: Error) => void;
  #devices = new Map<string, Located>();
  /** State topic to the properties there. */
  #states = new Map<string, { id: string; prop: Prop }[]>();
  #rejects = new Map<string, Set<string>>();
  #retained = new Map<string, string | Uint8Array>();

  constructor(prefix: string, deliver: (message: Message) => void, onInvalid: (topic: string, error: Error) => void = () => {}) {
    this.prefix = prefix;
    this.#deliver = deliver;
    this.#onInvalid = onInvalid;
  }

  /** What a broker connection subscribes to before any device is known. */
  get filters(): string[] {
    return [`${this.prefix}/+`, `${this.prefix}/+/descriptor`, `${this.prefix}/_producer/+`];
  }

  /** What it subscribes to for a device once its descriptor arrived. */
  topics(id: string): string[] {
    const located = this.#devices.get(id);
    return located ? [...located.states, located.reject] : [];
  }

  reset(): void {
    this.#retained.clear();
  }

  receive({ topic, payload, retain }: Publication): void {
    const source = this.#source(topic);
    if (source !== null) return this.#presence(source, text(payload).trim().toLowerCase());
    const id = this.#descriptorId(topic);
    if (id !== null) return this.#describe(topic, id, payload);
    // A broker delivers later updates live, without the flag.
    if (retain || this.#retained.has(topic)) {
      if (payload.length === 0) this.#retained.delete(topic);
      else this.#retained.set(topic, payload);
    }
    for (const id of this.#rejects.get(topic) ?? []) this.#reject(id, payload);
    for (const { id, prop } of this.#states.get(topic) ?? []) this.#state(id, prop, payload, retain);
  }

  /** Where and what to publish for a command (QoS 1, not retained: M-9); null for an unknown device. */
  publication(command: Command): { topic: string; payload: string } | null {
    const located = this.#devices.get(command.id);
    return located ? { topic: setTopic(located.desc, this.prefix, command.prop), payload: encodeCommand(command) } : null;
  }

  #source(topic: string): string | null {
    const base = `${this.prefix}/_producer/`;
    const source = topic.startsWith(base) ? topic.slice(base.length) : '';
    return source !== '' && !source.includes('/') ? source : null;
  }

  /** `<prefix>/<id>`, and the `<prefix>/<id>/descriptor` extension. */
  #descriptorId(topic: string): string | null {
    if (!topic.startsWith(`${this.prefix}/`)) return null;
    const [id = '', last, ...rest] = topic.slice(this.prefix.length + 1).split('/');
    return rest.length === 0 && (last === undefined || last === 'descriptor') && validDeviceId(id) ? id : null;
  }

  #presence(source: string, word: string): void {
    if (word === 'online' || word === '') this.#deliver({ msg: 'presence', source, online: true });
    else if (word === 'offline') this.#deliver({ msg: 'presence', source, online: false });
  }

  #describe(topic: string, id: string, payload: string | Uint8Array): void {
    if (payload.length === 0) {
      this.#release(id);
      this.#deliver({ msg: 'remove', id });
      return;
    }
    let doc: unknown;
    let desc: Descriptor;
    try {
      doc = JSON.parse(text(payload));
      desc = parseDescriptor(doc);
      if (desc.id !== id) throw new DescriptorError(`the descriptor carries the id ${desc.id}`);
    } catch (error) {
      this.#onInvalid(topic, error as Error);
      return;
    }
    const before = new Map((this.#devices.get(id)?.states ?? []).map((state) => [state, this.#propsAt(state, id)]));
    this.#release(id);
    const located: Located = { desc, states: [], reject: rejectTopic(desc, this.prefix) };
    for (const prop of desc.props.values()) {
      if (prop.type === 'trigger') continue; // M-4
      const state = stateTopic(desc, this.prefix, prop.name);
      located.states.push(state);
      this.#states.set(state, [...(this.#states.get(state) ?? []), { id, prop }]);
    }
    this.#rejects.set(located.reject, (this.#rejects.get(located.reject) ?? new Set()).add(id));
    this.#devices.set(id, located);
    this.#deliver({ msg: 'descriptor', descriptor: doc });
    // Values already there for what this descriptor introduces; an old event is no occurrence (M-3).
    for (const state of located.states) {
      const kept = this.#retained.get(state);
      if (kept === undefined) continue;
      for (const prop of this.#propsAt(state, id)) {
        const known = before.get(state)?.find(({ name }) => name === prop.name);
        if (prop.type !== 'event' && !(known && known.type === prop.type && known.unit === prop.unit && known.role === prop.role)) {
          this.#state(id, prop, kept, true);
        }
      }
    }
  }

  #propsAt(topic: string, id: string): Prop[] {
    return (this.#states.get(topic) ?? []).filter((at) => at.id === id).map(({ prop }) => prop);
  }

  #release(id: string): void {
    const located = this.#devices.get(id);
    if (!located) return;
    this.#devices.delete(id);
    for (const state of located.states) {
      const others = (this.#states.get(state) ?? []).filter((at) => at.id !== id);
      if (others.length > 0) this.#states.set(state, others);
      else this.#states.delete(state);
    }
    const ids = this.#rejects.get(located.reject);
    ids?.delete(id);
    if (ids?.size === 0) this.#rejects.delete(located.reject);
  }

  #state(id: string, prop: Prop, payload: string | Uint8Array, retain: boolean): void {
    if (prop.type === 'event') {
      if (retain) return; // M-3
      if (prop.data === null) {
        const kind = text(payload).trim();
        if (kind !== '') this.#deliver({ msg: 'event', id, prop: prop.name, kind });
        return;
      }
      // M-16: by the descriptor, one JSON object `{kind, data?}`; anything else is no occurrence.
      let body: unknown;
      try {
        body = JSON.parse(text(payload));
      } catch {
        return;
      }
      if (typeof body !== 'object' || body === null || Array.isArray(body)) return;
      const { kind, data } = body as { kind?: unknown; data?: unknown };
      if (typeof kind !== 'string' || kind === '') return;
      this.#deliver({ msg: 'event', id, prop: prop.name, kind,
        ...(typeof data === 'object' && data !== null && !Array.isArray(data) && { data: data as EventData }) });
      return;
    }
    const value = decodeState(prop, payload);
    this.#deliver(value === null ? { msg: 'absent', id, prop: prop.name } : { msg: 'value', id, prop: prop.name, value });
  }

  #reject(id: string, payload: string | Uint8Array): void {
    let body: unknown;
    try {
      body = JSON.parse(text(payload));
    } catch {
      body = { reason: text(payload) };
    }
    const field = (name: string): string | undefined => {
      const value = typeof body === 'object' && body !== null ? (body as Record<string, unknown>)[name] : undefined;
      return typeof value === 'string' ? value : undefined;
    };
    const reason = field('reason');
    this.#deliver({ msg: 'reject', id, prop: field('prop') ?? '', code: field('code') ?? '', ...(reason !== undefined && { reason }) });
  }
}
