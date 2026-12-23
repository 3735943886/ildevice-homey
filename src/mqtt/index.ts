// IL over MQTT for a Homey app: either a client of the user's broker, or a broker in the app that
// producers connect to. Both feed one TopicMapping; nothing here knows any producer.
import { Aedes } from 'aedes';
import mqtt from 'mqtt';
import { createServer, type Server } from 'node:net';
import { TopicMapping, type Command, type Message, type Publication } from '../core/index.ts';

/** Connect to a broker, e.g. `mqtt://192.168.1.10:1883`, `mqtts://…`, or `192.168.1.10` (see brokerUrl). */
export interface ClientConnection {
  readonly mode: 'client';
  readonly url: string;
  readonly username?: string;
  readonly password?: string;
}

/** Be the broker: producers connect to the app. Without a username, anyone on the LAN may connect. */
export interface BrokerConnection {
  readonly mode: 'broker';
  readonly host: string;
  readonly port: number;
  readonly username?: string;
  readonly password?: string;
}

export type Connection = ClientConnection | BrokerConnection;

export interface LinkStatus {
  readonly connected: boolean;
  /** Broker mode: the clients connected now. */
  readonly clients?: number;
  readonly error?: string;
}

export interface LinkOptions {
  /** One or more IL prefixes (`il`, `il/tuya`, …), as Home Assistant has one entry for each. */
  readonly prefixes: readonly string[];
  deliver(message: Message): void;
  log?(text: string): void;
}

export const DEFAULT_PREFIXES: readonly string[] = ['il'];

