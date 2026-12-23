// Checks a plan against Homey's own definitions (homey-lib) and this library's.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { HomeyValue, Plan } from '../src/homey/index.ts';

const lib = dirname(createRequire(import.meta.url).resolve('homey-lib/package.json'));
const read = (dir: string): Map<string, any> => new Map(readdirSync(dir).filter((name) => name.endsWith('.json'))
  .map((name) => [name.slice(0, -5), JSON.parse(readFileSync(join(dir, name), 'utf8'))]));
export const ours = read(fileURLToPath(new URL('../capabilities', import.meta.url)));
// Homey accepts what these lists name: a file alone (`relay`) is not enough.
const listed = (file: string): string[] => JSON.parse(readFileSync(join(lib, 'assets', file), 'utf8'));
const official = read(join(lib, 'assets/capability/capabilities'));
const known = new Map([...listed('capability/capabilities.json').map((id) => [id, official.get(id)] as const), ...ours]);
export const classes = new Set(listed('device/classes.json'));

export function checkValue(id: string, options: any, value: HomeyValue): void {
  const definition = { ...known.get(id.split('.')[0]!), ...options };
  if (value === null) return;
  const types: Record<string, string> = { boolean: 'boolean', number: 'number', enum: 'string', string: 'string' };
  assert.equal(typeof value, types[definition.type], `${id} = ${value}`);
  if (definition.type === 'enum') assert.ok(definition.values.some((item: any) => item.id === value), `${id} has no ${value}`);
}

export function checkPlan(plan: Plan): void {
  assert.ok(classes.has(plan.class), `class ${plan.class}`);
  const ids = plan.capabilities.map(({ id }) => id);
  assert.equal(new Set(ids).size, ids.length, 'ids are unique');
  for (const { id, options } of plan.capabilities) {
    const definition = known.get(id.split('.')[0]!);
    assert.ok(definition, `${id} is a capability`);
    assert.match(id, /^[a-z0-9_]+(\.[a-z0-9_]+)?$/);
    if (id.includes('.')) assert.ok(options.title?.en, `${id} has a title`);
    if (options.values) assert.ok(definition.type === 'enum' && options.values.length > 0, id);
    const min = options.min ?? definition.min;
    const max = options.max ?? definition.max;
    if (min !== undefined && max !== undefined) assert.ok(min < max, `${id} ${min}..${max}`);
  }
  const controlled = plan.controls.flatMap(({ capabilities }) => capabilities);
  assert.equal(new Set(controlled).size, controlled.length, 'each is controlled once');
  for (const id of controlled) assert.ok(ids.includes(id), `${id} is planned`);
  for (const { id, options } of plan.capabilities) {
    const definition = known.get(id.split('.')[0]!);
    const setable = options.setable ?? definition.setable;
    assert.equal(controlled.includes(id), setable, `${id} is ${setable ? '' : 'not '}settable`);
  }
}
