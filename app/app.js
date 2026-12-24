'use strict';
const { readdirSync } = require('node:fs');
const { join } = require('node:path');
const Homey = require('homey');

const CONNECTION = 'connection';
// Nothing until the user chooses.
const NONE = { mode: 'none', prefixes: ['il'] };

// Names of properties and values by language: a copy of ildevice-translations (see translations/SOURCE.json).
const translations = Object.fromEntries(readdirSync(join(__dirname, 'translations'))
  .filter((file) => file.endsWith('.json') && file !== 'SOURCE.json')
  .map((file) => [file.slice(0, -5), require(`./translations/${file}`)]));

module.exports = class extends Homey.App {
  async onInit() {
    const { Hub } = await import('ildevice-homey/runtime');
    this.mqtt = await import('ildevice-homey/mqtt');
    this.hub = new Hub({
      translations,
      language: this.homey.i18n.getLanguage(),
      send: (command) => {
        if (!this.link) throw new Error('No MQTT connection is set up.');
        return this.link.send(command);
      },
      log: (...message) => this.log(...message),
      // Material Design Icons in drivers/il/assets/icons (see SOURCE.json there).
      icon: (name) => `/icons/${name}.svg`,
    });
    this.hub.registerFlow(this.homey.flow);
    await this.apply(this.connection()).catch((error) => this.log(error.message));
    this.log('ready');
  }

  connection() {
    const { prefix, ...stored } = this.homey.settings.get(CONNECTION) ?? {};
    // A stored `prefix` is read as a list of one.
    return { ...NONE, ...(prefix ? { prefixes: [prefix] } : {}), ...stored };
  }

  /** Replaces the link; on failure the old one is gone too, and status() shows why. */
  async apply(connection) {
    await this.link?.stop().catch((error) => this.log(error.message));
    this.link = null;
    // Not `this.error`: that is the SDK's read-only logging method.
    this.failure = undefined;
    if (connection.mode === 'none') return;
    const link = this.mqtt.link(connection, { prefixes: connection.prefixes, deliver: (message) => this.hub.receive(message), log: (text) => this.log(text) });
    try {
      await link.start();
    } catch (error) {
      this.failure = error.message;
      throw error;
    }
    this.link = link;
  }

  async configure(body) {
    const before = this.connection();
    // The page never sees the stored password: an empty one keeps it for the same user.
    const keep = !body.password && before.password && String(body.username ?? '').trim() === before.username;
    const connection = this.check(keep ? { ...body, password: before.password } : body);
    try {
      await this.apply(connection);
    } finally {
      this.homey.settings.set(CONNECTION, connection);
    }
    return this.status();
  }

  check(body) {
    const text = (value) => (typeof value === 'string' ? value.trim() : '');
    const lines = Array.isArray(body.prefixes) ? body.prefixes : String(body.prefixes ?? '').split('\n');
    const prefixes = lines.map(text).filter((line) => line !== '');
    const wrong = this.mqtt.checkPrefixes(prefixes);
    if (wrong) throw new Error(wrong);
    const auth = { ...(text(body.username) ? { username: text(body.username) } : {}), ...(body.password ? { password: String(body.password) } : {}) };
    let connection;
    if (body.mode === 'client') connection = { mode: 'client', url: this.mqtt.brokerUrl(text(body.url)), ...auth, prefixes };
    else if (body.mode === 'broker') connection = { mode: 'broker', host: text(body.host) || '0.0.0.0', port: Number(body.port), ...auth, prefixes };
    else return { ...NONE, prefixes };
    const problem = this.mqtt.checkConnection(connection);
    if (problem) throw new Error(problem);
    return connection;
  }

  async status() {
    const { password, ...connection } = this.connection();
    // For the settings page's commands: what producers on the LAN reach this Homey at.
    const address = await this.homey.cloud.getLocalAddress().then((at) => at.replace(/:\d+$/, ''), () => null);
    return {
      connection: { ...connection, hasPassword: Boolean(password) },
      address,
      link: this.link?.status ?? { connected: false, ...(this.failure ? { error: this.failure } : {}) },
      devices: this.hub.model.devices.size,
    };
  }

  async onUninit() {
    await this.link?.stop().catch(() => {});
  }
};
