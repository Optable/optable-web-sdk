import { parseUserAgent } from "./userAgent";
import fixtures from "./userAgent.fixtures.json";

describe("parseUserAgent", () => {
  // The expected results were recorded from Bowser.parse (bowser 2.14.1).
  it.each(fixtures)("parses $ua", ({ ua, expected }) => {
    expect(parseUserAgent(ua)).toEqual(expected);
  });

  it("returns empty sections for an empty user agent", () => {
    expect(parseUserAgent("")).toEqual({ browser: {}, os: {}, platform: {}, engine: {} });
  });
});
