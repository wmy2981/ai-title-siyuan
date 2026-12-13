// 用 Playwright CLI 给 assets/preview.html 截图，生成集市要求的插件预览图。
//
// 支持两种模式：
// 1. 注入模式（推荐）：assets/preview.html 在 <head> 中包含 <!--PREVIEW_STYLES--> 占位符时，
//    自动从本机思源安装目录只读加载本体 CSS、daylight 主题与图标集（可用 SIYUAN_RESOURCES
//    指定 resources 目录），并现场编译 src/index.scss 注入，做到与真机样式一致；
//    若页面使用思源内置 SVG 图标，需在 <body> 中引入 <script src="icon.js"></script>；
// 2. 静态模式：assets/preview.html 不含该占位符时，直接对静态页面截图。
//
// 尺寸与体积上限取自 plugin-sample/README.md 的 preview 字段说明（建议尺寸 1024*768，
// 支持 PNG/JPEG/WebP/AVIF，上限 512KiB）。先截到临时目录，任何一步失败都不会覆盖已有文件。
//
// 首次使用前需要下载 Chromium：pnpm exec playwright install chromium。
import {execFileSync} from "node:child_process";
import fs from "node:fs";
import {createRequire} from "node:module";
import os from "node:os";
import path from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";
import sharp from "sharp";

const EXPECTED_WIDTH = 1024;
const EXPECTED_HEIGHT = 768;
const MAX_BYTES = 512 * 1024;
const STYLES_PLACEHOLDER = "<!--PREVIEW_STYLES-->";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const htmlPath = path.join(root, "assets", "preview.html");
const pngPath = path.join(root, "assets", "preview.png");
const scssPath = path.join(root, "src", "index.scss");
const cssPath = path.join(root, "src", "index.css");

/** 兼容 pnpm 严格 node_modules 布局解析 playwright CLI 路径。 */
function resolvePlaywrightCli() {
    const require = createRequire(import.meta.url);
    try {
        const pkgPath = require.resolve("playwright/package.json");
        const cli = path.join(path.dirname(pkgPath), "cli.js");
        if (fs.existsSync(cli)) {
            return cli;
        }
    } catch {
        // 回退到常规相对路径探测
    }
    const fallback = path.join(root, "node_modules", "playwright", "cli.js");
    return fs.existsSync(fallback) ? fallback : "";
}

/** 只读探测本机思源安装目录的静态 resources 目录（不访问用户工作空间与数据目录）。 */
function findSiyuanResources() {
    const candidates = [];
    if (process.env.SIYUAN_RESOURCES) {
        candidates.push(process.env.SIYUAN_RESOURCES);
    }
    for (const base of [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA]) {
        if (!base) {
            continue;
        }
        candidates.push(path.join(base, "SiYuan", "resources"));
        candidates.push(path.join(base, "siyuan", "resources"));
        candidates.push(path.join(base, "Programs", "SiYuan", "resources"));
        candidates.push(path.join(base, "Programs", "siyuan", "resources"));
    }
    candidates.push(
        "/Applications/SiYuan.app/Contents/Resources",
        path.join(os.homedir(), "Applications", "SiYuan.app", "Contents", "Resources"),
        "/opt/SiYuan/resources",
        "/usr/lib/siyuan/resources",
        "/usr/share/siyuan/resources",
    );
    for (const dir of (process.env.PATH || "").split(path.delimiter)) {
        if (!dir) {
            continue;
        }
        for (const name of ["siyuan.exe", "siyuan"]) {
            const exe = path.join(dir, name);
            if (fs.existsSync(exe)) {
                candidates.push(path.join(path.dirname(path.dirname(exe))));
                candidates.push(path.join(path.dirname(exe), "resources"));
            }
        }
    }
    for (const candidate of candidates) {
        if (isSiyuanResources(candidate)) {
            return candidate;
        }
    }
    return "";
}

function isSiyuanResources(dir) {
    return fs.existsSync(path.join(dir, "appearance", "themes", "daylight", "theme.css"))
        && fs.existsSync(path.join(dir, "stage", "build", "app"))
        && fs.existsSync(path.join(dir, "appearance", "icons"));
}

/** 应用主体样式是 stage/build/app 里体积最大的 base.*.css。 */
function findHostCss(resources) {
    const buildDir = path.join(resources, "stage", "build", "app");
    const files = fs.readdirSync(buildDir)
        .filter((name) => /^base\..*\.css$/.test(name))
        .map((name) => path.join(buildDir, name))
        .sort((a, b) => fs.statSync(b).size - fs.statSync(a).size);
    return files[0] || "";
}

/** 图标 symbol 集：优先用 litheness（思源默认图标主题）。 */
function findIcons(resources) {
    const iconsDir = path.join(resources, "appearance", "icons");
    const preferred = path.join(iconsDir, "litheness", "icon.js");
    if (fs.existsSync(preferred)) {
        return preferred;
    }
    for (const name of fs.readdirSync(iconsDir)) {
        const candidate = path.join(iconsDir, name, "icon.js");
        if (fs.existsSync(candidate)) {
            return candidate;
        }
    }
    return "";
}

