import type { InitConfig, ResolvedConfig } from "./config";
import { default as buildInfo } from "./build.json";
import { getConfig } from "./config";
import type { WitnessProperties } from "./edge/witness";
import type { ProfileTraits } from "./edge/profile";
import type { PageContextConfig, ContextData } from "./core/context";
import { extractContext, normalizeContextConfig } from "./core/context";
import { Identify } from "./edge/identify";
import { Uid2Token, Uid2TokenResponse } from "./edge/uid2_token";
import { Resolve, ResolveResponse } from "./edge/resolve";
import { Site, SiteResponse, SiteFromCache } from "./edge/site";
import { isObject } from "./core/utils";
import {
  TargetingKeyValues,
  TargetingResponse,
  TargetingRequest,
  Targeting,
  TargetingFromCache,
  TargetingClearCache,
  PrebidORTB2,
} from "./edge/targeting";
import { Witness } from "./edge/witness";
import { PageView } from "./edge/events";
import { Profile } from "./edge/profile";
import {
  ContextualBrandSafety,
  ContextualBrandSafetyOf,
  ContextualEmotion,
  ContextualEmotionsOf,
  ContextualEntity,
  ContextualEntitiesOf,
  ContextualMaxRiskLevel,
  ContextualPrebidORTB2,
  ContextualRiskTier,
  ContextualSegments,
  ContextualSegmentsResponse,
  ContextualSentiment,
  ContextualSentimentOf,
  ContextualTargetingKeyValues,
  ContextualTargetingKeyValuesOptions,
} from "./edge/contextual_segments";
import { sha256 } from "js-sha256";
import { Tokenize, TokenizeResponse } from "./edge/tokenize";
import { LocalStorage } from "./core/storage";
import { clearOISID, getOISID, getOISState } from "./core/ois";
import { consoleLog } from "./core/log";
import type { OISState } from "./core/ois";

class OptableSDK {
  public static version = buildInfo.version;

  public dcn: ResolvedConfig;
  protected init: Promise<void>;

  private contextSent: boolean = false;
  private contextConfig: PageContextConfig | null = null;
  private contextualResponse: ContextualSegmentsResponse | null = null;
  private contextualURL: string | null = null;
  private warned = new Set<string>();

  constructor(dcn: InitConfig) {
    this.dcn = getConfig(dcn);
    this.contextConfig = normalizeContextConfig(dcn.pageContext);
    if (this.dcn.initContextual && !this.contextConfig) {
      this.contextConfig = {};
    }
    this.init = this.initialize();
  }

  async initialize(): Promise<void> {
    if (this.dcn.initPassport) {
      await Site(this.dcn).catch(() => {});
    }

    if (this.dcn.initTargeting) {
      this.targeting().catch(() => {});
    }

    if (this.dcn.initPageView) {
      this.pageView().catch(() => {});
    }

    if (this.dcn.initContextual) {
      const url = `${window.location.hostname}${window.location.pathname}`;
      this.witness("pageview", { url }, { includeContext: true }).catch(() => {});

      const onSegments = typeof this.dcn.initContextual === "function" ? this.dcn.initContextual : null;
      const promise = this.ctxSegments();
      (onSegments ? promise.then(onSegments) : promise).catch(() => {});
    }
  }

  async identify(...ids: string[]): Promise<void> {
    await this.init;
    return Identify(
      this.dcn,
      ids.filter((id) => id)
    );
  }

  async uid2Token(id: string): Promise<Uid2TokenResponse> {
    await this.init;
    return Uid2Token(this.dcn, id);
  }

  async targeting(input: string | TargetingRequest = "__passport__"): Promise<TargetingResponse> {
    const request = normalizeTargetingRequest(input);

    await this.init;
    return Targeting(this.dcn, request);
  }

  targetingFromCache(): TargetingResponse | null {
    return TargetingFromCache(this.dcn);
  }

  async site(): Promise<SiteResponse> {
    return Site(this.dcn);
  }

  siteFromCache(): SiteResponse | null {
    return SiteFromCache(this.dcn);
  }

  private warnOnce(key: string, message: string): void {
    if (this.warned.has(key)) {
      return;
    }
    this.warned.add(key);
    consoleLog("[Optable]", "warn", message);
  }

  passport(): string | null {
    const value = new LocalStorage(this.dcn).getPassport();
    if (value === null) {
      this.warnOnce(
        "passport",
        "passport() returned null. The passport is cached in localStorage once the DCN returns one. " +
          "Call before initialization (await sdk.site() or sdk.targeting()) may return null, and deployments where the DCN " +
          "does not echo the passport in response bodies will never populate it client-side."
      );
    }
    return value;
  }

  visitorId(): string | null {
    const value = new LocalStorage(this.dcn).getVisitorId();
    if (value === null) {
      this.warnOnce(
        "visitorId",
        "visitorId() returned null. The visitor ID is derived from the passport JWT in localStorage. " +
          "Call before initialization (await sdk.site() or sdk.targeting()) may return null, and deployments where the DCN " +
          "does not echo the passport in response bodies will never populate it client-side."
      );
    }
    return value;
  }

  oisId(): string | null {
    const value = getOISID(this.dcn);
    if (value === null && this.dcn.ois) {
      this.warnOnce(
        "oisId",
        "oisId() returned null. The derived OIS id is cached once the DCN returns it on the X-Optable-OID " +
          "response header, which happens on the first identify() or profile() call — not during " +
          "initialization. A node with OIS ID derivation disabled, or a non-residential IP, never returns one."
      );
    }
    return value;
  }

  oisState(): OISState {
    return getOISState(this.dcn);
  }

  oisClear(): void {
    clearOISID(this.dcn);
  }

