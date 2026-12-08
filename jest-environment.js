const { TestEnvironment } = require("jest-environment-jsdom");

// jsdom 21+ makes window.location unforgeable, so tests change the page URL
// through jsdom.reconfigure() instead (see setURL in lib/test/utils.ts).
class JSDOMEnvironmentWithReconfigure extends TestEnvironment {
  constructor(config, context) {
    super(config, context);
    this.global.jsdom = this.dom;
  }
}

module.exports = JSDOMEnvironmentWithReconfigure;
