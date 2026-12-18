import { getConsent, watchConsent, applicableReg, DEFAULT_CMP_TIMEOUT_MS } from "./consent";
import { resetFlags } from "../flags";
import * as gpp from "./gpp";

const allowAll = {
  deviceAccess: true,
  createProfilesForAdvertising: true,
  useProfilesForAdvertising: true,
  measureAdvertisingPerformance: true,
};

const denyAll = {
  deviceAccess: false,
  createProfilesForAdvertising: false,
  useProfilesForAdvertising: false,
  measureAdvertisingPerformance: false,
};

describe("applicableReg", () => {
  it("returns gdpr when cmp indicates gdpr applies", () => {
    expect(applicableReg("can", { gdprApplies: true })).toBe("gdpr");
    expect(applicableReg("us", { gdprApplies: true })).toBe("gdpr");
    expect(applicableReg(null, { gdprApplies: true })).toBe("gdpr");

    expect(applicableReg("can", { gppSectionIDs: [2] })).toBe("gdpr");
    expect(applicableReg("us", { gppSectionIDs: [2] })).toBe("gdpr");
    expect(applicableReg(null, { gppSectionIDs: [2] })).toBe("gdpr");
  });

  it("returns can when cmp indicates can applies", () => {
    expect(applicableReg("gdpr", { gppSectionIDs: [5] })).toBe("can");
    expect(applicableReg("us", { gppSectionIDs: [5] })).toBe("can");
    expect(applicableReg(null, { gppSectionIDs: [5] })).toBe("can");
  });

  it("returns us when cmp indicates us applies", () => {
    expect(applicableReg("gdpr", { gppSectionIDs: [7] })).toBe("us");
    expect(applicableReg("can", { gppSectionIDs: [7] })).toBe("us");
    expect(applicableReg(null, { gppSectionIDs: [7] })).toBe("us");
  });

  it.each([23, 24, 25, 26, 27])("returns us for us state section %i", (sid) => {
    expect(applicableReg("us", { gppSectionIDs: [sid] })).toBe("us");
    expect(applicableReg(null, { gppSectionIDs: [sid] })).toBe("us");
  });

  it("returns unknown when cmp indicates detected regulation does not apply", () => {
    expect(applicableReg("gdpr", { gdprApplies: false })).toBe(null);
    expect(applicableReg("gdpr", { gppSectionIDs: [999] })).toBe(null);
    expect(applicableReg("gdpr", { gppSectionIDs: [-1] })).toBe(null);

    expect(applicableReg("can", { gppSectionIDs: [999] })).toBe(null);
    expect(applicableReg("can", { gppSectionIDs: [-1] })).toBe(null);

    expect(applicableReg("us", { gppSectionIDs: [999] })).toBe(null);
    expect(applicableReg("us", { gppSectionIDs: [-1] })).toBe(null);
  });

  it("prefers tcf signaling over gpp", () => {
    expect(applicableReg("gdpr", { gdprApplies: true, gppSectionIDs: [8] })).toBe("gdpr");
    expect(applicableReg("can", { gdprApplies: true, gppSectionIDs: [5] })).toBe("gdpr");
    expect(applicableReg("us", { gdprApplies: true, gppSectionIDs: [-1] })).toBe("gdpr");
    expect(applicableReg("gdpr", { gdprApplies: false, gppSectionIDs: [8] })).toBe(null);
    expect(applicableReg("can", { gdprApplies: false, gppSectionIDs: [5] })).toBe("can");
    expect(applicableReg("us", { gdprApplies: false, gppSectionIDs: [-1] })).toBe("us");

    // presence of gdprData may resolve to gdpr only if it was detected as well
    expect(applicableReg("gdpr", { gdprData: {} })).toBe("gdpr");
    expect(applicableReg(null, { gdprData: {} })).toBe(null);
    expect(applicableReg("can", { gdprData: {} })).toBe("can");
  });

  it("infers gdpr>can>us when using gpp", () => {
    expect(applicableReg(null, { gppSectionIDs: [2, 5, 7, 8] })).toBe("gdpr");
    expect(applicableReg(null, { gppSectionIDs: [5, 7, 8] })).toBe("can");
    expect(applicableReg(null, { gppSectionIDs: [7, 8] })).toBe("us");
    expect(applicableReg(null, { gppSectionIDs: [8] })).toBe("us");
    expect(applicableReg(null, { gppSectionIDs: [] })).toBe(null);
  });

  it("returns reg until cmp knows", () => {
    expect(applicableReg("gdpr", {})).toBe("gdpr");
    expect(applicableReg("gdpr", { gppSectionIDs: [0] })).toBe("gdpr");

    expect(applicableReg("can", {})).toBe("can");
    expect(applicableReg("can", { gppSectionIDs: [0] })).toBe("can");

    expect(applicableReg("us", {})).toBe("us");
    expect(applicableReg("us", { gppSectionIDs: [0] })).toBe("us");
  });
});

