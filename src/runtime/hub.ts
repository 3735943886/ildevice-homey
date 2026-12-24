// An app's IL devices: the model, the paired Homey devices, pairing and Flow cards.
// The app feeds `receive` and gives `send`.
import { displayName, IlModel, type Command, type Descriptor, type Device, type Message, type Prop, type Value } from '../core/index.ts';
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
        if (value !== null) this.#trigger(device, prop, value);
      },
      available: (device) => void this.#bindings.get(device.desc.id)?.sync(),
      event: (device, prop, kind, data) => this.#fire('il_event', device, { event: prop.name, kind },
        { kind, data: Object.keys(data).length > 0 ? JSON.stringify(data) : '' }),
      rejected: (device, { prop, code, reason }) => {
        this.#log(`${device.desc.id}: ${prop} rejected: ${code} ${reason ?? ''}`);
        this.#bindings.get(device.desc.id)?.rejected(prop);
      },
    });
  }

  receive(message: Message): void {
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

  /** For `onPairListDevices`; Homey leaves out what is paired already. */
  pairList(): PairEntry[] {
    return [...this.model.devices.values()].map(({ desc }) => {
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
        .map((prop) => ({ id: prop.name, name: inLanguage(propTexts(device.desc, prop, translations), language), description: prop.name }))
        .filter(({ id, name }) => matches(query, id, name));
    };
    const valued = (prop: Prop): boolean => !['trigger', 'event', 'image'].includes(prop.type);

    const changed = flow.getDeviceTriggerCard('il_changed');
    changed.registerArgumentAutocompleteListener('property', props(valued));
    changed.registerRunListener(async (args, state) => args.property.id === state.property);

    const event = flow.getDeviceTriggerCard('il_event');
    event.registerArgumentAutocompleteListener('event', props((prop) => prop.type === 'event'));
    event.registerArgumentAutocompleteListener('kind', async (query, args) => {
      const desc = this.#of(args)?.desc;
      const prop = desc?.props.get(args.event?.id);
      const kinds = desc && prop ? prop.options.map((id) => ({ id, name: inLanguage(valueTexts(desc, prop, id, translations), language) })) : [];
      return [{ id: '', name: 'Any' }, ...kinds].filter(({ id, name }) => matches(query, id, name));
    });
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
    if (before !== undefined && before !== value) this.#fire('il_changed', device, { property: prop.name }, { value: String(value) });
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
