import { definePlugin, defineRule } from "@oxlint/plugins"

const TEST_FILE = /\.(test|spec)\.[cm]?tsx?$/
const RUNNERS = new Set(["runPromise", "runPromiseExit", "runSync", "runSyncExit", "runFork", "runCallback"])

const noManualRuntime = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Disallow running Effects by hand in test files" }
  },
  create(context) {
    if (!TEST_FILE.test(context.filename)) {
      return {}
    }
    return {
      CallExpression(node) {
        const callee = node.callee
        if (callee.type !== "MemberExpression" || callee.object.type !== "Identifier") {
          return
        }
        if (callee.property.type !== "Identifier") {
          return
        }
        const owner = callee.object.name
        const method = callee.property.name
        const isRunner = owner === "Effect" && RUNNERS.has(method)
        const isRuntime = owner === "ManagedRuntime" && method === "make"
        if (isRunner || isRuntime) {
          context.report({
            node,
            message: `${owner}.${method} in a test bypasses the test runtime. Fix: use it.effect or it.layer from @effect/vitest.`
          })
        }
      }
    }
  }
})

export default definePlugin({
  meta: { name: "effect-tests" },
  rules: { "no-manual-runtime": noManualRuntime }
})