/** 编译插件 SCSS（优先 sass-embedded，其次 sass）；若项目直接用 CSS 则读取 CSS。 */
async function loadPluginCss() {
    if (fs.existsSync(scssPath)) {
        let sass;
        try {
            sass = await import("sass-embedded");
        } catch {
            try {
                sass = await import("sass");
            } catch {
                throw new Error("sass-embedded (or sass) is required to compile src/index.scss; run `pnpm add -D sass-embedded@latest`");
            }
        }
        const compiled = await sass.compileAsync(scssPath, {style: "expanded"});
        return compiled.css;
    }
    if (fs.existsSync(cssPath)) {
        return fs.readFileSync(cssPath, "utf8");
    }
    return "";
}

const playwrightCli = resolvePlaywrightCli();
if (!playwrightCli) {
    console.error("Playwright not found; run `pnpm install` first.");
    process.exit(1);
}

const html = fs.readFileSync(htmlPath, "utf8");
const width = /body\s*\{[^}]*?width:\s*(\d+)px/s.exec(html)?.[1];
const height = /body\s*\{[^}]*?height:\s*(\d+)px/s.exec(html)?.[1];

if (width !== String(EXPECTED_WIDTH) || height !== String(EXPECTED_HEIGHT)) {
    console.error(`assets/preview.html declares ${width}x${height}; the marketplace expects ${EXPECTED_WIDTH}x${EXPECTED_HEIGHT}`);
    process.exit(1);
}

const injectHostStyles = html.includes(STYLES_PLACEHOLDER);
let resources = "";
let hostCss = "";
let themeCss = "";
let icons = "";

if (injectHostStyles) {
    resources = findSiyuanResources();
    if (resources === "") {
        console.error(
            "SiYuan installation not found; preview injection mode needs the app CSS. "
            + "Set SIYUAN_RESOURCES to the app's resources directory (containing appearance/ and stage/).",
        );
        process.exit(1);
    }
    hostCss = findHostCss(resources);
    themeCss = path.join(resources, "appearance", "themes", "daylight", "theme.css");
    icons = findIcons(resources);
    if (hostCss === "" || icons === "") {
        console.error(`Could not find the app stylesheet or icon set under ${resources}`);
        process.exit(1);
    }
}

// 先截到临时目录：任何一步失败都不会破坏仓库里已有的 preview.png
const shotDir = fs.mkdtempSync(path.join(os.tmpdir(), "siyuan-preview-"));
let failure = "";

try {
    let targetPagePath = htmlPath;

    if (injectHostStyles) {
        fs.copyFileSync(themeCss, path.join(shotDir, "theme.css"));
        fs.copyFileSync(hostCss, path.join(shotDir, "host.css"));
        fs.copyFileSync(icons, path.join(shotDir, "icon.js"));
        const links = [
            '<link rel="stylesheet" href="theme.css">',
            '<link rel="stylesheet" href="host.css">',
        ];
        const pluginCss = await loadPluginCss();
        if (pluginCss) {
            fs.writeFileSync(path.join(shotDir, "plugin.css"), pluginCss);
            links.push('<link rel="stylesheet" href="plugin.css">');
        }
        targetPagePath = path.join(shotDir, "preview.html");
        fs.writeFileSync(targetPagePath, html.replace(STYLES_PLACEHOLDER, links.join("\n")));
    }

    const shotPath = path.join(shotDir, "preview.png");
    try {
        execFileSync(process.execPath, [
            playwrightCli,
            "screenshot",
            "--browser=chromium",
            `--viewport-size=${EXPECTED_WIDTH},${EXPECTED_HEIGHT}`,
            "--wait-for-timeout=500",
            pathToFileURL(targetPagePath).href,
            shotPath,
        ], {stdio: ["ignore", "ignore", "inherit"]});
    } catch {
        throw new Error("Screenshot failed; if Chromium is missing, run: pnpm exec playwright install chromium");
    }

    const metadata = await sharp(shotPath).metadata();
    const actual = `${metadata.width}x${metadata.height}`;
    if (actual !== `${EXPECTED_WIDTH}x${EXPECTED_HEIGHT}`) {
        throw new Error(`The screenshot is ${actual}, expected ${EXPECTED_WIDTH}x${EXPECTED_HEIGHT}`);
    }

    const before = fs.statSync(shotPath).size;
    const optimized = await sharp(shotPath)
        .png({compressionLevel: 9, palette: true, quality: 92, effort: 10})
        .toBuffer();
    if (optimized.length > MAX_BYTES) {
        throw new Error(`The compressed preview is ${optimized.length} bytes, over the marketplace limit of ${MAX_BYTES}`);
    }

    fs.writeFileSync(pngPath, optimized);
    console.log(`assets/preview.png: ${before} -> ${optimized.length} bytes (${actual}, limit ${MAX_BYTES})`);
    if (injectHostStyles) {
        console.log(`host css: ${path.relative(resources, hostCss)}`);
    }
} catch (error) {
    failure = error.message;
} finally {
    fs.rmSync(shotDir, {recursive: true, force: true});
}

if (failure) {
    console.error(failure);
    process.exit(1);
}
