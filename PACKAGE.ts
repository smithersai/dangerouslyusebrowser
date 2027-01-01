import { Smithers as S } from "@smthrs/targets"
import { Package as smithersPackage } from "./.smithers/PACKAGE.ts"

const factorySources = smithersPackage["factory-sources"]

const node = S.Host.bin("node")
const npm = S.Host.bin("npm")
const cxx = S.Host.bin("c++")
const sh = S.Host.bin("sh")
const bash = S.Host.bin("bash")

// Tight source closures so unrelated edits never invalidate cached build/test targets.
const manifests = S.Filegroup({
  cwd: "//",
  srcs: [
    S.file("//package.json"),
    S.file("//package-lock.json"),
    S.file("//tsconfig.json")
  ]
})

const nativeSources = S.Filegroup({
  cwd: "//",
  srcs: [
    S.glob("//native/**"),
    S.file("//scripts/build-native.mjs")
  ]
})

const tsSources = S.Filegroup({
  cwd: "//",
  srcs: [
    manifests,
    S.glob("//src/**"),
    S.glob("//bin/**")
  ]
})

const chromiumOverlay = S.Filegroup({
  cwd: "//",
  srcs: [
    S.file("//chromium/revision.json"),
    S.glob("//chromium/overlay/**"),
    S.glob("//chromium/patches/**"),
    S.file("//scripts/chromium.mjs"),
    S.file("//scripts/verify-overlay.mjs")
  ]
})

const nativeBuild = S.Shell.Build({
  summary: "Compile the C++20 N-API bridge addon (build/Release/dub.node)",
  bin: node,
  tools: [cxx],
  args: ["scripts/build-native.mjs"],
  data: [nativeSources],
  outDirs: ["build/Release"],
  sandbox: "none",
  timeout: "5m"
})

const typecheck = S.Shell.Test({
  summary: "Typecheck TypeScript sources with tsc --noEmit",
  bin: npm,
  tools: [node],
  args: ["run", "typecheck"],
  data: [tsSources],
  sandbox: "none",
  timeout: "5m"
})

const tsBuild = S.Shell.Build({
  summary: "Emit compiled JavaScript and declaration files into dist/",
  bin: npm,
  tools: [node],
  args: ["run", "build"],
  data: [tsSources],
  outDirs: ["dist"],
  sandbox: "none",
  timeout: "5m"
})

const testNative = S.Shell.Test({
  summary: "Run compiled N-API framing, deadline, concurrency, and push-stream tests",
  bin: node,
  args: ["--test", "tests/native.test.mjs"],
  data: [nativeBuild, tsBuild, S.file("//tests/native.test.mjs")],
  sandbox: "none",
  timeout: "5m"
})

const testNativeStream = S.Shell.Test({
  summary: "Run N-API stream handle lifetime, close ordering, and process exit regression tests",
  bin: node,
  args: ["--test", "tests/native-stream.test.mjs"],
  data: [nativeBuild, S.file("//tests/native-stream.test.mjs")],
  sandbox: "none",
  timeout: "5m"
})

const testMcp = S.Shell.Test({
  summary: "Run incur MCP client, HTTP security boundary, capability handshake, and auth tests",
  bin: node,
  args: ["--test", "tests/mcp.test.mjs"],
  data: [nativeBuild, tsBuild, S.file("//tests/mcp.test.mjs")],
  sandbox: "none",
  timeout: "5m"
})

const testSkill = S.Shell.Test({
  summary: "Hold skills/dub/SKILL.md to the served MCP tool list, the untrusted policy, the site copy, and the README",
  bin: node,
  args: ["--test", "tests/skill.test.mjs"],
  data: [
    nativeBuild,
    tsBuild,
    S.file("//tests/skill.test.mjs"),
    S.file("//skills/dub/SKILL.md"),
    S.file("//site/SKILL.md"),
    S.file("//site/llms.txt"),
    S.file("//README.md")
  ],
  sandbox: "none",
  timeout: "5m"
})

