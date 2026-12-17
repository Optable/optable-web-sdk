import fs from "fs";
import path from "path";

type ModuleTarget = { types: string; default: string };
type Target = string | ModuleTarget;

const root = path.join(__dirname, "..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
const exists = (file: string) => fs.existsSync(path.join(root, file));
const filesIn = (dir: string) =>
  fs.readdirSync(path.join(root, dir), { recursive: true, encoding: "utf8" }).map((file) => path.join(dir, file));

const pkg = JSON.parse(read("package.json"));
const exportsMap: Record<string, Target> = pkg.exports;
const moduleTarget = (module: string): ModuleTarget => ({
  types: `./lib/dist/${module}.d.ts`,
  default: `./lib/dist/${module}.js`,
});

const literalEntries = Object.entries(exportsMap)
  .map(([key, target]) => ({ key, target, dist: typeof target === "string" ? target : target.default }))
  .filter(({ key, dist }) => !key.includes("*") && dist.startsWith("./lib/dist/"));

const namedEntries = Object.entries(exportsMap)
  .filter(([key]) => /^\.\/[a-z0-9-]+$/.test(key))
  .map(([key, target]) => ({ name: key.slice(2), target: target as ModuleTarget }));

const indexDirs = filesIn("lib")
  .filter((file) => path.basename(file) === "index.ts")
  .map((file) => path.relative("lib", path.dirname(file)));

describe("package.json exports", () => {
  test.each(literalEntries)("$key -> $dist has a source module in lib/", ({ target, dist }) => {
    if (typeof target !== "string") {
      expect(Object.keys(target)[0]).toBe("types");
      expect(target.types.replace(/\.d\.ts$/, "")).toBe(target.default.replace(/\.js$/, ""));
    }
    // lib/dist/X.js comes from lib/X.ts, or from lib/X.js via allowJs; build.json is copied as is.
    const source = dist.replace("./lib/dist/", "lib/");
    expect([source, source.replace(/\.js$/, ".ts")].some(exists)).toBe(true);
  });

  test("paths that resolved before the map still resolve", () => {
    expect(exportsMap).toMatchObject({
      "./lib/dist/*.js": moduleTarget("*"),
      "./lib/dist/*": moduleTarget("*"),
      "./lib/dist/build.json": "./lib/dist/build.json",
      "./browser/dist/*.js": "./browser/dist/*.js",
      "./browser/dist/*": "./browser/dist/*.js",
      "./package.json": "./package.json",
    });
  });

  // A pattern maps a path to one file, so it cannot find a directory's index.js.
  test.each(indexDirs)("the directory import lib/dist/%s has its own entry", (dir) => {
    expect(exportsMap[`./lib/dist/${dir}`]).toEqual(moduleTarget(`${dir}/index`));
  });

  // TypeScript ignores exports under moduleResolution node and reads typesVersions instead.
  test("typesVersions names the same entries", () => {
    expect(pkg.typesVersions).toEqual({
      "*": Object.fromEntries(namedEntries.map(({ name, target }) => [name, [target.types.replace("./", "")]])),
    });
  });

  test("docs import only named entries", () => {
    const names = new Set(namedEntries.map(({ name }) => name));
    const docs = ["README.md", ...filesIn("docs"), ...filesIn("lib")].filter((file) => file.endsWith(".md"));
    const unknown = docs.flatMap((file) =>
      [...read(file).matchAll(/["']@optable\/web-sdk\/([^"'\s]+)["']/g)]
        .filter(([, subpath]) => !names.has(subpath))
        .map(([specifier]) => `${file}: ${specifier}`)
    );
    expect(unknown).toEqual([]);
  });

  test("the README lists every named entry", () => {
    const readme = read("README.md");
    expect(
      namedEntries.map(({ name }) => name).filter((name) => !readme.includes(`\`@optable/web-sdk/${name}\``))
    ).toEqual([]);
  });
});