describe("getConsent", () => {
  afterEach(() => {
    sessionStorage.clear();
    resetFlags();
    Object.defineProperties(window, {
      __tcfapi: {
        value: undefined,
        writable: true,
      },
      __gpp: {
        value: undefined,
        writable: true,
      },
    });
    document.body.innerHTML = "";
    jest.restoreAllMocks();
  });

  it("grants all permissions and skips the CMP when optableDisableConsent is set", () => {
    sessionStorage.setItem("optableDisableConsent", "1");
    resetFlags();
    window.__tcfapi = jest.fn();

    const result = getConsent("gdpr");
    expect(result).toEqual({ ...allowAll, reg: null });
    expect(window.__tcfapi).not.toHaveBeenCalled();
  });

  it("allows all when regulation is unknown", () => {
    const result = getConsent(null);
    expect(result).toEqual({ ...allowAll, reg: null });
  });

  it("allows all when regulation is us", () => {
    const result = getConsent("us");
    expect(result).toEqual({ ...allowAll, reg: "us" });
  });

  it("initially only allows device access when regulation is can", () => {
    const result = getConsent("can");
    expect(result).toEqual({
      ...denyAll,
      deviceAccess: true,
      reg: "can",
    });
  });

  it("initially denies all when regulation is gdpr", () => {
    const result = getConsent("gdpr");
    expect(result).toEqual({ ...denyAll, reg: "gdpr" });
  });

  it("updates consent based on tcf signals for gdpr", () => {
    const signal = mockTCFSignal();

    const consent = getConsent("gdpr");
    // By default device access is denied
    expect(consent.deviceAccess).toBe(false);
    expect(consent.reg).toBe("gdpr");

    // Simulate event indicating that gdpr doesn't apply
    signal(tcfData({ gdprApplies: false, tcString: "doesntapply" }));
    expect(consent.deviceAccess).toBe(true);
    expect(consent.gdpr).toBe("doesntapply");

    // Simulate event where no consent is granted
    signal(
      tcfData({
        publisher: { consents: {} },
        tcString: "noconsent",
      })
    );
    expect(consent.deviceAccess).toBe(false);
    expect(consent.gdpr).toBe("noconsent");

    // Simulate event where purpose 1 consent is granted to the publisher
    signal(
      tcfData({
        publisher: { consents: { 1: true } },
        tcString: "purpose1",
      })
    );
    expect(consent.deviceAccess).toBe(true);
    expect(consent.gdpr).toBe("purpose1");

    // Simulate removing consent
    signal(
      tcfData({
        publisher: { consents: {} },
        tcString: "revoked",
      })
    );
    expect(consent.deviceAccess).toBe(false);
    expect(consent.gdpr).toBe("revoked");
  });

  it.each([null, "us", "can", "gdpr"])("applies gdpr while the cmp prompt is open when regulation is %s", (reg) => {
    const signal = mockTCFSignal();

    const consent = getConsent(reg);

    // Simulate a first visit, where the prompt is the only event until the visitor answers
    signal(tcfData({ eventStatus: "cmpuishown", tcString: "prompt" }));
    expect(consent).toEqual({ ...denyAll, reg: "gdpr", gdprApplies: true, gdpr: "prompt" });

    // Simulate the visitor granting purpose 1 consent to the publisher
    signal(
      tcfData({
        eventStatus: "useractioncomplete",
        publisher: { consents: { 1: true } },
        tcString: "purpose1",
      })
    );
    expect(consent.deviceAccess).toBe(true);
    expect(consent.reg).toBe("gdpr");
    expect(consent.gdpr).toBe("purpose1");
  });

  it("keeps granted consent when the cmp prompt is reopened", () => {
    const signal = mockTCFSignal();

    const consent = getConsent("gdpr");

    signal(tcfData({ publisher: { consents: { 1: true } }, tcString: "purpose1" }));
    expect(consent.deviceAccess).toBe(true);

    // Simulate the visitor reopening the prompt, which carries the stored choice
    signal(tcfData({ eventStatus: "cmpuishown", publisher: { consents: { 1: true } }, tcString: "purpose1" }));
    expect(consent.deviceAccess).toBe(true);
    expect(consent.gdpr).toBe("purpose1");
  });

  it("updates consent based on gpp signals for gdpr", () => {
    const signal = mockGPPSignal();

    let consent = getConsent("gdpr");
    // By default device access is denied
    expect(consent.deviceAccess).toBe(false);
    expect(consent.reg).toBe("gdpr");

    // Simulate gpp ready event indicating applicable sections unknown
    signal({ applicableSections: [0], gppString: "ignored" });
    expect(consent.deviceAccess).toBe(false);
    expect(consent.gpp).toBe("ignored");
    expect(consent.gppSectionIDs).toEqual([0]);

    // Section tcfeuv2 applies but nothing in parsed sections
    signal({ parsedSections: {}, applicableSections: [gpp.tcfeuv2.SectionID], gppString: "noparsedsections" });
    expect(consent.deviceAccess).toBe(false);
    expect(consent.gpp).toBe("noparsedsections");
    expect(consent.gppSectionIDs).toEqual([gpp.tcfeuv2.SectionID]);

    // Section tcfeuv2 applies but no publisher segment
    signal({
      parsedSections: { [gpp.tcfeuv2.APIPrefix]: [] },
      applicableSections: [gpp.tcfeuv2.SectionID],
      gppString: "nopublishersegment",
    });
    expect(consent.deviceAccess).toBe(false);
    expect(consent.gpp).toBe("nopublishersegment");
    expect(consent.gppSectionIDs).toEqual([gpp.tcfeuv2.SectionID]);

    // Section tcfeuv2 applies but no purpose 1 consent in publisher segment
    signal({
      parsedSections: {
        [gpp.tcfeuv2.APIPrefix]: [gppEuPub({ SegmentType: 3 })],
      },
      applicableSections: [gpp.tcfeuv2.SectionID],
      gppString: "nopurpose1consent",
    });
    expect(consent.deviceAccess).toBe(false);
    expect(consent.gpp).toBe("nopurpose1consent");
    expect(consent.gppSectionIDs).toEqual([gpp.tcfeuv2.SectionID]);

    // Section tcfeuv2 applies and purpose 1 granted to publisher
    signal({
      parsedSections: {
        [gpp.tcfeuv2.APIPrefix]: [gppEuPub({ SegmentType: 3, PubPurposesConsent: [1] })],
      },
      applicableSections: [gpp.tcfeuv2.SectionID],
      gppString: "purpose1",
    });
    expect(consent.deviceAccess).toBe(true);
    expect(consent.gpp).toBe("purpose1");
    expect(consent.gppSectionIDs).toEqual([gpp.tcfeuv2.SectionID]);

    // Section tcfeuv2 applies and purpose 1 revoked
    // to publisher
    signal({
      parsedSections: {
        [gpp.tcfeuv2.APIPrefix]: [gppEuPub({ SegmentType: 3 })],
      },
      applicableSections: [gpp.tcfeuv2.SectionID],
      gppString: "revoked",
    });
    expect(consent.deviceAccess).toBe(false);
    expect(consent.gpp).toBe("revoked");
    expect(consent.gppSectionIDs).toEqual([gpp.tcfeuv2.SectionID]);

    // Given a specific vendor ID
    consent = getConsent("gdpr", { tcfeuVendorID: 42 });
    signal({
      parsedSections: {
        [gpp.tcfeuv2.APIPrefix]: [
          // Core segment
          gppEuCore({ Version: 2, PurposeConsent: [1], VendorConsent: [42] }),
          // Ignored pub segment
          gppEuPub({ SegmentType: 3 }),
        ],
      },
      applicableSections: [gpp.tcfeuv2.SectionID],
      gppString: "vendor42",
    });
    expect(consent.deviceAccess).toBe(true);
    expect(consent.gpp).toBe("vendor42");
    expect(consent.gppSectionIDs).toEqual([gpp.tcfeuv2.SectionID]);

    signal({
      parsedSections: {
        [gpp.tcfeuv2.APIPrefix]: [
          // Core segment
          gppEuCore({ Version: 2, PurposeConsent: [1] }),
          // Ignored pub segment
          gppEuPub({ SegmentType: 3, PubPurposesConsent: [1] }),
        ],
      },
      applicableSections: [gpp.tcfeuv2.SectionID],
      gppString: "vendor42notgranted",
    });

    expect(consent.deviceAccess).toBe(false);
    expect(consent.gpp).toBe("vendor42notgranted");
    expect(consent.gppSectionIDs).toEqual([gpp.tcfeuv2.SectionID]);
  });

  it("prefers tcf api over gpp when both available for gdpr", () => {
    const gppSignal = mockGPPSignal();
    const tcfSignal = mockTCFSignal();

    const consent = getConsent("gdpr");

    // By default device access is denied
    expect(consent.deviceAccess).toBe(false);

    // Grant consent via gpp api
    gppSignal({
      parsedSections: {
        [gpp.tcfeuv2.APIPrefix]: [gppEuPub({ SegmentType: 3, PubPurposesConsent: [1] })],
      },
      applicableSections: [gpp.tcfeuv2.SectionID],
      gppString: "granted",
    });

    // Revoke consent via tcf api
    tcfSignal(
      tcfData({
        publisher: { consents: {} },
        tcString: "revoked",
      })
    );

    // Only tcf api is considered
    expect(consent.deviceAccess).toBe(false);

    // Revoke consent via gpp api
    gppSignal({
      parsedSections: {
        [gpp.tcfeuv2.APIPrefix]: [gppEuPub({ SegmentType: 3 })],
      },
      applicableSections: [gpp.tcfeuv2.SectionID],
      gppString: "revoked",
    });

    // Grant consent via tcf api
    tcfSignal(
      tcfData({
        publisher: { consents: { 1: true } },
        tcString: "granted",
      })
    );

    expect(consent.deviceAccess).toBe(true);
    expect(consent.gdpr).toBe("granted");
    expect(consent.gpp).toBe("revoked");
  });

  it("updates consent based on gpp signals for can", () => {
    const signal = mockGPPSignal();

    const consent = getConsent("can");
    // Device access is always granted
    expect(consent.deviceAccess).toBe(true);
    expect(consent.reg).toBe("can");

    // Simulate gpp ready event indicating no applicable sections
    signal({ applicableSections: [-1], gppString: "ignored" });
    expect(consent.deviceAccess).toBe(true);
    expect(consent.gpp).toEqual("ignored");
    expect(consent.gppSectionIDs).toEqual([-1]);

    // It listens to can section changes and propagates gpp and gpp sid
    signal({ parsedSections: {}, applicableSections: [gpp.tcfcav1.SectionID], gppString: "can" });
    expect(consent.deviceAccess).toBe(true);
    expect(consent.gpp).toBe("can");
    expect(consent.gppSectionIDs).toEqual([gpp.tcfcav1.SectionID]);
  });

  it("updates consent based on gpp signals for us", () => {
    const signal = mockGPPSignal();

    const consent = getConsent("us");
    // Device access is always granted
    expect(consent.deviceAccess).toBe(true);
    expect(consent.reg).toBe("us");

    // Simulate gpp ready event indicating no applicable sections
    signal({ applicableSections: [-1], gppString: "ignored" });
    expect(consent.deviceAccess).toBe(true);
    expect(consent.gpp).toBe("ignored");
    expect(consent.gppSectionIDs).toEqual([-1]);

    // It listens to us sections changes and propagates gpp and gpp sid
    signal({ parsedSections: {}, applicableSections: [gpp.usnat.SectionID], gppString: "usnat" });
    expect(consent.deviceAccess).toBe(true);
    expect(consent.gpp).toBe("usnat");
    expect(consent.gppSectionIDs).toEqual([gpp.usnat.SectionID]);

    signal({
      parsedSections: {},
      applicableSections: [gpp.usnat.SectionID, gpp.usca.SectionID],
      gppString: "usnat_and_usca",
    });
    expect(consent.deviceAccess).toBe(true);
    expect(consent.gpp).toBe("usnat_and_usca");
    expect(consent.gppSectionIDs).toEqual([gpp.usnat.SectionID, gpp.usca.SectionID]);
  });

  it("keeps listening to a tcf cmp in a parent frame after its first event", () => {
    const signal = mockCMPFrame("__tcfapi");

    const consent = getConsent("us");

    signal(tcfData({ eventStatus: "cmpuishown", tcString: "prompt" }));
    expect(consent.deviceAccess).toBe(false);

    signal(
      tcfData({
        eventStatus: "useractioncomplete",
        publisher: { consents: { 1: true } },
        tcString: "purpose1",
      })
    );
    expect(consent.deviceAccess).toBe(true);
    expect(consent.gdpr).toBe("purpose1");
  });

  it("keeps listening to a gpp cmp in a parent frame after its first event", () => {
    const signal = mockCMPFrame("__gpp");

    const consent = getConsent("us");

    // The cmp confirms the listener before it reports any signal
    signal({ eventName: "listenerRegistered", data: true, pingData: { applicableSections: [0], gppString: "" } });
    expect(consent.reg).toBe("us");

    signal({
      eventName: "signalStatus",
      data: "ready",
      pingData: { parsedSections: {}, applicableSections: [gpp.tcfeuv2.SectionID], gppString: "eu" },
    });
    expect(consent.reg).toBe("gdpr");
    expect(consent.deviceAccess).toBe(false);
    expect(consent.gpp).toBe("eu");
  });
});

