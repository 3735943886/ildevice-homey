import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseDescriptor } from '../src/core/index.ts';
import { planHomey, type Catalogs } from '../src/homey/index.ts';
import { Hub } from '../src/runtime/index.ts';
import { checkPlan } from './homey-lib.ts';

const translations: Catalogs = {
  en: { properties: { cycle_phase: { name: 'Phase', states: { rinsing: 'Rinse' } }, freezer_temperature: { name: 'Freezer' } } },
  ko: {
    properties: {
      cycle_phase: { name: '단계', states: { rinsing: '헹굼' } }, wind: { name: '바람', states: { a: '같음', b: '같음', low: '약하게' } },
      freezer_temperature: { name: '냉동실 온도' }, temperature: { name: '온도' }, lamp: { name: '조명' },
      notification: { name: '알림', events: { done: '완료' } },
    },
    roles: { fan_speed: { states: { low: '약풍', high: '강풍' } } },
  },
};
const select = (options: string[], more = {}) => ({ type: 'select', options, ...more });
const doc = {
  il: 0, id: 'd', groups: { lamp: { kind: 'light' }, freezer: { label: 'Freezer' } },
  props: {
    phase: select(['rinsing', 'spin_dry'], { label: 'Cycle phase' }),
    wind: select(['a', 'b', 'low', 'high'], { rw: true, role: 'fan_speed' }),
    freezer_temperature: { type: 'number', unit: '°C', class: 'temperature', group: 'freezer' },
    other: { type: 'number', unit: '°C', class: 'temperature', label: '거실 Temperature' },
    constructor: select(['valueOf'], { rw: true }),
    lamp_on: { type: 'binary', rw: true, role: 'on', group: 'lamp' },
    notification: { type: 'event', options: ['done', 'constructor'] },
  },
};

test('titles and values come from the catalogs, else from the descriptor', () => {
  const plan = planHomey(parseDescriptor(doc), { translations, language: 'ko' });
  checkPlan(plan);
  const of = (id: string) => plan.capabilities.find((each) => each.id === id)!;
  assert.deepEqual(of('il_text.phase').options.title, { en: 'Phase', ko: '단계' });
  const phase = (value: string) => of('il_text.phase').read(new Map([['phase', value]]));
  assert.deepEqual([phase('rinsing'), phase('spin_dry'), phase('constructor')], ['헹굼', 'Spin dry', 'Constructor']);
  assert.deepEqual(of('il_enum.wind').options.values!.map(({ title }) => title),
    [{ en: 'A', ko: '같음' }, { en: 'B', ko: '같음' }, { en: 'Low', ko: '약하게' }, { en: 'High', ko: '강풍' }]);
  assert.deepEqual(of('measure_temperature.freezer_temperature').options.title, { en: 'Freezer', ko: '냉동실 온도' });
  assert.deepEqual(of('measure_temperature.other').options.title, { en: '거실 Temperature' }, 'not the ASCII part of a title');
  assert.deepEqual(of('il_enum.constructor').options.title, { en: 'Constructor' });
  assert.deepEqual(of('onoff.lamp').options.title, { en: 'Lamp', ko: '조명' });
  const plain = planHomey(parseDescriptor(doc)).capabilities.find(({ id }) => id === 'il_text.phase')!;
  assert.deepEqual([plain.options.title, plain.read(new Map([['phase', 'rinsing']]))], [{ en: 'Cycle phase' }, 'Rinsing']);
});

test('Flow cards list translated names and take a value by any of them', async () => {
  const cards = new Map<string, any>();
  const card = (id: string) => {
    const made = cards.get(id) ?? {
      auto: {} as any,
      registerRunListener(run: unknown) { this.run = run; },
      registerArgumentAutocompleteListener(name: string, listener: unknown) { this.auto[name] = listener; },
    };
    cards.set(id, made);
    return made;
  };
  const sent: unknown[] = [];
  const hub = new Hub({ translations, language: 'ko', send: ({ value }: any) => { sent.push(value); } });
  hub.registerFlow({ getDeviceTriggerCard: card, getConditionCard: card, getActionCard: card } as any);
  hub.receive({ msg: 'descriptor', descriptor: doc });
  const device = { getData: () => ({ id: 'd' }) };
  assert.ok(hub.model.devices.has('d'));
  assert.deepEqual(await cards.get('il_changed').auto.property('단계', { device }), [{ id: 'phase', name: '단계', description: 'phase' }]);
  assert.deepEqual((await cards.get('il_event').auto.kind('', { device, event: { id: 'notification' } })).map(({ name }: any) => name),
    ['Any', '완료', 'Constructor']);
  for (const value of ['강풍', 'High', 'high']) await cards.get('il_set').run({ device, property: { id: 'wind' }, value });
  assert.deepEqual(sent, ['high', 'high', 'high']);
  await assert.rejects(cards.get('il_set').run({ device, property: { id: 'wind' }, value: '같음' }), 'two values have this name');
});

const checkout = process.env['ILDEVICE_TRANSLATIONS'] ?? fileURLToPath(new URL('../../ildevice-translations', import.meta.url));
test('the app has an unedited copy of the catalog', { skip: !existsSync(checkout) }, () => {
  const at = (file: string) => readFileSync(new URL(`../app/${file}`, import.meta.url), 'utf8');
  const { commit } = JSON.parse(at('translations/SOURCE.json'));
  const git = (...args: string[]) => execFileSync('git', ['-C', checkout, ...args], { encoding: 'utf8' });
  const files = git('ls-tree', '--name-only', commit, 'translations/').trim().split('\n').map((path) => path.slice('translations/'.length));
  assert.deepEqual(readdirSync(new URL('../app/translations', import.meta.url)).filter((file) => file !== 'SOURCE.json').sort(), files.sort());
  for (const file of files) assert.equal(at(`translations/${file}`), git('show', `${commit}:translations/${file}`), file);
  assert.equal(at('LICENSE'), git('show', `${commit}:COPYING`));
});
