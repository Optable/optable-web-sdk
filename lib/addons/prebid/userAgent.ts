/**
 * @license
 * User-agent rules ported from bowser 2.14.1.
 *
 * Copyright 2015, Dustin Diaz (the "Original Author")
 * All rights reserved.
 *
 * MIT License
 *
 * Permission is hereby granted, free of charge, to any person
 * obtaining a copy of this software and associated documentation
 * files (the "Software"), to deal in the Software without
 * restriction, including without limitation the rights to use,
 * copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the
 * Software is furnished to do so, subject to the following
 * conditions:
 *
 * The above copyright notice and this permission notice shall be
 * included in all copies or substantial portions of the Software.
 *
 * Distributions of all or part of the Software intended to be used
 * by the recipients as they would use the unmodified Software,
 * containing modifications that substantially alter, remove, or
 * disable functionality of the Software, outside of the documented
 * configuration mechanisms provided by the Software, shall be
 * modified such that the Original Author's bug reporting email
 * addresses and urls are either replaced with the contact information
 * of the parties responsible for the changes, or removed entirely.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
 * EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES
 * OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
 * NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT
 * HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
 * WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
 * FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR
 * OTHER DEALINGS IN THE SOFTWARE.
 *
 *
 * Except where noted, this license applies to any and all software
 * programs and associated documentation files created by the
 * Original Author, when distributed with the Software.
 */

// The analytics payload carries this result, so parseUserAgent(ua) must keep returning
// what Bowser.parse(ua) returned.

export type ParsedUserAgent = {
  browser: { name?: string; version?: string };
  os: { name?: string; version?: string; versionName?: string };
  platform: { type?: string; vendor?: string; model?: string };
  engine: { name?: string; version?: string };
};

type Os = ParsedUserAgent["os"];
type Platform = ParsedUserAgent["platform"];
type Named = { name: string; version?: string };
type Test = RegExp | ((ua: string, parsed: ParsedUserAgent) => boolean);
type Rule<T> = [Test, (ua: string) => T];

const VERSION = /version\/(\d+(\.?_?\d+)+)/i;
const CHROME = /(?:chrome|crios|crmo)\/(\d+(\.?_?\d+)+)/i;
const QQ = /(?:qqbrowserlite|qqbrowser)\/(\d+(\.?_?\d+)+)/i;

// Version patterns that follow a keyword, see keyword().
const BOT = /\/(\d+(\.\d+)+)/.source;
const SPIDER = /(?:-[-\w]+)?[\s/](\d+(\.\d+)+)/.source;
const LOOSE = /[\s/](\d+(\.?_?\d+)+)/.source;
const STRICT = /[\s/](\d+(\.\d+)+)/.source;
const SLASH = /\/(\d+(\.?_?\d+)+)/.source;

function first(ua: string, ...patterns: RegExp[]): string {
  for (const pattern of patterns) {
    const match = ua.match(pattern);
    if (match && match[1]) return match[1];
  }
  return "";
}

// named() drops a version it cannot find; versioned() keeps it as "".
function named(name: string, ...patterns: RegExp[]) {
  return (ua: string): Named => {
    const version = first(ua, ...patterns);
    return version ? { name, version } : { name };
  };
}

function versioned(name: string, ...patterns: RegExp[]) {
  return (ua: string): Required<Named> => ({ name, version: first(ua, ...patterns) });
}

// Tests for the keyword, and turns each string pattern into the keyword followed by that pattern.
function keyword(token: string, name: string, ...patterns: (RegExp | string)[]): Rule<Named> {
  const versions = patterns.map((p) => (typeof p === "string" ? new RegExp(`(?:${token})${p}`, "i") : p));
  return [new RegExp(token, "i"), named(name, ...versions)];
}

function device(type: string, vendor?: string, model?: string | RegExp) {
  return (ua: string): Platform => {
    const platform: Platform = { type };
    const modelName = typeof model === "object" ? first(ua, model) : model;
    if (vendor) platform.vendor = vendor;
    if (modelName) platform.model = modelName;
    return platform;
  };
}

