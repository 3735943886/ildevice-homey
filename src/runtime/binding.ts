// One paired Homey device, kept equal to its IL device.
import { isDeepStrictEqual } from 'node:util';
import { CommandError, type Device, type Prop } from '../core/index.ts';
import { planHomey, type HomeyValue, type Plan, type PlanOptions, type Write } from '../homey/index.ts';
import type { HomeyDevice } from './sdk.ts';

/** Homey gives a colour's hue and saturation as separate changes, this close together (ms). */
const TOGETHER = 300;
/** After a command, Homey stores what the user chose; by then (ms) what the device says counts. */
const SETTLE = 1000;

const REASONS: Readonly<Record<CommandError['code'], string>> = {
  unknown_device: 'The device is not known yet.',
  unavailable: 'The device is not available.',
  unknown_property: 'The device has no such property.',
  read_only: 'This cannot be changed.',
  requires_unmet: 'Not possible in the current state of the device.',
  invalid_value: 'The device does not accept this value.',
  out_of_range: 'The value is out of range.',
  bad_step: 'The value does not fit the steps of the device.',
};
export const explain = (error: unknown): Error =>
  error instanceof CommandError ? new Error(REASONS[error.code]) : error instanceof Error ? error : new Error(String(error));

export interface BindingHost {
  readonly planOptions: PlanOptions;
  device(id: string): Device | undefined;
  send(id: string, prop: string, value?: boolean | number | string): Promise<void>;
  log(...message: unknown[]): void;
}

export class Binding {
  readonly homey: HomeyDevice;
  readonly id: string;
  #host: BindingHost;
  #plan: Plan | null = null;
  #replan = true;
  #dirty = new Set<string>();
  #running: Promise<void> | null = null;
  #listening = new Set<string>();
  /** Changed since the last command. */
  #recent = new Set<string>();
  #timer: NodeJS.Timeout | null = null;
  #closed = false;

  constructor(homey: HomeyDevice, host: BindingHost) {
    this.homey = homey;
    this.id = homey.getData().id;
    this.#host = host;
  }

  /** The descriptor is there, or another one. */
  described(): Promise<void> {
    this.#replan = true;
    return this.sync();
  }

  changed(prop: Prop): void {
    for (const { id } of this.#touched(prop.name)) {
      this.#dirty.add(id);
      if (this.#timer) this.#recent.add(id);
    }
    void this.sync();
  }

  /** The producer refused a write: what the user chose must not stay shown. */
  rejected(prop: string): void {
    for (const { id } of this.#touched(prop)) this.#recent.add(id);
    this.#settleLater();
  }

  /** Settles when Homey has what the model has. */
  sync(): Promise<void> {
    this.#running ??= this.#run().finally(() => {
      this.#running = null;
    });
    return this.#running;
  }

  close(): void {
    this.#closed = true;
    if (this.#timer) clearTimeout(this.#timer);
  }

  #touched(prop: string): Plan['capabilities'][number][] {
    return this.#plan?.capabilities.filter(({ props }) => props.includes(prop)) ?? [];
  }

  async #run(): Promise<void> {
    await null; // what arrives in one go is one pass
    let pending = true;
    while (pending && !this.#closed) {
      const device = this.#host.device(this.id);
      if (device && this.#replan) {
        this.#replan = false;
        await this.#apply(device);
      }
      const dirty = [...this.#dirty];
      this.#dirty.clear();
      for (const id of dirty) await this.#value(id);
      await this.#availability();
      pending = this.#dirty.size > 0 || (this.#replan && this.#host.device(this.id) !== undefined);
    }
  }

  /** One failed call must not keep the rest from working. */
  async #try(what: string, call: () => Promise<unknown>): Promise<boolean> {
    if (this.#closed) return false;
    try {
      await call();
      return true;
    } catch (error) {
      this.#host.log(`${this.id}: ${what}: ${(error as Error).message}`);
      return false;
    }
  }

  async #apply(device: Device): Promise<void> {
    const plan = planHomey(device.desc, this.#host.planOptions);
    const { homey } = this;
    if (homey.getClass() !== plan.class) await this.#try(`class ${plan.class}`, () => homey.setClass(plan.class));
    const wanted = new Set(plan.capabilities.map(({ id }) => id));
    for (const id of homey.getCapabilities()) {
      if (!wanted.has(id) && await this.#try(`remove ${id}`, () => homey.removeCapability(id))) this.#listening.delete(id);
    }
    // Homey orders capabilities as added; one added later comes last, because moving it
    // would remove others with their Flows and Insights.
    for (const { id, options } of plan.capabilities) {
      if (!homey.hasCapability(id) && !await this.#try(`add ${id}`, () => homey.addCapability(id))) continue;
      let now: object = {};
      try {
        now = homey.getCapabilityOptions(id) ?? {};
      } catch { /* none yet */ }
      if (!isDeepStrictEqual({ ...now }, { ...options })) await this.#try(`options ${id}`, () => homey.setCapabilityOptions(id, options));
    }
    this.#plan = plan;
    for (const control of plan.controls) this.#listen(control.capabilities);
    for (const { id, props } of plan.capabilities) if (props.length > 0) this.#dirty.add(id);
  }

  #listen(ids: readonly string[]): void {
    const fresh = ids.filter((id) => this.homey.hasCapability(id) && !this.#listening.has(id));
    const [only] = fresh;
    if (only === undefined) return;
    for (const id of fresh) this.#listening.add(id);
    if (fresh.length === 1) this.homey.registerCapabilityListener(only, (value) => this.command({ [only]: value }));
    else this.homey.registerMultipleCapabilityListener(fresh, (values) => this.command(values), TOGETHER);
  }

  async #value(id: string): Promise<void> {
    const capability = this.#plan?.capabilities.find((each) => each.id === id);
    const device = this.#host.device(this.id);
    if (!capability || !device || !this.homey.hasCapability(id)) return;
    const value = capability.read(device.values);
    if ((this.homey.getCapabilityValue(id) ?? null) !== value) {
      await this.#try(`${id} = ${value}`, () => this.homey.setCapabilityValue(id, value));
    }
  }

  async #availability(): Promise<void> {
    const device = this.#host.device(this.id);
    if (device?.available) {
      if (!this.homey.getAvailable()) await this.#try('available', () => this.homey.setAvailable());
    } else if (this.homey.getAvailable()) {
      await this.#try('unavailable', () => this.homey.setUnavailable(device ? undefined : REASONS.unknown_device));
    }
  }

  /** What the user changed, by capability. */
  async command(changed: Record<string, HomeyValue>): Promise<void> {
    const writes: Write[] = [];
    const device = this.#host.device(this.id);
    try {
      if (!device || !this.#plan) throw new CommandError('unknown_device', '');
      for (const { capabilities, write } of this.#plan.controls) {
        const mine = Object.entries(changed).filter(([id]) => capabilities.includes(id));
        if (mine.length > 0) writes.push(...write(Object.fromEntries(mine), device.values));
      }
      if (writes.length > 0) this.#settleLater();
      for (const { prop, value } of writes) await this.#host.send(this.id, prop, value);
    } catch (error) {
      throw explain(error);
    }
  }

  #settleLater(): void {
    if (this.#closed) return;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      this.#timer = null;
      for (const id of this.#recent) this.#dirty.add(id);
      this.#recent.clear();
      void this.sync();
    }, SETTLE);
  }
}
