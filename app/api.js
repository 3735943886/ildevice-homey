'use strict';

module.exports = {
  async status({ homey }) {
    return homey.app.status();
  },
  async configure({ homey, body }) {
    return homey.app.configure(body);
  },
};