const isAndroid = (ua: string) => !/like android/i.test(ua) && /android/i.test(ua);

function fallbackBrowser(ua: string): Named {
  const match = ua.match(ua.includes("(") ? /^(.*)\/(.*)[ \t]\((.*)/ : /^(.*)\/(.*) /);
  return { name: (match && match[1]) || "", version: (match && match[2]) || "" };
}

const BROWSERS: Rule<Named>[] = [
  keyword("gptbot", "GPTBot", BOT, VERSION),
  keyword("chatgpt-user", "ChatGPT-User", BOT, VERSION),
  keyword("oai-searchbot", "OAI-SearchBot", BOT, VERSION),
  keyword("claudebot|claude-web|claude-user|claude-searchbot", "ClaudeBot", BOT, VERSION),
  keyword("omgilibot|webzio-extended", "Omgilibot", BOT, VERSION),
  keyword("diffbot", "Diffbot", BOT, VERSION),
  keyword("perplexitybot", "PerplexityBot", BOT, VERSION),
  keyword("perplexity-user", "Perplexity-User", BOT, VERSION),
  keyword("youbot", "YouBot", BOT, VERSION),
  keyword("meta-webindexer", "Meta-WebIndexer", BOT, VERSION),
  keyword("meta-externalads", "Meta-ExternalAds", BOT, VERSION),
  keyword("meta-externalagent", "Meta-ExternalAgent", BOT, VERSION),
  keyword("meta-externalfetcher", "Meta-ExternalFetcher", BOT, VERSION),
  keyword("googlebot", "Googlebot", /\/(\d+\.\d+)/.source, VERSION),
  keyword("linespider", "Linespider", SPIDER, VERSION),
  keyword("amazonbot", "AmazonBot", BOT, VERSION),
  keyword("bingbot", "BingCrawler", BOT, VERSION),
  keyword("baiduspider", "BaiduSpider", BOT, VERSION),
  keyword("duckduckbot", "DuckDuckBot", BOT, VERSION),
  keyword("ia_archiver", "InternetArchiveCrawler", BOT, VERSION),
  keyword("facebookexternalhit|facebookcatalog", "FacebookExternalHit"),
  keyword("slackbot|slack-imgproxy", "SlackBot", SPIDER, VERSION),
  keyword("yahoo!?[\\s/]*slurp", "YahooSlurp"),
  keyword("yandexbot|yandexmobilebot", "YandexBot"),
  keyword("pingdom", "PingdomBot"),
  keyword("opera", "Opera", VERSION, LOOSE),
  [/opr\/|opios/i, named("Opera", /(?:opr|opios)[\s/](\S+)/i, VERSION)],
  keyword("samsungbrowser", "Samsung Internet for Android", VERSION, LOOSE),
  keyword("whale", "NAVER Whale Browser", VERSION, STRICT),
  keyword("palemoon", "Pale Moon", VERSION, STRICT),
  keyword("mzbrowser", "MZ Browser", STRICT, VERSION),
  keyword("focus", "Focus", STRICT, VERSION),
  keyword("swing", "Swing", STRICT, VERSION),
  keyword("coast", "Opera Coast", VERSION, LOOSE),
  [/opt\/\d+(?:.?_?\d+)+/i, named("Opera Touch", /opt[\s/](\d+(\.?_?\d+)+)/i, VERSION)],
  keyword("yabrowser", "Yandex Browser", LOOSE, VERSION),
  keyword("ucbrowser", "UC Browser", VERSION, LOOSE),
  keyword("maxthon|mxios", "Maxthon", VERSION, LOOSE),
  keyword("epiphany", "Epiphany", VERSION, LOOSE),
  keyword("puffin", "Puffin", VERSION, LOOSE),
  keyword("sleipnir", "Sleipnir", VERSION, LOOSE),
  keyword("k-meleon", "K-Meleon", VERSION, LOOSE),
  keyword("micromessenger", "WeChat", LOOSE, VERSION),
  [/qqbrowserlite/i, named("QQ Browser Lite", QQ, VERSION)],
  [/qqbrowser/i, named("QQ Browser", QQ, VERSION)],
  [/msie|trident/i, named("Internet Explorer", /(?:msie |rv:)(\d+(\.?_?\d+)+)/i)],
  [/\sedg\//i, named("Microsoft Edge", /\sedg\/(\d+(\.?_?\d+)+)/i)],
  [/edg([ea]|ios)/i, named("Microsoft Edge", /edg(?:[ea]|ios)\/(\d+(\.?_?\d+)+)/i)],
  keyword("vivaldi", "Vivaldi", SLASH),
  keyword("seamonkey", "SeaMonkey", SLASH),
  [/sailfish/i, named("Sailfish", /sailfish\s?browser\/(\d+(\.\d+)?)/i)],
  keyword("silk", "Amazon Silk", SLASH),
  [/phantom/i, named("PhantomJS", /phantomjs\/(\d+(\.?_?\d+)+)/i)],
  keyword("slimerjs", "SlimerJS", SLASH),
  [/blackberry|\bbb\d+|rim\stablet/i, named("BlackBerry", VERSION, /blackberry\d+\/(\d+(\.?_?\d+)+)/i)],
  [/(web|hpw)[o0]s/i, named("WebOS Browser", VERSION, /w(?:eb)?[o0]sbrowser\/(\d+(\.?_?\d+)+)/i)],
  [/bada/i, named("Bada", /dolfin\/(\d+(\.?_?\d+)+)/i)],
  [/tizen/i, named("Tizen", /(?:tizen\s?)?browser\/(\d+(\.?_?\d+)+)/i, VERSION)],
  keyword("qupzilla", "QupZilla", LOOSE, VERSION),
  keyword("librewolf", "LibreWolf", LOOSE),
  keyword("firefox|iceweasel|fxios", "Firefox", LOOSE),
  keyword("electron", "Electron", SLASH),
  [
    /sogoumobilebrowser|metasr|se 2\.[x]/i,
    named("Sogou Browser", /sogoumobilebrowser[\s/](\d+(\.?_?\d+)+)/i, CHROME, /se ([\d.]+)x/i),
  ],
  keyword("miuibrowser", "Miui", LOOSE),
  [/\sDdg\/[\d.]+$/i, named("DuckDuckGo", /\sDdg\/([\d.]+)$/i)],
  keyword("chromium", "Chromium", LOOSE, VERSION),
  [/chrome|crios|crmo/i, named("Chrome", CHROME)],
  keyword("gsa", "Google Search", SLASH),
  [isAndroid, named("Android Browser", VERSION)],
  [/playstation 4/i, named("PlayStation 4", VERSION)],
  [/safari|applewebkit/i, named("Safari", VERSION)],
  [() => true, fallbackBrowser],
];

const WINDOWS: Record<string, string> = {
  NT: "NT",
  XP: "XP",
  "NT 5.0": "2000",
  "NT 5.1": "XP",
  "NT 5.2": "2003",
  "NT 6.0": "Vista",
  "NT 6.1": "7",
  "NT 6.2": "8",
  "NT 6.3": "8.1",
  "NT 10.0": "10",
};
const MAC_10 = [
  "Leopard",
  "Snow Leopard",
  "Lion",
  "Mountain Lion",
  "Mavericks",
  "Yosemite",
  "El Capitan",
  "Sierra",
  "High Sierra",
  "Mojave",
  "Catalina",
];
const MAC_11 = ["Big Sur", "Monterey", "Ventura", "Sonoma", "Sequoia"];
const ANDROID: Record<number, string> = {
  3: "Honeycomb",
  5: "Lollipop",
  6: "Marshmallow",
  7: "Nougat",
  8: "Oreo",
  9: "Pie",
};

function majorMinor(version: string): [number, number] {
  const [major, minor = 0] = version
    .split(".")
    .slice(0, 2)
    .map((part) => parseInt(part, 10) || 0);
  return [major, minor];
}

function macOSName(version: string): string | undefined {
  const [major, minor] = majorMinor(version);
  return major === 10 ? MAC_10[minor - 5] : MAC_11[major - 11];
}

function androidName(version: string): string | undefined {
  const [major, minor] = majorMinor(version);
  if (major === 1) return minor < 5 ? undefined : minor < 6 ? "Cupcake" : "Donut";
  if (major === 2) return minor < 2 ? "Eclair" : minor === 2 ? "Froyo" : "Gingerbread";
  if (major === 4) return minor < 1 ? "Ice Cream Sandwich" : minor < 4 ? "Jelly Bean" : "KitKat";
  return ANDROID[major];
}

function withVersionName(os: Required<Named>, name: (version: string) => string | undefined): Os {
  const versionName = name(os.version);
  return versionName ? { ...os, versionName } : os;
}

const OSES: Rule<Os>[] = [
  [/Roku\/DVP/, versioned("Roku", /Roku\/DVP-(\d+\.\d+)/i)],
  [/windows phone/i, versioned("Windows Phone", /windows phone (?:os)?\s?(\d+(\.\d+)*)/i)],
  [
    /windows /i,
    (ua) => {
      const version = first(ua, /Windows ((NT|XP)( \d\d?.\d)?)/i);
      return { name: "Windows", version, versionName: WINDOWS[version] };
    },
  ],
  [/Macintosh(.*?) FxiOS(.*?)\//, named("iOS", /Version\/(\d[\d.]+)/)],
  [
    /macintosh/i,
    (ua) => {
      const version = first(ua, /mac os x (\d+(\.?_?\d+)+)/i).replace(/[_\s]/g, ".");
      return withVersionName({ name: "macOS", version }, macOSName);
    },
  ],
  [
    /(ipod|iphone|ipad)/i,
    (ua) => ({ name: "iOS", version: first(ua, /os (\d+([_\s]\d+)*) like mac os x/i).replace(/[_\s]/g, ".") }),
  ],
  [/OpenHarmony/i, versioned("HarmonyOS", /OpenHarmony\s+(\d+(\.\d+)*)/i)],
  [isAndroid, (ua) => withVersionName(versioned("Android", /android[\s/-](\d+(\.\d+)*)/i)(ua), androidName)],
  [/(web|hpw)[o0]s/i, named("WebOS", /(?:web|hpw)[o0]s\/(\d+(\.\d+)*)/i)],
  [
    /blackberry|\bbb\d+|rim\stablet/i,
    versioned("BlackBerry", /rim\stablet\sos\s(\d+(\.\d+)*)/i, /blackberry\d+\/(\d+([_\s]\d+)*)/i, /\bbb(\d+)/i),
  ],
  [/bada/i, versioned("Bada", /bada\/(\d+(\.\d+)*)/i)],
  [/tizen/i, versioned("Tizen", /tizen[/\s](\d+(\.\d+)*)/i)],
  [/linux/i, () => ({ name: "Linux" })],
  [/CrOS/, () => ({ name: "Chrome OS" })],
  [/PlayStation 4/, versioned("PlayStation 4", /PlayStation 4[/\s](\d+(\.\d+)*)/i)],
];

const PLATFORMS: Rule<Platform>[] = [
  [/googlebot/i, device("bot", "Google")],
  [/linespider/i, device("bot", "Line")],
  [/amazonbot/i, device("bot", "Amazon")],
  [/gptbot|chatgpt-user|oai-searchbot/i, device("bot", "OpenAI")],
  [/baiduspider/i, device("bot", "Baidu")],
  [/bingbot/i, device("bot", "Bing")],
  [/duckduckbot/i, device("bot", "DuckDuckGo")],
  [/claudebot|claude-web|claude-user|claude-searchbot/i, device("bot", "Anthropic")],
  [/omgilibot|webzio-extended/i, device("bot", "Webz.io")],
  [/diffbot/i, device("bot", "Diffbot")],
  [/perplexitybot|perplexity-user/i, device("bot", "Perplexity AI")],
  [/youbot/i, device("bot", "You.com")],
  [/ia_archiver/i, device("bot", "Internet Archive")],
  [
    /meta-webindexer|meta-externalads|meta-externalagent|meta-externalfetcher|facebookexternalhit|facebookcatalog/i,
    device("bot", "Meta"),
  ],
  [/slackbot|slack-imgproxy/i, device("bot", "Slack")],
  [/yahoo/i, device("bot", "Yahoo")],
  [/yandexbot|yandexmobilebot/i, device("bot", "Yandex")],
  [/pingdom/i, device("bot", "Pingdom")],
  [(ua) => /huawei/i.test(ua) && /can-l01/i.test(ua), device("mobile", "Huawei", "Nova")],
  [/huawei/i, device("mobile", "Huawei")],
  [/nexus\s*(?:7|8|9|10)/i, device("tablet", "Nexus")],
  [/ipad/i, device("tablet", "Apple", "iPad")],
  [/Macintosh(.*?) FxiOS(.*?)\//, device("tablet", "Apple", "iPad")],
  [/kftt build/i, device("tablet", "Amazon", "Kindle Fire HD 7")],
  [/silk/i, device("tablet", "Amazon")],
  [/tablet(?! pc)/i, device("tablet")],
  [(ua) => /ipod|iphone/i.test(ua) && !/like (ipod|iphone)/i.test(ua), device("mobile", "Apple", /(ipod|iphone)/i)],
  [/nexus\s*[0-6]|galaxy nexus/i, device("mobile", "Nexus")],
  [/Nokia/i, device("mobile", "Nokia", /Nokia\s+([0-9]+(\.[0-9]+)?)/i)],
  [/[^-]mobi/i, device("mobile")],
  [(_, { browser }) => browser.name === "BlackBerry", device("mobile", "BlackBerry")],
  [(_, { browser }) => browser.name === "Bada", device("mobile")],
  [(_, { browser }) => browser.name === "windows phone", device("mobile", "Microsoft")],
  [(_, { os }) => os.name === "Android" && Number(String(os.version).split(".")[0]) >= 3, device("tablet")],
  [(_, { os }) => os.name === "Android", device("mobile")],
  [/smart-?tv|smarttv|netcast/i, device("tv")],
  [(_, { os }) => os.name === "macOS", device("desktop", "Apple")],
  [(_, { os }) => os.name === "Windows" || os.name === "Linux", device("desktop")],
  [(_, { os }) => os.name === "PlayStation 4" || os.name === "Roku", device("tv")],
];

const isEdge = (_: string, { browser }: ParsedUserAgent) => browser.name === "Microsoft Edge";

const ENGINES: Rule<Named>[] = [
  [(ua, parsed) => isEdge(ua, parsed) && /\sedg\//i.test(ua), () => ({ name: "Blink" })],
  [isEdge, versioned("EdgeHTML", /edge\/(\d+(\.?_?\d+)+)/i)],
  keyword("trident", "Trident", SLASH),
  keyword("presto", "Presto", SLASH),
  [(ua) => /gecko/i.test(ua) && !/like gecko/i.test(ua), named("Gecko", /gecko\/(\d+(\.?_?\d+)+)/i)],
  [/webkit\/537\.36/i, () => ({ name: "Blink" })],
  keyword("webkit", "WebKit", SLASH),
];

function pick<T>(rules: Rule<T>[], ua: string, parsed: ParsedUserAgent): T | undefined {
  const rule = rules.find(([test]) => (typeof test === "function" ? test(ua, parsed) : test.test(ua)));
  return rule && rule[1](ua);
}

export function parseUserAgent(ua: string): ParsedUserAgent {
  const parsed: ParsedUserAgent = { browser: {}, os: {}, platform: {}, engine: {} };
  if (!ua) return parsed;
  parsed.browser = pick(BROWSERS, ua, parsed) || {};
  parsed.os = pick(OSES, ua, parsed) || {};
  parsed.platform = pick(PLATFORMS, ua, parsed) || {};
  parsed.engine = pick(ENGINES, ua, parsed) || {};
  return parsed;
}
