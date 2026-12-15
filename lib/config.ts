import { encodeBase64URL } from "./core/base64";
import { getConsent, inferRegulation } from "./core/regs/consent";
import type { CMPApiConfig, Consent } from "./core/regs/consent";
import type { PageContextConfig } from "./core/context";
import type { ContextualSegmentsResponse } from "./edge/contextual_segments";

type Experiment = never;

type MatcherOverride = {
  id: string;
  rank: number;
};

type ABTestConfig = {
  id: string;
  trafficPercentage: number;
  matcher_override?: MatcherOverride[];
  // SkipMatchers specifies the list of matchers (node_id)s to skip. To skip 1p, simply send 1p
  skipMatchers?: string[];
  // SkipResolvers specifies the list of resolvers (node_id)s to skip.
  skipResolvers?: string[];
};

type TargetingSignals = {
  // Include the current URL in the targeting call
  ref?: boolean;
  // Store the ID5 signature from targeting responses and send it back as id5_signature
  id5Signature?: boolean;
};

type InitConsent = {
  // A "cmpapi" configuration indicating that consent should be gathered from CMP apis.
  cmpapi?: CMPApiConfig;
  // A "static" consent object already collected by the publisher
  static?: Consent;
};

type InitConfig = {
  // Source slug for SDK calls
  site: string;
  // API host
  host: string;
  // Node for API calls (only set if required by the host)
  node?: string;
  // Enable cookie storage
  cookies?: boolean;
  // Previous Host, used only when switching hosts to retain previous cache state
  legacyHostCache?: string;
  // Initialize passport on SDK load
  initPassport?: boolean;
  // Consent settings
  consent?: InitConsent;
  // Enable read-only mode
  readOnly?: boolean;
  // Active experiments to test new features
  experiments?: Experiment[];
  // Mock IP address for testing
  mockedIP?: string;
  // Session ID to use, defaults to a random value
  sessionID?: string;
  // Skip Enrichment
  skipEnrichment?: boolean;
  // Targeting call on load
  initTargeting?: boolean;
  // (Defaults to 'optable_cache_targeting') Cache Key used to store 'targeting' response
  optableCacheTargeting?: string;
  // (Defaults to 'OPTABLE_RESOLVED') Key of the rolling EID cache, cleared for held-out split test visitors.
  // Set it when the page passes a custom key to the RTD module, pubProvidedId or identifyAndTokenize.
  resolvedCacheKey?: string;
  // AB test configuration to define testing configurations
  abTests?: ABTestConfig[];
  // Additional targeting signals to pass to the targeting call
  additionalTargetingSignals?: TargetingSignals;
  // Participate in the Optable Identity System (OIS). Opt in; requires an
  // OIS-enabled node and device access consent.
  ois?: boolean;
  // Timeout hint for API calls (must include unit, e.g. '100ms', '2s', '1m')
  // When provided, the server will attempt to answer within the given time limit.
  // Some APIs like targeting may return partial responses depending at which stage the timeout occurred.
  timeout?: string;
  // Allow insecure HTTP traffic. For testing purposes only — do not use in production.
  insecure?: boolean;
  // Page context configuration for extracting semantic content from the page.
  // When enabled, context is sent with the first witness() call after page load.
  // Set to true for defaults, or provide a PageContextConfig object for customization.
  pageContext?: PageContextConfig | boolean;
  // Automatically send a pageview witness event with page context on SDK initialization
  // and fetch + cache contextual segments for later use by ctxTargetingKeyValues().
  // When true, a 'pageview' witness event is fired once after passport init with full
  // page context, and ctxSegments() is called once for the current page so the response
  // is cached on the instance. ctxSegments() is sent right away, without waiting for
  // passport init.
  // When set to a callback function, does everything `true` does AND invokes the callback
  // with the ContextualSegmentsResponse once ctxSegments() resolves — useful for chaining
  // an ad-server load (e.g. GAM) on the contextual response without making a second
  // ctxSegments() call. The callback is not invoked if the request fails.
  // Implies pageContext: true when no pageContext is explicitly configured.
  initContextual?: boolean | ((response: ContextualSegmentsResponse) => void);
  // Automatically send one page view to the DCN's /events endpoint on SDK initialization.
  initPageView?: boolean;
};

type ResolvedConfig = {
  site: string;
  host: string;
  consent: Consent;
  optableCacheTargeting: string;
  resolvedCacheKey?: string;
  node?: string;
  cookies: boolean;
  initPassport: boolean;
  readOnly: boolean;
  legacyHostCache?: string;
  experiments: Experiment[];
  mockedIP?: string;
  sessionID: string;
  skipEnrichment?: boolean;
  initTargeting?: boolean;
  initContextual?: boolean | ((response: ContextualSegmentsResponse) => void);
  initPageView?: boolean;
  abTests?: ABTestConfig[];
  additionalTargetingSignals?: TargetingSignals;
  ois?: boolean;
  timeout?: string;
  insecure?: boolean;
};

const DCN_DEFAULTS = {
  cookies: true,
  initPassport: true,
  readOnly: false,
  experiments: [],
  consent: {
    reg: null,
    deviceAccess: true,
    createProfilesForAdvertising: true,
    useProfilesForAdvertising: true,
    measureAdvertisingPerformance: true,
  },
};

function getConfig(init: InitConfig): ResolvedConfig {
  const config: ResolvedConfig = {
    host: init.host,
    site: init.site,
    optableCacheTargeting: init.optableCacheTargeting ?? "optable-cache:targeting",
    resolvedCacheKey: init.resolvedCacheKey,
    cookies: init.cookies ?? DCN_DEFAULTS.cookies,
    initPassport: init.initPassport ?? DCN_DEFAULTS.initPassport,
    consent: DCN_DEFAULTS.consent,
    readOnly: init.readOnly ?? DCN_DEFAULTS.readOnly,
    node: init.node,
    legacyHostCache: init.legacyHostCache,
    experiments: init.experiments ?? DCN_DEFAULTS.experiments,
    mockedIP: init.mockedIP,
    sessionID: init.sessionID ?? generateSessionID(),
    skipEnrichment: init.skipEnrichment,
    initTargeting: init.initTargeting,
    initContextual: init.initContextual,
    initPageView: init.initPageView,
    abTests: init.abTests,
    additionalTargetingSignals: init.additionalTargetingSignals,
    ois: init.ois,
    timeout: init.timeout,
    insecure: init.insecure,
  };

  if (init.consent?.static) {
    config.consent = init.consent.static;
  } else if (init.consent?.cmpapi) {
    config.consent = getConsent(inferRegulation(), init.consent.cmpapi);
  }

  return config;
}

function generateSessionID(): string {
  const arr = new Uint8Array(16);
  crypto.getRandomValues(arr);

  // Equivalent to esnext arr.toBase64({ omitPadding: true, alphabet: "base64url" })
  return encodeBase64URL(String.fromCharCode(...arr));
}

export type {
  InitConsent,
  CMPApiConfig,
  InitConfig,
  ResolvedConfig,
  ABTestConfig,
  MatcherOverride,
  Experiment,
  PageContextConfig,
};
export { getConfig, DCN_DEFAULTS, generateSessionID };