// Stands in for a cmp reachable only through postMessage, and replies to
// every call the frame proxy sent it.
function mockCMPFrame(api) {
  const locator = document.createElement("iframe");
  locator.name = `${api}Locator`;
  document.body.appendChild(locator);

  const postMessage = jest.spyOn(window, "postMessage").mockImplementation(() => {});

  return (returnValue) => {
    for (const [message] of postMessage.mock.calls) {
      const { callId } = message[`${api}Call`];
      const data = { [`${api}Return`]: { callId, returnValue, success: true } };
      window.dispatchEvent(new MessageEvent("message", { data }));
    }
  };
}

describe("watchConsent", () => {
  afterEach(() => {
    window.__tcfapi = undefined;
    window.__gpp = undefined;
    jest.useRealTimers();
  });

  it("has nothing to wait for without a CMP", () => {
    expect(watchConsent("us").ready).toBeUndefined();
  });

  it("has nothing to wait for when the CMP answers as the listener registers", () => {
    window.__tcfapi = (_command, _version, cb) => cb(tcfData({ gdprApplies: true, tcString: "sync" }), true);

    const { consent, ready } = watchConsent("gdpr");
    expect(ready).toBeUndefined();
    expect(consent.gdpr).toBe("sync");
  });

  it("is ready once the CMP answers", async () => {
    const signal = mockTCFSignal();
    const { consent, ready } = watchConsent("gdpr");

    signal(tcfData({ gdprApplies: true, tcString: "answer" }));
    await ready;
    expect(consent.gdpr).toBe("answer");
  });

  it("reads GPP from a CMP that was ready before the listener registered", () => {
    window.__gpp = (_command, cb) =>
      cb(
        {
          eventName: "listenerRegistered",
          listenerId: 1,
          data: true,
          pingData: { signalStatus: "ready", gppString: "DBABLA~BVAUAAAAAWA.QA", applicableSections: [7] },
        },
        true
      );

    const { consent, ready } = watchConsent("us");
    expect(ready).toBeUndefined();
    expect(consent.gpp).toBe("DBABLA~BVAUAAAAAWA.QA");
    expect(consent.gppSectionIDs).toEqual([7]);
  });

  it("keeps waiting when the CMP registers the listener before its signal is ready", () => {
    window.__gpp = (_command, cb) =>
      cb({ eventName: "listenerRegistered", listenerId: 1, data: true, pingData: { signalStatus: "not ready" } }, true);

    const { consent, ready } = watchConsent("us");
    expect(ready).toBeInstanceOf(Promise);
    expect(consent.gpp).toBeUndefined();
  });

  it.each(["500ms", -1, NaN, Infinity])("waits the default timeout when given %p", async (timeout) => {
    jest.useFakeTimers();
    mockGPPSignal();
    let settled = false;
    watchConsent("us", { timeout }).ready.then(() => (settled = true));

    await jest.advanceTimersByTimeAsync(DEFAULT_CMP_TIMEOUT_MS - 1);
    expect(settled).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);
  });
});

