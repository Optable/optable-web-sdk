import fs from "fs";
import path from "path";

type Target = string | { types: string; default: string };

const root = path.join(__dirname, "..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
const exists = (file: string) => fs.existsSync(path.join(root, file));

const exportsMap: Record<string, Target> = JSON.parse(read("package.json")).exports;

const literalEntries = Object.entries(exportsMap)
  .map(([key, target]) => ({ key, target, dist: typeof target === "string" ? target : target.default }))
  .filter(({ key, dist }) => !key.includes("*") && dist.startsWith("./lib/dist/"));

const markdownIn = (dir: string) =>
  fs
    .readdirSync(path.join(root, dir), { recursive: true, encoding: "utf8" })
    .map((file) => path.join(dir, file))
    .filter(
      (file) => file.endsWith(".md") && !file.startsWith(path.join("lib", "dist")) && !file.includes("node_modules")
    );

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

  test("docs import only named entries", () => {
    const named = new Set(Object.keys(exportsMap).filter((key) => !key.includes("*")));
    const unknown = ["README.md", ...markdownIn("docs"), ...markdownIn("lib")].flatMap((file) =>
      [...read(file).matchAll(/["']@optable\/web-sdk\/([^"'\s]+)["']/g)]
        .filter(([, subpath]) => !named.has(`./${subpath}`))
        .map(([specifier]) => `${file}: ${specifier}`)
    );
    expect(unknown).toEqual([]);
  });
});
