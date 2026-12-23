// The parts of the Homey SDK used here, so that nothing imports it and tests can stand in for it.
import type { CapabilityOptions, HomeyValue } from '../homey/index.ts';

export interface HomeyDevice {
  getData(): { id: string };
  getClass(): string;
  setClass(name: string): Promise<void>;
  getCapabilities(): string[];
  hasCapability(id: string): boolean;
  addCapability(id: string): Promise<void>;
  removeCapability(id: string): Promise<void>;
  getCapabilityOptions(id: string): object;
  setCapabilityOptions(id: string, options: CapabilityOptions): Promise<void>;
  getCapabilityValue(id: string): unknown;
  setCapabilityValue(id: string, value: HomeyValue): Promise<void>;
  registerCapabilityListener(id: string, listener: (value: HomeyValue) => Promise<void>): void;
  registerMultipleCapabilityListener(
    ids: string[], listener: (values: Record<string, HomeyValue>) => Promise<void>, debounce: number): void;
  getAvailable(): boolean;
  setAvailable(): Promise<void>;
  setUnavailable(message?: string): Promise<void>;
}

export interface FlowItem {
  name: string;
  id: string;
  description?: string;
}
type Args = any;
interface FlowCard {
  registerRunListener(listener: (args: Args, state: Args) => Promise<boolean | void>): unknown;
  registerArgumentAutocompleteListener(name: string, listener: (query: string, args: Args) => Promise<FlowItem[]>): unknown;
}
export interface HomeyFlow {
  getDeviceTriggerCard(id: string): FlowCard & { trigger(device: HomeyDevice, tokens: object, state: object): Promise<unknown> };
  getConditionCard(id: string): FlowCard;
  getActionCard(id: string): FlowCard;
}
