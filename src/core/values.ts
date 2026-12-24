// Property values: their types, and checking a write (il.md sections 4 and 5).
import type { Descriptor, Prop, Requires } from './descriptor.ts';

export type Value = boolean | number | string | Uint8Array;

/** A value of a JSON message (il-messages.md W-2) as the property's, or null when it does not fit. */
export function messageValue(prop: Prop, value: unknown): Value | null {
  switch (prop.type) {
    case 'binary': return typeof value === 'boolean' ? value : null;
    case 'number': return typeof value === 'number' && Number.isFinite(value) ? value : null;
    // V-3: an unlisted select value is shown as it is.
    case 'select':
    case 'text': return typeof value === 'string' && value !== '' ? value : null;
    case 'image': {
      if (value instanceof Uint8Array) return value.length > 0 ? value : null;
      const bytes = typeof value === 'string' ? Buffer.from(value, 'base64') : null;
      return bytes && bytes.length > 0 ? bytes : null;
    }
    default: return null; // a trigger or an event never has a value
  }
}

export type RejectCode =
  | 'unknown_property' | 'read_only' | 'requires_unmet' | 'invalid_value' | 'out_of_range' | 'bad_step';
/** `value` is canonical (C-2); null for a trigger. */
export type Checked = { readonly ok: true; readonly value: boolean | number | string | null } | { readonly ok: false; readonly code: RejectCode };

const NUMBER = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;
const rejected = (code: RejectCode): Checked => ({ ok: false, code });

function met(requires: Requires, values: ReadonlyMap<string, Value>): boolean {
  const value = values.get(requires.prop);
  return requires.in === null ? value === true : typeof value === 'string' && requires.in.includes(value);
}

/** Whether the property accepts writes now (its `requires`). */
export function requiresMet(prop: Prop, values: ReadonlyMap<string, Value>): boolean {
  return !prop.requiresInvalid && (prop.requires === null || met(prop.requires, values));
}

function toBool(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value;
  if (value === 1 || value === 0) return value === 1;
  if (typeof value !== 'string') return null;
  const text = value.trim().toLowerCase();
  if (['true', 'on', '1'].includes(text)) return true;
  return ['false', 'off', '0'].includes(text) ? false : null;
}

function toNumber(value: unknown): number | null {
  const number = typeof value === 'number' ? value
    : typeof value === 'string' && NUMBER.test(value.trim()) ? Number(value) : NaN;
  return Number.isFinite(number) ? number + 0 : null; // + 0: no negative zero
}

/** Check a write in the order of il.md section 5. `values` are the property values now held. */
export function checkCommand(desc: Descriptor, values: ReadonlyMap<string, Value>, name: string, value: unknown): Checked {
  const prop = desc.props.get(name);
  if (!prop) return rejected('unknown_property');
  if (!prop.writable) return rejected('read_only');
  if (!requiresMet(prop, values)) return rejected('requires_unmet');
  switch (prop.type) {
    case 'trigger': return { ok: true, value: null };
    case 'binary': {
      const on = toBool(value);
      return on === null ? rejected('invalid_value') : { ok: true, value: on };
    }
    case 'number': {
      const number = toNumber(value);
      if (number === null) return rejected('invalid_value');
      if ((prop.min !== null && number < prop.min) || (prop.max !== null && number > prop.max)) return rejected('out_of_range');
      if (prop.step !== null && prop.step > 0) {
        const steps = (number - (prop.min ?? 0)) / prop.step;
        if (Math.abs(steps - Math.round(steps)) > 1e-9) return rejected('bad_step'); // C-3
      }
      return { ok: true, value: number };
    }
    case 'select':
      return typeof value === 'string' && prop.options.includes(value) ? { ok: true, value } : rejected('invalid_value');
    case 'text':
      return typeof value === 'string' && value !== '' ? { ok: true, value } : rejected('invalid_value');
    default: return rejected('read_only');
  }
}
