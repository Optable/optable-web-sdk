import { OptableSDK } from "./sdk";
import { getConfig } from "./config";
import { LocalStorage } from "./core/storage";
import { TEST_HOST, TEST_SITE } from "./test/mocks";
import { waitFor } from "./test/utils";
import type { TCData } from "./core/regs/tcf/cmpapi";
import type { PingReturn } from "./core/regs/gpp/cmpapi";

const baseConfig = { host: TEST_HOST, site: TEST_SITE, sessionID: "session" };

const usOptOut = { gppString: "DBABLA~BVAUAAAAAWA.QA", applicableSections: [7] } as PingReturn;
const gdprDoesNotApply = { eventStatus: "tcloaded", gdprApplies: false, tcString: "" } as TCData;
const gdprGranted = {
  eventStatus: "tcloaded",
  gdprApplies: true,
  tcString: "granted",
  publisher: { consents: { 1: true, 3: true, 4: true, 7: true } },
} as unknown as TCData;

const pause = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

function inTimeZone(timeZone: string): void {
  jest
    .spyOn(Intl, "DateTimeFormat")
    .mockImplementation(() => ({ resolvedOptions: () => ({ timeZone }) }) as Intl.DateTimeFormat);
}

// A CMP that registers the SDK's listener and answers only when the test says so.
function silentTCF(): (data: TCData) => void {
  let listener: (data: TCData, success: boolean) => void;
  window.__tcfapi = (_command, _version, cb) => {
    listener = cb;
  };
  return (data) => listener(data, true);
}

function silentGPP(): (pingData: PingReturn) => void {
  let listener: Parameters<NonNullable<typeof window.__gpp>>[1];
  window.__gpp = (_command, cb) => {
    listener = cb;
  };
  return (pingData) => listener({ eventName: "signalStatus", data: "ready", listenerId: 1, pingData }, true);
}

function returningVisitor(passport: string): LocalStorage {
  const storage = new LocalStorage(getConfig({ ...baseConfig, cookies: false }));
  storage.setPassport(passport);
  return storage;
}