const testFuzz = S.Shell.Test({
  summary: "Run N-API framing, installer SHA-256, duration, and HTTP boundary fuzz tests",
  bin: node,
  args: ["--test", "tests/fuzz.test.mjs"],
  data: [nativeBuild, tsBuild, S.file("//tests/fuzz.test.mjs")],
  sandbox: "none",
  timeout: "5m"
})

const testFuzzAdversarial = S.Shell.Test({
  summary: "Run seeded model-based fuzz suites over auth, HTTP, dispatch-gate, and N-API stream seams",
  bin: node,
  args: ["--test", "tests/fuzz-adversarial.test.mjs"],
  data: [nativeBuild, tsBuild, S.file("//tests/fuzz-adversarial.test.mjs")],
  sandbox: "none",
  timeout: "5m"
})

const testPlugins = S.Shell.Test({
  summary: "Run Smithers QuickJS code mode, Jev, BYO agent, reactive trigger, and plugin tests",
  bin: node,
  args: ["--test", "tests/plugins-smithers.test.mjs"],
  data: [nativeBuild, tsBuild, S.file("//tests/plugins-smithers.test.mjs")],
  sandbox: "none",
  timeout: "5m"
})

const testAuth = S.Shell.Test({
  summary: "Run cloud MCP one-time sandbox auth, replay rejection, and untrusted attenuation tests",
  bin: node,
  args: ["--test", "tests/auth.test.mjs"],
  data: [tsBuild, S.file("//tests/auth.test.mjs")],
  sandbox: "none",
  timeout: "5m"
})

const testSecurityRegressions = S.Shell.Test({
  summary: "Run regression tests for the defects recorded by the SAFETY.md audit",
  bin: node,
  args: ["--test", "tests/security-regressions.test.mjs"],
  data: [nativeBuild, tsBuild, S.file("//tests/security-regressions.test.mjs")],
  sandbox: "none",
  timeout: "5m"
})

const testFactory = S.Shell.Test({
  summary: "Verify Smithers Cloud home schema, factory flows, CI trust isolation, test targets, wiki, and audit UI",
  bin: node,
  args: ["--test", "tests/factory.test.mjs"],
  data: [
    S.file("//PACKAGE.ts"),
    S.glob("//tests/*.test.mjs"),
    S.file("//.mcp.json"),
    factorySources,
    S.glob("//.github/workflows/**"),
    S.file("//site/llms.txt"),
    S.file("//site/audit.html"),
    S.file("//site/history.html")
  ],
  sandbox: "none",
  timeout: "5m"
})

const testCliScripts = S.Shell.Test({
  summary: "Run CLI one-time auth mint/exchange, sandbox script, and Home/site contract tests",
  bin: node,
  args: ["--test", "tests/cli-and-scripts.test.mjs"],
  data: [
    tsBuild,
    S.glob("//bin/**"),
    S.file("//tests/cli-and-scripts.test.mjs"),
    S.file("//scripts/mint-sandbox-auth.mjs"),
    chromiumOverlay,
    S.file("//scripts/verify-factory.mjs"),
    S.file("//scripts/verify-home.mjs"),
    factorySources,
    S.file("//site/index.html"),
    S.file("//site/audit-summary.json")
  ],
  sandbox: "none",
  timeout: "5m"
})

const testLaunch = S.Shell.Test({
  summary: "Run launch socket guards, attachProfile ownership states, and Browser handshake tests",
  bin: node,
  args: ["--test", "tests/launch-and-browser.test.mjs"],
  data: [nativeBuild, tsBuild, S.file("//tests/launch-and-browser.test.mjs")],
  sandbox: "none",
  timeout: "5m"
})

const testLaunchSocket = S.Shell.Test({
  summary: "Run control-socket ownership, stale socket, and default path tests",
  bin: node,
  args: ["--test", "tests/launch-socket.test.mjs"],
  data: [nativeBuild, tsBuild, S.file("//tests/launch-socket.test.mjs")],
  sandbox: "none",
  timeout: "5m"
})

const testServe = S.Shell.Test({
  summary: "Run server lifecycle and port reuse tests",
  bin: node,
  args: ["--test", "tests/serve.test.mjs"],
  data: [nativeBuild, tsBuild, S.file("//tests/serve.test.mjs")],
  sandbox: "none",
  timeout: "5m"
})

