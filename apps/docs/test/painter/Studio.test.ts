import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Fiber, Latch, String } from "effect"
import { compose } from "../../src/painter/Composition.ts"
import { sampled } from "../../src/painter/Sampler.ts"
import { makeStudio, type Picture } from "../../src/painter/Studio.ts"
import { understand } from "../../src/painter/Words.ts"

/** A WebGL that draws nothing, and knows which of its things are there, and which were used after they were deleted. */
const fakeCanvas = () => {
  const [made, deleted] = [new Set<unknown>(), new Set<unknown>()]
  /** Opens when something is deleted. */
  const deletes = Latch.makeUnsafe()
  const misused: Array<string> = []
  let [things, asked] = [0, 0]
  const answers: Readonly<Record<string, unknown>> = {
    getExtension: () => ({ COMPLETION_STATUS_KHR: 1, loseContext: () => undefined }),
    isContextLost: () => false,
    getProgramParameter: () => true,
    getParameter: () => 4,
    getProgramInfoLog: () => "",
    getUniformBlockIndex: () => 0,
    // The graphics card isn't done at once, so there is time to stop a picture.
    clientWaitSync: () => (asked++ % 15 === 14 ? "done" : "TIMEOUT_EXPIRED"),
    drawingBufferWidth: 64,
    drawingBufferHeight: 64
  }
  const gl = new Proxy(answers, {
    get: (_, name: string) =>
      name in answers
        ? answers[name]
        : /^[A-Z0-9_]+$/.test(name)
          ? name
          : (...given: ReadonlyArray<unknown>) => {
              if (String.startsWith(name, "create") || name === "fenceSync") {
                const thing = { name, id: things++ }
                if (name === "createTexture") made.add(thing)
                return thing
              }
              if (String.startsWith(name, "delete")) {
                deleted.add(given[0])
                made.delete(given[0])
                deletes.openUnsafe()
              } else if (/^bind(?:Texture|Framebuffer)$/.test(name) && Array.some(given, (each) => deleted.has(each))) {
                misused.push(name)
              }
              return name === "getUniformLocation" ? { name } : undefined
            }
  })
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Node has no canvas, and the painter asks this one for nothing else
  const canvas = { width: 1, height: 1, getContext: () => gl } as unknown as OffscreenCanvas
  return { canvas, misused, textures: () => made.size, deletes }
}

const picture = (width: number, height: number): Picture => ({
  key: `${width}x${height}`,
  width,
  height,
  layout: (page) => compose(understand("a cabin by a lake"), 1, page, 1),
  sampled: sampled({ seed: 1, width, height, steps: 20, step: 20, cfg: 7 })
})

describe("makeStudio", () => {
  it.live("paints on after someone stopped a picture on its way", () =>
    Effect.gen(function* () {
      const { canvas, deletes, misused, textures } = fakeCanvas()
      const studio = yield* makeStudio(canvas)
      const [large, small, wide] = [picture(1024, 1024), picture(384, 384), picture(1280, 720)]
      yield* studio.prepare(large)
      yield* studio.prepare(small)
      const before = textures()

      deletes.closeUnsafe()
      const stopped = yield* Effect.forkChild(studio.prepare(wide))
      // Its room takes the place of the large one's.
      yield* deletes.await
      yield* Fiber.interrupt(stopped)

      studio.develop(yield* studio.prepare(large), large)
      assert.deepStrictEqual(misused, [])
      yield* studio.prepare(wide)
      yield* studio.prepare(small)
      assert.isAtMost(textures(), before + 2)
    }).pipe(Effect.scoped)
  )
})
