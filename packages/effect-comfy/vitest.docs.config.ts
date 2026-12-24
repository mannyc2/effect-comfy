import * as Doctest from "@effect/doctest/Plugin"
import { defineProject } from "vitest/config"

// Runs the examples in the JSDoc of `src/` as tests: each fence marked
// `ts import.meta.vitest` is one test, and each trailing `// =>` an assertion.
export default defineProject({
  plugins: [Doctest.plugin()],
  // Examples import effect-comfy by its entry points, which resolve to source.
  resolve: { conditions: ["@effect-comfy/source"] },
  ssr: { resolve: { conditions: ["@effect-comfy/source"] } },
  test: {
    name: "effect-comfy:docs",
    include: [],
    includeSource: ["src/**/*.ts"],
    // The first example of a file loads the whole library within its own time, which can take more than the 5 seconds
    // a test gets by default when the machine is busy.
    testTimeout: 30_000
  }
})
