'use strict';
const Homey = require('homey');

module.exports = class extends Homey.Driver {
  async onPairListDevices() {
    const { app } = this.homey;
    const devices = app.hub.pairList();
    if (devices.length > 0) return devices;
    // The list template shows the message, which says what to do.
    throw new Error(this.homey.__(app.connection().mode === 'none' ? 'pair.notConfigured' : 'pair.none'));
  }
};
