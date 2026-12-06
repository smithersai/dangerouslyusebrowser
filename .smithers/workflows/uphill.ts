import { Flow } from "@smthrs/flow"
import { Node } from "@smthrs/plan"
import { CiJob } from "@smthrs/sandbox"
import { Schema } from "effect"

const uphillJob = CiJob.make("uphill", {
  steps: [
    {
      name: "uphill-check",
      run: 'PATH="$HOME/.uphill/bin:$HOME/.bun/bin:$PATH"; (command -v uphill >/dev/null 2>&1 && uphill check) || npx --yes uphill@0.0.11 check',
      timeoutSeconds: 300,
    },
    {
      name: "uphill-compact",
      run: 'PATH="$HOME/.uphill/bin:$HOME/.bun/bin:$PATH"; (command -v uphill >/dev/null 2>&1 && uphill --compact) || npx --yes uphill@0.0.11 --compact',
      timeoutSeconds: 300,
    },
    {
      name: "build-audit-report",
      run: "node scripts/build-audit-report.mjs",
      timeoutSeconds: 300,
    },
  ],
})

export default Flow.make("uphill", {
  description: "Score Dub bridge safety, TypeScript quality, MCP security, fuzzing, and docs with Uphill Lighthouse backpressure.",
  capabilities: ["sandbox:job"],
  modelInvocable: true,
  payload: {
    run: Schema.String,
    repo: Schema.String,
    sha: Schema.String,
    ref: Schema.String,
    event: Schema.String,
  },
  success: Schema.Struct({
    uphill: CiJob.Result,
  }),
  body: (run) =>
    Node.all({
      uphill: uphillJob.call(run),
    }),
})
