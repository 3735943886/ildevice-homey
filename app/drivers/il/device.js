'use strict';
const Homey = require('homey');

module.exports = class extends Homey.Device {
  async onInit() {
    const started = Date.now();
    const { app } = this.homey;
    await app.hub.attach(this);
    const values = this.getCapabilities().map((id) => `${id}=${this.getCapabilityValue(id)}`).join(', ');
    app.log('attached', this.getData().id, this.getClass(), `${Date.now() - started} ms:`, values);
  }

  async onUninit() {
    this.homey.app.hub.detach(this);
  }

  async onDeleted() {
    this.homey.app.hub.detach(this);
  }
};