/** What is wrong with a list of prefixes, or null. One may not lie under another: `il/tuya/x` would be ambiguous. */
export function checkPrefixes(prefixes: readonly string[]): string | null {
  if (prefixes.length === 0) return 'Give at least one prefix.';
  for (const prefix of prefixes) {
    if (prefix === '' || prefix.startsWith('/') || prefix.endsWith('/') || prefix.includes('//') || /[+#\0]/.test(prefix)) {
      return `The prefix "${prefix}" may not be empty, hold + or #, or start or end with /.`;
    }
  }
  for (const a of prefixes) {
    for (const b of prefixes) {
      if (a !== b && b.startsWith(`${a}/`)) return `The prefix "${b}" lies under "${a}".`;
    }
  }
  return new Set(prefixes).size === prefixes.length ? null : 'A prefix is given twice.';
}

/**
 * A device's key in the app: `<prefix>/<id>`, its descriptor topic. A device id holds no `/` (M-2), so
 * the last one splits it, and two prefixes may use the same id. Sources are keyed the same way.
 */
export const deviceKey = (prefix: string, id: string): string => `${prefix}/${id}`;

/** The prefixes' mappings, with their messages keyed by prefix. */
class Prefixes {
  readonly #mappings = new Map<string, TopicMapping>();

  constructor(options: LinkOptions, described: (mapping: TopicMapping, id: string) => void = () => {}) {
    for (const prefix of options.prefixes) {
      const mapping: TopicMapping = new TopicMapping(prefix, (message) => {
        if (message.msg === 'descriptor') described(mapping, (message.descriptor as { id: string }).id);
        options.deliver(keyed(prefix, message));
      }, (topic, error) => options.log?.(`${topic}: ${error.message}`));
      this.#mappings.set(prefix, mapping);
    }
  }

  get mappings(): Iterable<TopicMapping> {
    return this.#mappings.values();
  }

  get filters(): string[] {
    return [...this.mappings].flatMap((mapping) => mapping.filters);
  }

  /** Each mapping ignores what is not its own. */
  receive(publication: Publication): void {
    for (const mapping of this.mappings) mapping.receive(publication);
  }

  reset(): void {
    for (const mapping of this.mappings) mapping.reset();
  }

  publication(command: Command): { topic: string; payload: string } {
    const at = command.id.lastIndexOf('/');
    const mapping = at > 0 ? this.#mappings.get(command.id.slice(0, at)) : undefined;
    const publication = mapping?.publication({ ...command, id: command.id.slice(at + 1) });
    if (!publication) throw new Error(`unknown device ${command.id}`);
    return publication;
  }
}

function keyed(prefix: string, message: Message): Message {
  switch (message.msg) {
    case 'presence':
      return { ...message, source: deviceKey(prefix, message.source) };
    case 'descriptor': {
      const doc = message.descriptor as Record<string, unknown>;
      return {
        msg: 'descriptor',
        descriptor: { ...doc, id: deviceKey(prefix, String(doc['id'])), ...(typeof doc['source'] === 'string' ? { source: deviceKey(prefix, doc['source']) } : {}) },
      };
    }
    default:
      return { ...message, id: deviceKey(prefix, message.id) };
  }
}

/** A broker address as a URL: one without a scheme (`host` or `host:port`) is `mqtt://`. */
export function brokerUrl(address: string): string {
  const trimmed = address.trim();
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `mqtt://${trimmed}`;
}

/** What is wrong with a connection, or null. */
export function checkConnection(connection: Connection): string | null {
  if (connection.mode === 'client') {
    let url: URL;
    try {
      url = new URL(brokerUrl(connection.url));
    } catch {
      return 'The broker address is not a host or a URL.';
    }
    if (!['mqtt:', 'mqtts:', 'tcp:', 'ssl:', 'tls:'].includes(url.protocol)) return 'The broker URL must start with mqtt:// or mqtts://.';
    return url.hostname ? null : 'The broker address has no host.';
  }
  if (!Number.isInteger(connection.port) || connection.port < 1024 || connection.port > 65535) return 'The port must be 1024 to 65535.';
  if (!connection.username && connection.password) return 'A password needs a username.';
  return null;
}

export interface Link {
  readonly status: LinkStatus;
  start(): Promise<void>;
  /** QoS 1, not retained (M-9). Rejects for an unknown device or while disconnected. */
  send(command: Command): Promise<void>;
  stop(): Promise<void>;
}

export function link(connection: Connection, options: LinkOptions): Link {
  const problem = checkConnection(connection) ?? checkPrefixes(options.prefixes);
  if (problem) throw new Error(problem);
  return connection.mode === 'client' ? new ClientLink(connection, options) : new BrokerLink(connection, options);
}

/** Subscribes to the mapping's filters, then to each device's topics as its descriptor arrives. */
class ClientLink implements Link {
  #connection: ClientConnection;
  #options: LinkOptions;
  #prefixes: Prefixes;
  #client: mqtt.MqttClient | null = null;
  #subscribed = new Set<string>();
  #error: string | undefined;

  constructor(connection: ClientConnection, options: LinkOptions) {
    this.#connection = connection;
    this.#options = options;
    this.#prefixes = new Prefixes(options, (mapping, id) => this.#subscribe(mapping.topics(id)));
  }

  get status(): LinkStatus {
    return { connected: this.#client?.connected ?? false, ...(this.#error ? { error: this.#error } : {}) };
  }

  async start(): Promise<void> {
    const { username, password } = this.#connection;
    const url = brokerUrl(this.#connection.url);
    const client = mqtt.connect(url, {
      ...(username ? { username } : {}), ...(password ? { password } : {}),
      clientId: `homey-il-${Math.random().toString(16).slice(2, 10)}`, reconnectPeriod: 5000, connectTimeout: 10_000,
    });
    this.#client = client;
    client.on('connect', () => {
      this.#error = undefined;
      this.#options.log?.(`mqtt: connected to ${url}`);
      // A clean session: the broker replays what is retained.
      this.#prefixes.reset();
      const topics = [...this.#subscribed];
      this.#subscribed.clear();
      this.#subscribe([...this.#prefixes.filters, ...topics]);
    });
    client.on('message', (topic, payload, packet) => this.#prefixes.receive({ topic, payload, retain: packet.retain }));
    client.on('error', (error) => {
      if (this.#error !== error.message) this.#options.log?.(`mqtt: ${error.message}`);
      this.#error = error.message;
    });
  }

  #subscribe(topics: string[]): void {
    const fresh = topics.filter((topic) => !this.#subscribed.has(topic));
    if (fresh.length === 0) return;
    for (const topic of fresh) this.#subscribed.add(topic);
    if (this.#client?.connected) this.#client.subscribe(fresh, { qos: 1 }, (error) => error && this.#options.log?.(`mqtt: subscribe: ${error.message}`));
  }

  async send(command: Command): Promise<void> {
    const publication = this.#prefixes.publication(command);
    if (!this.#client?.connected) throw new Error('not connected to the broker');
    await this.#client.publishAsync(publication.topic, publication.payload, { qos: 1, retain: false });
  }

  async stop(): Promise<void> {
    await this.#client?.endAsync();
    this.#client = null;
  }
}

/** Reads every publication a producer makes: no subscriptions, and topics outside the prefix too. */
class BrokerLink implements Link {
  #connection: BrokerConnection;
  #options: LinkOptions;
  #prefixes: Prefixes;
  #broker: Aedes | null = null;
  #server: Server | null = null;
  #error: string | undefined;

  constructor(connection: BrokerConnection, options: LinkOptions) {
    this.#connection = connection;
    this.#options = options;
    this.#prefixes = new Prefixes(options);
  }

  get status(): LinkStatus {
    return {
      connected: this.#server?.listening ?? false, clients: this.#broker?.connectedClients ?? 0, ...(this.#error ? { error: this.#error } : {}),
    };
  }

  async start(): Promise<void> {
    const { host, port, username, password } = this.#connection;
    const broker = await Aedes.createBroker({
      authenticate: (_client, user, pass, done) => done(null, !username || (user === username && (pass?.toString() ?? '') === (password ?? ''))),
    });
    // Its own publications (commands, $SYS) have no client.
    broker.on('publish', (packet, client) => {
      if (client) this.#prefixes.receive({ topic: packet.topic, payload: packet.payload, retain: packet.retain });
    });
    broker.on('clientError', (client, error) => this.#options.log?.(`mqtt: ${client.id}: ${error.message}`));
    const server = createServer(broker.handle);
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.off('error', reject);
          resolve();
        });
      });
    } catch (error) {
      this.#error = (error as Error).message;
      await new Promise<void>((resolve) => broker.close(resolve));
      throw error;
    }
    server.on('error', (error) => {
      this.#error = error.message;
      this.#options.log?.(`mqtt: ${error.message}`);
    });
    this.#broker = broker;
    this.#server = server;
    this.#error = undefined;
    this.#options.log?.(`mqtt: broker on ${host}:${port}`);
  }

  async send(command: Command): Promise<void> {
    const publication = this.#prefixes.publication(command);
    const broker = this.#broker;
    if (!broker) throw new Error('the broker is not running');
    await new Promise<void>((resolve, reject) => broker.publish({
      cmd: 'publish', topic: publication.topic, payload: Buffer.from(publication.payload), qos: 1, retain: false, dup: false,
    }, (error) => (error ? reject(error) : resolve())));
  }

  async stop(): Promise<void> {
    const server = this.#server;
    const broker = this.#broker;
    this.#server = null;
    this.#broker = null;
    if (broker) await new Promise<void>((resolve) => broker.close(resolve));
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
