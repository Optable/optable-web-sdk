import { buildRequest } from "./network";
import { default as buildInfo } from "../build.json";
import { getConsent } from "./regs/consent";

describe("buildRequest", () => {
  afterEach(() => {
    window.__tcfapi = undefined;
  });

  it("preserves path query string", () => {
    const dcn = {
      cookies: true,
      host: "host",
      site: "site",
      node: "my-node",
      consent: { reg: "can", gpp: "gpp", gppSectionIDs: [1, 2] },
      sessionID: "123",
      skipEnrichment: true,
    };

    const req = { method: "GET" };
    const request = buildRequest("/path?query=string", dcn, req);

    const url = new URL(request.url);
    expect(url.host).toBe("host");
    expect(url.protocol).toBe("https:");
    expect(url.pathname).toBe("/path");
    expect([...url.searchParams.entries()]).toEqual([
      ["query", "string"],
      ["osdk", `web-${buildInfo.version}`],
      ["sid", "123"],
      ["skip_enrichment", "true"],
      ["t", dcn.node],
      ["o", dcn.site],
      ["gpp", "gpp"],
      ["gpp_sid", "1,2"],
      ["cookies", "yes"],
    ]);
  });

  it("uses http when insecure is true", () => {
    const dcn = {
      cookies: true,
      host: "host",
      site: "site",
      consent: {},
      sessionID: "123",
      insecure: true,
    };

    const request = buildRequest("/path", dcn, { method: "GET" });
    const url = new URL(request.url);
    expect(url.protocol).toBe("http:");
  });

  it("omits credentials when device access isnt granted", () => {
    const dcn = {
      cookies: true,
      host: "host",
      site: "site",
      consent: { deviceAccess: false },
    };
    let request = buildRequest("/endpoint", dcn, { method: "GET" });
    expect(request.credentials).toBe("omit");

    dcn.consent.deviceAccess = true;

    request = buildRequest("/endpoint", dcn, { method: "GET" });
    expect(request.credentials).toBe("include");
  });

  it("sends gdpr=1 and omits credentials while the cmp prompt is open", () => {
    let signal;
    window.__tcfapi = (_command, _version, cb) => {
      signal = cb;
    };

    const dcn = {
      cookies: true,
      host: "host",
      site: "site",
      consent: getConsent("us"),
      sessionID: "123",
    };
    signal({ eventStatus: "cmpuishown", gdprApplies: true, tcString: "prompt" }, true);

    const request = buildRequest("/endpoint", dcn, { method: "GET" });
    const url = new URL(request.url);
    expect(url.searchParams.get("gdpr")).toBe("1");
    expect(url.searchParams.get("gdpr_consent")).toBe("prompt");
    expect(request.credentials).toBe("omit");
  });
});
