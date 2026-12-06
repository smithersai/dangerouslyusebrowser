import { Flow } from "@smthrs/flow"
import { Node } from "@smthrs/plan"
import { CiJob } from "@smthrs/sandbox"
import { Schema } from "effect"

const promptCheck = CiJob.make("gardening-prompt", {
  steps: [
    {
      name: "verify-prompt",
      run: "test -s .smithers/prompts/gardening.md && head -n 5 .smithers/prompts/gardening.md"
    }
  ]
})

const buildAndTest = CiJob.make("build-and-test", {
  steps: [
    { name: "install", run: "npm ci --ignore-scripts", timeoutSeconds: 300 },
    { name: "build-native", run: "npm run build:native", timeoutSeconds: 300 },
    { name: "typecheck", run: "npm run typecheck", timeoutSeconds: 180 },
    { name: "build", run: "npm run build", timeoutSeconds: 180 },
    { name: "unit-and-fuzz-tests", run: "npm test", timeoutSeconds: 300 }
  ]
})

const factoryAndUphill = CiJob.make("factory-and-uphill", {
  needs: ["build-and-test"],
  steps: [
    { name: "install", run: "npm ci --ignore-scripts", timeoutSeconds: 300 },
    { name: "build-native", run: "npm run build:native", timeoutSeconds: 300 },
    { name: "verify-factory", run: "node scripts/verify-factory.mjs" },
    { name: "verify-home", run: "node scripts/verify-home.mjs" },
    { name: "smthrs-ci", run: "npm run ci", timeoutSeconds: 300 },
    { name: "uphill-check", run: "npx --yes uphill@0.0.11 check", timeoutSeconds: 300 },
    { name: "uphill-targets", run: "npx --yes uphill@0.0.11 --compact --require-targets", timeoutSeconds: 300 }
  ]
})

export default Flow.make("gardening", {
  description: "Daily Dub gardening: verify prompt, typecheck, build, tests, factory/home checks, smthrs ci //..., and Uphill metrics.",
  capabilities: ["sandbox:job"],
  modelInvocable: true,
  payload: {
    run: Schema.String,
    repo: Schema.String,
    sha: Schema.String,
    ref: Schema.String,
    event: Schema.String
  },
  success: Schema.Struct({
    promptCheck: CiJob.Result,
    buildAndTest: CiJob.Result,
    factoryAndUphill: CiJob.Result
  }),
  body: (run) =>
    Node.all({
      promptCheck: promptCheck.call(run),
      buildAndTest: buildAndTest.call(run),
      factoryAndUphill: factoryAndUphill.call(run)
    })
})