describe("consent.cmpapi with a CMP on the page", () => {
  let fetchSpy: jest.SpyInstance;
  let respond: () => Promise<Response>;

  const sent = () => fetchSpy.mock.calls.map(([request]) => new URL((request as Request).url));
  const sentTo = (path: string) => sent().filter((url) => url.pathname === path);

  beforeEach(() => {
    localStorage.clear();
    respond = async () =>
      new Response(JSON.stringify({ passport: "MINTED" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    fetchSpy = jest.spyOn(window, "fetch").mockImplementation(() => respond());
  });

  afterEach(() => {
    jest.restoreAllMocks();
    window.__tcfapi = undefined;
    window.__gpp = undefined;
  });

  test("holds the init requests until the CMP answers, then sends them with its consent", async () => {
    inTimeZone("America/New_York");
    const answer = silentGPP();

    new OptableSDK({ ...baseConfig, consent: { cmpapi: {} }, initTargeting: true });
    await pause(20);
    expect(sent()).toEqual([]);

    answer(usOptOut);
    await waitFor(() => expect(sentTo("/v2/targeting")).toHaveLength(1));

    expect(sent().map((url) => url.pathname)).toEqual(["/config", "/v2/targeting"]);
    for (const url of sent()) {
      expect(url.searchParams.get("gpp")).toBe(usOptOut.gppString);
      expect(url.searchParams.get("gpp_sid")).toBe("7");
    }
  });

  test("holds a call that does not wait on init", async () => {
    inTimeZone("America/New_York");
    const answer = silentGPP();

    const sdk = new OptableSDK({ ...baseConfig, consent: { cmpapi: {} }, initPassport: false });
    const site = sdk.site();
    await pause(20);
    expect(sent()).toEqual([]);

    answer(usOptOut);
    await site;
    expect(sentTo("/config")[0].searchParams.get("gpp")).toBe(usOptOut.gppString);
  });

  test("waits for both TCF and GPP when the CMP exposes both", async () => {
    inTimeZone("America/New_York");
    const answerTCF = silentTCF();
    const answerGPP = silentGPP();

    new OptableSDK({ ...baseConfig, consent: { cmpapi: {} } });
    answerTCF(gdprDoesNotApply);
    await pause(20);
    expect(sent()).toEqual([]);

    answerGPP(usOptOut);
    await waitFor(() => expect(sentTo("/config")).toHaveLength(1));
    expect(sentTo("/config")[0].searchParams.get("gpp")).toBe(usOptOut.gppString);
    expect(sentTo("/config")[0].searchParams.get("gdpr")).toBe("0");
  });

  test("a returning visitor under GDPR with cookies off keeps their passport once consent is granted", async () => {
    inTimeZone("Europe/Paris");
    const storage = returningVisitor("RETURNING");
    const answer = silentTCF();
    respond = async () =>
      new Response(JSON.stringify({ passport: "RETURNING" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });

    new OptableSDK({ ...baseConfig, cookies: false, consent: { cmpapi: {} } });
    await pause(20);
    answer(gdprGranted);
    await waitFor(() => expect(sentTo("/config")).toHaveLength(1));

    const params = sentTo("/config")[0].searchParams;
    expect(params.get("passport")).toBe("RETURNING");
    expect(params.get("gdpr")).toBe("1");
    expect(params.get("gdpr_consent")).toBe("granted");
    expect(storage.getPassport()).toBe("RETURNING");
  });

  test("reads storage-backed targeting signals after the CMP grants device access", async () => {
    inTimeZone("Europe/Paris");
    const config = getConfig({ ...baseConfig, additionalTargetingSignals: { id5Signature: true } });
    new LocalStorage(config).setID5Signature({
      ortb2: { user: { eids: [{ source: "id5-sync.com", uids: [{ id: "id", ext: { optable: { ref: "r" } } }] }] } },
      refs: { r: { signature: "SIGNATURE" } },
    });
    expect(new LocalStorage(config).getID5Signature()).toBe("SIGNATURE");
    const answer = silentTCF();

    const sdk = new OptableSDK({
      ...baseConfig,
      consent: { cmpapi: {} },
      initPassport: false,
      additionalTargetingSignals: { id5Signature: true },
    });
    const targeting = sdk.targeting();
    await pause(20);
    answer(gdprGranted);
    await targeting;

    expect(sentTo("/v2/targeting")[0].searchParams.get("id5_signature")).toBe("SIGNATURE");
  });

  test("proceeds with the consent it has when the CMP stays silent past the timeout", async () => {
    inTimeZone("America/New_York");
    silentGPP();

    new OptableSDK({ ...baseConfig, consent: { cmpapi: { timeout: 60 } } });
    await pause(20);
    expect(sent()).toEqual([]);

    await waitFor(() => expect(sentTo("/config")).toHaveLength(1));
    expect(sentTo("/config")[0].searchParams.has("gpp")).toBe(false);
  });

  test("does not wait when the timeout is 0", async () => {
    inTimeZone("America/New_York");
    silentGPP();

    new OptableSDK({ ...baseConfig, consent: { cmpapi: { timeout: 0 } } });
    await pause();
    expect(sentTo("/config")).toHaveLength(1);
  });

  test("does not store a passport minted for a request sent without device access", async () => {
    inTimeZone("Europe/Paris");
    const storage = returningVisitor("RETURNING");
    const answer = silentTCF();
    respond = async () => {
      answer(gdprGranted);
      return new Response(JSON.stringify({ passport: "MINTED" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    const sdk = new OptableSDK({ ...baseConfig, cookies: false, consent: { cmpapi: { timeout: 0 } } });
    await waitFor(() => expect(sdk.dcn.consent.deviceAccess).toBe(true));
    await pause(20);

    expect(sentTo("/config")[0].searchParams.get("passport")).toBe("");
    expect(storage.getPassport()).toBe("RETURNING");
  });
});

describe("consent.cmpapi without a CMP on the page", () => {
  afterEach(() => jest.restoreAllMocks());

  test("sends the init requests without waiting", async () => {
    const fetchSpy = jest.spyOn(window, "fetch").mockResolvedValue(new Response("{}", { status: 200 }));

    new OptableSDK({ ...baseConfig, consent: { cmpapi: {} } });
    await pause();

    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});