const testServeSignals = S.Shell.Test({
  summary: "Check that each shutdown signal stops the launched browser",
  bin: node,
  args: ["--test", "tests/serve-signals.test.mjs"],
  data: [nativeBuild, tsBuild, S.file("//tests/fixtures/wire-browser.mjs"), S.file("//tests/serve-signals.test.mjs")],
  sandbox: "none",
  timeout: "5m"
})

const testSiteControls = S.Shell.Test({
  summary: "Check the site controls against the current HTML",
  bin: node,
  args: ["--test", "tests/site-controls.test.mjs"],
  data: [S.file("//site/index.html"), S.file("//tests/site-controls.test.mjs")],
  sandbox: "none",
  timeout: "5m"
})

const testSiteBrand = S.Shell.Test({
  summary: "Check link previews, brand links, Agent symbols and licensed fonts on all four public pages",
  bin: node,
  args: ["--test", "tests/site-brand.test.mjs"],
  data: [
    S.file("//scripts/site-brand.mjs"),
    S.glob("//site/*.html"),
    S.glob("//site/*.css"),
    S.glob("//site/*.svg"),
    S.glob("//site/fonts/**"),
    S.file("//tests/site-brand.test.mjs")
  ],
  sandbox: "none",
  timeout: "5m"
})

const testReleaseWorkflow = S.Shell.Test({
  summary: "Run the release upload step against a stand-in GitHub and check the published checksums",
  bin: node,
  tools: [bash, sh],
  args: ["--test", "tests/release-workflow.test.mjs"],
  data: [
    S.file("//.github/workflows/release.yml"),
    S.file("//tests/release-workflow.test.mjs"),
    S.file("//scripts/release-browser.mjs"),
    S.file("//src/download.ts"),
    S.file("//package.json")
  ],
  sandbox: "none",
  timeout: "2m"
})

const testOutageDrill = S.Shell.Test({
  summary: "Run the checkout outage drill and compare its documented output",
  bin: node,
  args: ["--test", "tests/outage-drill.test.mjs"],
  data: [nativeBuild, tsBuild, S.glob("//demos/outage-drill/**"), S.file("//tests/outage-drill.test.mjs")],
  sandbox: "none",
  timeout: "5m"
})

const overlayCheck = S.Shell.Test({
  summary: "Verify pinned Chromium 157 revision, unified patches, and leak-free overlay files",
  bin: node,
  args: ["scripts/verify-overlay.mjs"],
  data: [chromiumOverlay],
  sandbox: "none",
  timeout: "2m"
})

const cliSmoke = S.Shell.Test({
  summary: "Verify dub CLI entry point renders help without launching Chromium",
  bin: sh,
  tools: [node],
  args: ["-eu", "-c", "node bin/dub.mjs --help >/dev/null"],
  data: [nativeBuild, tsBuild, S.glob("//bin/**")],
  sandbox: "none",
  timeout: "2m"
})

export const Package = S.Package({
  targets: {
    "manifests": manifests,
    "native-sources": nativeSources,
    "ts-sources": tsSources,
    "chromium-overlay": chromiumOverlay,
    "native-build": nativeBuild,
    "typecheck": typecheck,
    "ts-build": tsBuild,
    "test-native": testNative,
    "test-native-stream": testNativeStream,
    "test-mcp": testMcp,
    "test-skill": testSkill,
    "test-fuzz": testFuzz,
    "test-fuzz-adversarial": testFuzzAdversarial,
    "test-plugins": testPlugins,
    "test-auth": testAuth,
    "test-security-regressions": testSecurityRegressions,
    "test-factory": testFactory,
    "test-cli-scripts": testCliScripts,
    "test-launch": testLaunch,
    "test-launch-socket": testLaunchSocket,
    "test-serve": testServe,
    "test-serve-signals": testServeSignals,
    "test-site-controls": testSiteControls,
    "test-site-brand": testSiteBrand,
    "test-release-workflow": testReleaseWorkflow,
    "test-outage-drill": testOutageDrill,
    "overlay-check": overlayCheck,
    "cli-smoke": cliSmoke
  }
})
