// An app's IL devices: the model, the paired Homey devices, pairing and Flow cards.
// The app feeds `receive` and gives `send`.
import { availabilityProp, displayName, IlModel, type Command, type Descriptor, type Device, type Message, type Prop, type Value } from '../core/index.ts';
import { homeyIcon, humanize, inLanguage, planHomey, propTexts, valueTexts, type CapabilityOptions, type Plan, type PlanOptions } from '../homey/index.ts';
import { Binding, explain } from './binding.ts';
import type { FlowItem, HomeyDevice, HomeyFlow } from './sdk.ts';

export interface HubOptions extends PlanOptions {
  /** Takes a command to the producer; a rejection is shown to the user. */
  send(command: Command): void | Promise<void>;
  log?(...message: unknown[]): void;
  /** Where the driver's assets hold an icon (`homeyIcon`'s names), e.g. `/icons/${name}.svg`; without, the driver's icon. */
  icon?(name: string): string | undefined;
}

export interface PairEntry {
  name: string;
  data: { id: string };
  class: string;
  capabilities: string[];
  capabilitiesOptions: Record<string, CapabilityOptions>;
  icon?: string;
}

const matches = (query: string, ...texts: string[]): boolean => {
  const wanted = query.trim().toLowerCase();
  return wanted === '' || texts.some((text) => text.toLowerCase().includes(wanted));
};

export class Hub {
  readonly model: IlModel;
  #options: HubOptions;
  #bindings = new Map<string, Binding>();
  #flow: HomeyFlow | null = null;
  /** The last value of each property: the first one after a start is no change. */
  #last = new Map<string, Map<string, Value>>();
  /** Sources whose presence is known. */
  #sources = new Set<string>();
  /** What is received now can only say how a device is, not that it came online or went offline. */
  #baseline = false;