function mockGPPSignal() {
  const listeners = [];
  window.__gpp = (_command, cb) => {
    listeners.push(cb);
  };

  return (pingData) => {
    for (const listener of listeners) {
      listener(
        {
          data: "ready",
          eventName: "signalStatus",
          pingData,
        },
        true
      );
    }
  };
}

function mockTCFSignal() {
  const listeners = [];

  window.__tcfapi = (_command, _version, cb) => {
    listeners.push(cb);
  };

  return (tcdata) => {
    for (const listener of listeners) {
      listener(tcdata, true);
    }
  };
}

function gppCanCore(overrides = {}) {
  return {
    Version: 2,
    Created: new Date(),
    LastUpdated: new Date(),
    CmpId: 1,
    CmpVersion: 1,
    ConsentScreen: 1,
    ConsentLanguage: "en",
    VendorListVersion: 1,
    TcfPolicyVersion: 2,
    UseNonStandardStacks: false,
    SpecialFeatureExpressConsent: [],
    PurposesExpressConsent: [],
    PurposesImpliedConsent: [],
    VendorExpressConsent: [],
    VendorImpliedConsent: [],
    PubRestrictions: [],
    ...overrides,
  };
}

function gppCanPub(overrides = {}) {
  return {
    SegmentType: 3,
    PubPurposesExpressConsent: [],
    PubPurposesImpliedConsent: [],
    NumCustomPurposes: 0,
    CustomPurposesExpressConsent: [],
    CustomPurposesImpliedConsent: [],
    ...overrides,
  };
}