  targetingClearCache(): void {
    TargetingClearCache(this.dcn);
  }

  async prebidORTB2(): Promise<PrebidORTB2> {
    return PrebidORTB2(await this.targeting());
  }

  prebidORTB2FromCache(): PrebidORTB2 {
    const tdata = this.targetingFromCache();
    return PrebidORTB2(tdata);
  }

  async targetingKeyValues(): Promise<TargetingKeyValues> {
    return TargetingKeyValues(await this.targeting());
  }

  targetingKeyValuesFromCache(): TargetingKeyValues {
    const tdata = this.targetingFromCache();
    return TargetingKeyValues(tdata);
  }

  async witness(
    event: string,
    properties: WitnessProperties = {},
    options: { includeContext?: boolean } = {}
  ): Promise<void> {
    await this.init;

    let context: ContextData | undefined;
    if (options.includeContext && this.contextConfig && !this.contextSent) {
      context = extractContext(this.contextConfig);
      this.contextSent = true;
    }

    return Witness(this.dcn, event, properties, context);
  }

  async pageView(): Promise<void> {
    await this.init;
    return PageView(this.dcn);
  }

  resetContext(): void {
    this.contextSent = false;
    this.contextualResponse = null;
    this.contextualURL = null;
  }

  async profile(traits: ProfileTraits, id: string | null = null, neighbors: string[] | null = null): Promise<void> {
    await this.init;
    return Profile(this.dcn, traits, id, neighbors);
  }

  async ctxSegments(url?: string): Promise<ContextualSegmentsResponse> {
    const target = url ?? window.location.href;
    const response = await ContextualSegments(this.dcn, target);
    this.contextualResponse = response;
    this.contextualURL = target;
    return response;
  }

  // The latest ctxSegments() response, or null before one has landed. With a url,
  // also null when the response was for another URL (e.g. a previous SPA route).
  ctxSegmentsFromCache(url?: string): ContextualSegmentsResponse | null {
    if (url !== undefined && url !== this.contextualURL) {
      return null;
    }
    return this.contextualResponse;
  }

  ctxTargetingKeyValues(
    taxonomyKeys?: Record<string, string>,
    options?: ContextualTargetingKeyValuesOptions
  ): ContextualTargetingKeyValues {
    return ContextualTargetingKeyValues(this.contextualResponse, taxonomyKeys, options);
  }

  // The ORTB2 site fragment the Prebid RTD module merges for the cached ctxSegments() response.
  ctxPrebidORTB2(): ContextualPrebidORTB2 {
    return ContextualPrebidORTB2(this.contextualResponse);
  }

  // Brand-safety classifications from the cached ctxSegments() response. Check
  // `assessed` before reading `categories`: an empty list means the page was
  // assessed and nothing was flagged only when `assessed` is true, and means
  // nothing is known about the page when it is false.
  ctxBrandSafety(): ContextualBrandSafety {
    return ContextualBrandSafetyOf(this.contextualResponse);
  }

  // Most severe brand-safety tier flagged on the cached ctxSegments() response,
  // or null when nothing is flagged. Null does not mean safe: it covers a page
  // assessed without a finding and a page nothing is known about alike, so a
  // gate that must tell those apart reads ctxBrandSafety().assessed too.
  ctxMaxRiskLevel(): ContextualRiskTier | null {
    return ContextualMaxRiskLevel(this.contextualResponse);
  }

  // Sentiment from the cached ctxSegments() response. Check `scored` before
  // reading the label or score: when false there is no sentiment for the page.
  ctxSentiment(): ContextualSentiment {
    return ContextualSentimentOf(this.contextualResponse);
  }

  // Emotions from the cached ctxSegments() response, in the order the DCN serves
  // them (highest score first); empty when the page has none.
  ctxEmotions(): ContextualEmotion[] {
    return ContextualEmotionsOf(this.contextualResponse);
  }

  // Named entities from the cached ctxSegments() response, in the order the DCN
  // serves them (highest score first); empty when the page has none.
  ctxEntities(): ContextualEntity[] {
    return ContextualEntitiesOf(this.contextualResponse);
  }

  async tokenize(id: string): Promise<TokenizeResponse> {
    await this.init;
    return Tokenize(this.dcn, id);
  }

  async resolve(id?: string): Promise<ResolveResponse> {
    await this.init;
    return Resolve(this.dcn, id);
  }

  static eid(email: string): string {
    return email ? "e:" + sha256.hex(email.toLowerCase().trim()) : "";
  }

  static sha256(string: string): string {
    return string ? sha256.hex(string) : "";
  }

  static cid(ppid: string, variant: number = 0): string {
    let prefix = "c:";

    if (typeof ppid !== "string") {
      throw new Error("Invalid ppid");
    }

    if (typeof variant !== "number" || isNaN(variant) || variant < 0 || variant > 19) {
      throw new Error("Invalid variant");
    }

    if (variant > 0) {
      prefix = `c${variant}:`;
    }

    return ppid ? prefix + ppid.trim() : "";
  }

  static TargetingKeyValues(tdata: TargetingResponse): TargetingKeyValues {
    return TargetingKeyValues(tdata);
  }

  static PrebidORTB2(tdata: TargetingResponse): PrebidORTB2 {
    return PrebidORTB2(tdata);
  }
}

function normalizeTargetingRequest(input: string | TargetingRequest): TargetingRequest {
  if (typeof input === "string") {
    return { ids: [input], hids: [] };
  }

  if (isObject(input)) {
    return { ids: input?.ids ?? [], hids: input?.hids ?? [] };
  }

  throw "Invalid request type for targeting. Expected string or object.";
}

export { OptableSDK, normalizeTargetingRequest };
export type { InitConfig };
export default OptableSDK;