  constructor(options: HubOptions) {
    this.#options = options;
    this.model = new IlModel({
      described: (device, previous) => {
        if (previous) this.#forgetRedefined(device, previous.props);
        void this.#bindings.get(device.desc.id)?.described();
      },
      removed: (id) => {
        this.#last.delete(id);
        void this.#bindings.get(id)?.described();
      },
      changed: (device, prop, value) => {
        this.#bindings.get(device.desc.id)?.changed(prop);
        if (value === null) return;
        if (availabilityProp(device.desc)?.name === prop.name && !this.#last.get(device.desc.id)?.has(prop.name)) this.#baseline = true;
        this.#trigger(device, prop, value);
      },
      available: (device, available) => {
        void this.#bindings.get(device.desc.id)?.sync();
        if (!this.#baseline) this.#fire(available ? 'il_connected' : 'il_disconnected', device, {}, {});
      },
      event: (device, prop, kind, data) => this.#fire('il_event', device, { event: prop.name, kind },
        { kind, data: Object.keys(data).length > 0 ? JSON.stringify(data) : '' }),
      rejected: (device, { prop, code, reason }) => {
        this.#log(`${device.desc.id}: ${prop} rejected: ${code} ${reason ?? ''}`);
        this.#bindings.get(device.desc.id)?.rejected(prop);
      },
    });
  }

  receive(message: Message): void {
    this.#baseline = message.msg === 'descriptor' || (message.msg === 'presence' && !this.#sources.has(message.source));
    if (message.msg === 'presence') this.#sources.add(message.source);
    this.model.receive(message);
  }

  /** Check a write and send it. */
  async send(id: string, prop: string, value?: unknown): Promise<void> {
    await this.#options.send(this.model.command(id, prop, value));
  }

  /** From a Homey device's `onInit`. */
  attach(homey: HomeyDevice): Promise<void> {
    const id = homey.getData().id;
    this.#bindings.get(id)?.close();
    const binding = new Binding(homey, {
      planOptions: this.#options,
      device: (device) => this.model.devices.get(device),
      send: (device, prop, value) => this.send(device, prop, value),
      log: (...message) => this.#log(...message),
    });
    this.#bindings.set(id, binding);
    return binding.described();
  }

  /** From a Homey device's `onUninit` or `onDeleted`. */
  detach(homey: HomeyDevice): void {
    const id = homey.getData().id;
    const binding = this.#bindings.get(id);
    if (binding?.homey !== homey) return;
    binding.close();
    this.#bindings.delete(id);
  }

  /**
   * For `onPairListDevices`. Leaves out what is paired already: Homey does so only for the same driver, and
   * a device paired by two drivers would be two devices of one key.
   */
  pairList(): PairEntry[] {
    return [...this.model.devices.values()].filter(({ desc }) => !this.#bindings.has(desc.id)).map(({ desc }) => {
      const plan = planHomey(desc, this.#options);
      return {
        name: displayName(desc),
        data: { id: desc.id },
        class: plan.class,
        capabilities: plan.capabilities.map(({ id }) => id),
        capabilitiesOptions: Object.fromEntries(plan.capabilities.map(({ id, options }) => [id, options])),
        ...this.#icon(desc, plan),
      };
    });
  }

  /** The cards of `flow/`, which the app has in its manifest. Once, from the app's `onInit`. */
  registerFlow(flow: HomeyFlow): void {
    this.#flow = flow;
    const { translations, language } = this.#options;
    /** A select's value by any of its names: a Flow outlives a change of language. */
    const typed = ({ desc }: Device, prop: Prop, text: unknown): boolean | number | string =>
      fromText(prop, String(text), (id) => Object.values(valueTexts(desc, prop, id, translations)));
    const props = (accept: (prop: Prop) => boolean) => async (query: string, args: { device: HomeyDevice }): Promise<FlowItem[]> => {
      const device = this.#of(args);
      return device === undefined ? [] : [...device.desc.props.values()]
        .filter(accept)
        .map((prop) => ({ id: prop.name, name: inLanguage(propTexts(device.desc, prop, translations), language), description: prop.unit === null ? prop.name : `${prop.name} (${prop.unit})` }))
        .filter(({ id, name }) => matches(query, id, name));
    };
    const valued = (prop: Prop): boolean => !['trigger', 'event', 'image'].includes(prop.type);

    const choices = (of: 'event' | 'property', any: boolean) => async (query: string, args: any): Promise<FlowItem[]> => {
      const desc = this.#of(args)?.desc;
      const prop = desc?.props.get(args[of]?.id);
      const items = desc && prop ? prop.options.map((id) => ({ id, name: inLanguage(valueTexts(desc, prop, id, translations), language) })) : [];
      return [...(any ? [{ id: '', name: 'Any' }] : []), ...items].filter(({ id, name }) => matches(query, id, name));
    };

    const changed = flow.getDeviceTriggerCard('il_changed');
    changed.registerArgumentAutocompleteListener('property', props(valued));
    changed.registerRunListener(async (args, state) => args.property.id === state.property);

    const event = flow.getDeviceTriggerCard('il_event');
    event.registerArgumentAutocompleteListener('event', props((prop) => prop.type === 'event'));
    event.registerArgumentAutocompleteListener('kind', choices('event', true));
    event.registerRunListener(async (args, state) => args.event.id === state.event && (args.kind.id === '' || args.kind.id === state.kind));

    const is = flow.getConditionCard('il_is');
    is.registerArgumentAutocompleteListener('property', props(valued));
    is.registerRunListener(async (args) => {
      const device = this.#of(args);
      const prop = device?.desc.props.get(args.property.id);
      const value = device?.values.get(args.property.id);
      return device !== undefined && prop !== undefined && value !== undefined && typed(device, prop, args.value) === value;
    });

    const set = flow.getActionCard('il_set');
    set.registerArgumentAutocompleteListener('property', props((prop) => prop.writable && prop.type !== 'trigger'));
    set.registerRunListener(async (args) => {
      const device = this.#of(args);
      const prop = device?.desc.props.get(args.property.id);
      await this.#act(args, args.property.id, device && prop ? typed(device, prop, args.value) : args.value);
    });

    // Cards for one type of property, whose values are chosen or numbers instead of typed text.
    const ofType = (type: Prop['type'], writable = false) => props((prop) => prop.type === type && (prop.writable || !writable));
    const current = (args: any): Value | undefined => this.#of(args)?.values.get(args.property.id);

    const switched = flow.getDeviceTriggerCard('il_switched');
    switched.registerArgumentAutocompleteListener('property', ofType('binary'));
    switched.registerRunListener(async (args, state) => args.property.id === state.property && (args.state === 'on') === state.value);

    const became = flow.getDeviceTriggerCard('il_became');
    became.registerArgumentAutocompleteListener('property', ofType('select'));
    became.registerArgumentAutocompleteListener('value', choices('property', true));
    became.registerRunListener(async (args, state) => args.property.id === state.property && (args.value.id === '' || args.value.id === state.value));

    const number = flow.getDeviceTriggerCard('il_number_changed');
    number.registerArgumentAutocompleteListener('property', ofType('number'));
    number.registerRunListener(async (args, state) => args.property.id === state.property);

    // Only on crossing the value, not on every change beyond it.
    const rose = flow.getDeviceTriggerCard('il_rose');
    rose.registerArgumentAutocompleteListener('property', ofType('number'));
    rose.registerRunListener(async (args, state) => args.property.id === state.property && state.previous <= args.value && state.value > args.value);
    const fell = flow.getDeviceTriggerCard('il_fell');
    fell.registerArgumentAutocompleteListener('property', ofType('number'));
    fell.registerRunListener(async (args, state) => args.property.id === state.property && state.previous >= args.value && state.value < args.value);

    // These run for every Flow of the device; getting them here shows a missing definition at the start.
    for (const id of ['il_connected', 'il_disconnected']) flow.getDeviceTriggerCard(id);

    const isOn = flow.getConditionCard('il_is_on');
    isOn.registerArgumentAutocompleteListener('property', ofType('binary'));
    isOn.registerRunListener(async (args) => current(args) === true);

    const optionIs = flow.getConditionCard('il_option_is');
    optionIs.registerArgumentAutocompleteListener('property', ofType('select'));
    optionIs.registerArgumentAutocompleteListener('value', choices('property', false));
    optionIs.registerRunListener(async (args) => current(args) === args.value.id);

    const above = flow.getConditionCard('il_above');
    above.registerArgumentAutocompleteListener('property', ofType('number'));
    above.registerRunListener(async (args) => {
      const value = current(args);
      return typeof value === 'number' && value > args.value;
    });

    flow.getConditionCard('il_is_online').registerRunListener(async (args) => this.#of(args)?.available === true);

    const turn = flow.getActionCard('il_switch_to');
    turn.registerArgumentAutocompleteListener('property', ofType('binary', true));
    turn.registerRunListener((args) => this.#act(args, args.property.id, args.state === 'on'));

    const choose = flow.getActionCard('il_choose');
    choose.registerArgumentAutocompleteListener('property', ofType('select', true));
    choose.registerArgumentAutocompleteListener('value', choices('property', false));
    choose.registerRunListener((args) => this.#act(args, args.property.id, args.value.id));

    const setNumber = flow.getActionCard('il_set_number');
    setNumber.registerArgumentAutocompleteListener('property', ofType('number', true));
    setNumber.registerRunListener((args) => this.#act(args, args.property.id, args.value));

    const press = flow.getActionCard('il_press');
    press.registerArgumentAutocompleteListener('property', props((prop) => prop.type === 'trigger'));
    press.registerRunListener((args) => this.#act(args, args.property.id));
  }

  #of(args: { device: HomeyDevice }): Device | undefined {
    return this.model.devices.get(args.device.getData().id);
  }

  async #act(args: { device: HomeyDevice }, prop: string, value?: unknown): Promise<void> {
    try {
      await this.send(args.device.getData().id, prop, value);
    } catch (error) {
      throw explain(error);
    }
  }

  #forgetRedefined(device: Device, before: ReadonlyMap<string, Prop>): void {
    const last = this.#last.get(device.desc.id);
    for (const name of [...(last?.keys() ?? [])]) {
      const [was, is] = [before.get(name), device.desc.props.get(name)];
      if (!was || !is || was.type !== is.type || was.unit !== is.unit) last?.delete(name);
    }
  }

  #trigger(device: Device, prop: Prop, value: Value): void {
    if (typeof value === 'object') return;
    const id = device.desc.id;
    const last = this.#last.get(id) ?? new Map<string, Value>();
    this.#last.set(id, last);
    const before = last.get(prop.name);
    last.set(prop.name, value);
    if (before === undefined || before === value) return;
    this.#fire('il_changed', device, { property: prop.name }, { value: String(value) });
    const [state, tokens] = [{ property: prop.name, value, previous: before }, { value, previous: before }];
    if (prop.type === 'binary') this.#fire('il_switched', device, state, {});
    else if (prop.type === 'select') this.#fire('il_became', device, state, tokens);
    else if (prop.type === 'number') {
      this.#fire('il_number_changed', device, state, tokens);
      this.#fire(value > before ? 'il_rose' : 'il_fell', device, state, tokens);
    }
  }

  #fire(card: string, device: Device, state: object, tokens: object): void {
    const homey = this.#bindings.get(device.desc.id)?.homey;
    if (!homey || !this.#flow) return;
    this.#flow.getDeviceTriggerCard(card).trigger(homey, tokens, state)
      .catch((error: Error) => this.#log(`${device.desc.id}: ${card}: ${error.message}`));
  }

  #icon(desc: Descriptor, plan: Plan): { icon?: string } {
    const name = homeyIcon(desc, plan);
    const path = name === null ? undefined : this.#options.icon?.(name);
    return path === undefined ? {} : { icon: path };
  }

  #log(...message: unknown[]): void {
    this.#options.log?.(...message);
  }
}

/** What a user typed in a Flow as the property's value; as it is when it is none. */
export function fromText(prop: Prop, typed: string, names: (id: string) => readonly string[] = () => []): boolean | number | string {
  const trimmed = typed.trim();
  const word = trimmed.toLowerCase();
  switch (prop.type) {
    case 'binary':
      return ['true', 'on', '1', 'yes'].includes(word) ? true : ['false', 'off', '0', 'no'].includes(word) ? false : typed;
    case 'number': return trimmed !== '' && Number.isFinite(Number(trimmed)) ? Number(trimmed) : typed;
    case 'select': {
      const value = prop.options.find((id) => id === typed)
        ?? prop.options.find((id) => id.toLowerCase() === word || humanize(id).toLowerCase() === word);
      if (value !== undefined) return value;
      // Two values may share a name; then it names neither.
      const named = prop.options.filter((id) => names(id).some((name) => name.toLowerCase() === word));
      return named.length === 1 ? named[0]! : typed;
    }
    default: return typed;
  }
}