function gppEuCore(overrides = {}) {
  return {
    Version: 2,
    Created: new Date(),
    LastUpdated: new Date(),
    CmpId: 1,
    CmpVersion: 1,
    ConsentScreen: 1,
    ConsentLanguage: "en",
    VendorListVersion: 1,
    TcfPolicyVersion: 2,
    IsServiceSpecific: false,
    UseNonStandardTexts: false,
    SpecialFeatureOptIns: [],
    PurposeConsent: [],
    PurposesLITransparency: [],
    PurposeOneTreatment: false,
    PublisherCC: "US",
    VendorConsent: [],
    VendorLegitimateInterest: [],
    PubRestrictions: [],
    ...overrides,
  };
}

function gppEuPub(overrides = {}) {
  return {
    SegmentType: 3,
    PubPurposesConsent: [],
    PubPurposesLITransparency: [],
    NumCustomPurposes: 0,
    CustomPurposesConsent: [],
    CustomPurposesLITransparency: [],
    ...overrides,
  };
}

function tcfData(overrides = {}) {
  return {
    tcString: "",
    tcfPolicyVersion: 2,
    cmpId: 1,
    cmpVersion: 1,
    gdprApplies: true,
    eventStatus: "tcloaded",
    cmpStatus: "loaded",
    listenerId: 0,
    isServiceSpecific: false,
    useNonStandardStacks: false,
    publisherCC: "US",
    purposeOneTreatment: false,
    purpose: {
      consents: {},
      legitimateInterests: {},
    },
    vendor: {
      consents: {},
      legitimateInterests: {},
    },
    specialFeatureOptins: {},
    publisher: {
      consents: {},
      legitimateInterests: {},
      customPurpose: {
        consents: {},
        legitimateInterests: {},
      },
      restrictions: {},
    },
    ...overrides,
  };
}
