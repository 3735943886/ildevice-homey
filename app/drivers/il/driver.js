'use strict';
const Homey = require('homey');
const kinds = require('../../drivers.json');

// Also the driver of every kind in drivers.json (see build.sh); `il` itself lists devices of any kind.
module.exports = class extends Homey.Driver {
  async onPairListDevices() {
    const { app } = this.homey;
    // The list template shows an error's message, which says what to do.
    if (app.hub.model.devices.size === 0) {
      throw new Error(this.homey.__(app.connection().mode === 'none' ? 'pair.notConfigured' : 'pair.none'));
    }
    const devices = app.hub.pairList();
    const classes = kinds[this.id]?.classes;
    if (!classes) return devices;
    const mine = devices.filter((device) => classes.includes(device.class));
    if (mine.length === 0) throw new Error(this.homey.__('pair.noneOfKind'));
    return mine;
  }
};
