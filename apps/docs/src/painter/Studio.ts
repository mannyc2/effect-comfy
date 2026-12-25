/**
 * Paints layouts. A picture is made once, as a scene: the shape of the land as
 * a map, then sky, land, water and everything that stands there, and all of it
 * a second time upside down for the water to mirror. What the sampler's steps
 * and guidance do to it is one more pass over that scene, so the previews of a
 * run cost next to nothing.
 */
import { Array, Effect, Option } from "effect"
import { type Easel, makeGpu, type Recipe, type Sheet, type Stroke, whole } from "./Gpu.ts"
import { fields, type Figure, type FigureKind, type Layout, pack, type Vec4 } from "./Layout.ts"
import type { Page } from "./Plan.ts"
import type { Sampled } from "./Sampler.ts"
import { bottle } from "./shaders/bottle.ts"
import { balloon, cabin, figureVertex, lighthouse, sailboat } from "./shaders/figures.ts"
import { finish } from "./shaders/finish.ts"
import { carve, landVertex, relief, shape } from "./shaders/ground.ts"
import { land } from "./shaders/land.ts"
import { pageVertex, sky } from "./shaders/sky.ts"
import { forest, forestVertex, growthVertex, nearVertex, treeSheet } from "./shaders/trees.ts"
import { water, waterVertex } from "./shaders/water.ts"
import { beams, weather } from "./shaders/weather.ts"

const plants = ["heights", "relief", "sheet"]
const recipes = {
  sheet: { vertex: pageVertex, fragment: treeSheet, textures: [] },
  shape: { vertex: pageVertex, fragment: shape, textures: [] },
  carve: { vertex: pageVertex, fragment: carve, textures: ["shape"] },
  relief: { vertex: pageVertex, fragment: relief, textures: ["heights"] },
  sky: { vertex: pageVertex, fragment: sky, textures: [] },
  land: { vertex: landVertex, fragment: land, textures: ["heights", "relief"] },
  water: { vertex: waterVertex, fragment: water, textures: ["heights", "reflection"] },
  forest: { vertex: forestVertex, fragment: forest, textures: plants },
  growth: { vertex: growthVertex, fragment: forest, textures: plants },
  near: { vertex: nearVertex, fragment: forest, textures: plants },
  lighthouse: { vertex: figureVertex, fragment: lighthouse, textures: [] },
  sailboat: { vertex: figureVertex, fragment: sailboat, textures: [] },
  cabin: { vertex: figureVertex, fragment: cabin, textures: [] },
  balloon: { vertex: figureVertex, fragment: balloon, textures: [] },
  bottle: { vertex: figureVertex, fragment: bottle, textures: ["backdrop", "within"] },
  beams: { vertex: pageVertex, fragment: beams, textures: [] },
  weather: { vertex: pageVertex, fragment: weather, textures: [] },
  finish: { vertex: pageVertex, fragment: finish, textures: ["scene"] }
} satisfies Record<string, Recipe>
type Pass = keyof typeof recipes

/** The card that each figure is drawn on, in its heights: left, bottom, right and top. */
const cards: { readonly [Kind in FigureKind]: Vec4 } = {
  lighthouse: [-0.32, -0.02, 0.32, 1.02],
  sailboat: [-0.5, -0.06, 0.5, 1.04],
  cabin: [-0.75, -0.1, 1.05, 2],
  balloon: [-0.38, -0.02, 0.38, 1.02],
  bottle: [-0.4, -0.06, 0.4, 1]
}

const mapSize = { width: 1024, height: 768 }
const waterGrid = { across: 220, away: 180 }

/** How finely the land is drawn: a triangle covers about two pixels. */
const landGrid = ({ height, width }: Easel) => ({
  across: Math.round(Math.min(900, Math.max(200, width * 0.62))),
  away: Math.round(Math.min(460, Math.max(180, height * 0.44)))
})

/** The largest scene. A larger picture is made from one of this size. */
const largest = 2048

/** Where one scene is painted, and the numbers of its layout, the right way up and upside down. */
interface Room {
  readonly main: Easel
  readonly scene: Sheet
  readonly mirrorMain: Easel
  readonly mirror: Sheet
  readonly blocks: readonly [upright: WebGLBuffer, mirrored: WebGLBuffer]
}

export interface Picture {
  /** The same for pictures that have the same layout and size. */
  readonly key: string
  /** Composes it, for a page of the size that it is painted at. */
  readonly layout: (page: Page) => Layout
  readonly width: number
  readonly height: number
  readonly sampled: Sampled
}

const isWet = (layout: Layout) => layout.waves[1] > 0
const hasWeather = ({ birds, weather: [rain, , snow] }: Layout) => rain > 0 || snow > 0 || birds[2] > 0

/** The passes that a layout needs. */
const passesOf = (layout: Layout): ReadonlyArray<Pass> => [
  ...(["sheet", "shape", "carve", "relief", "sky", "land", "finish"] as const),
  ...(isWet(layout) ? (["water"] as const) : []),
  ...(layout.trees[0] > -5 ? (["forest"] as const) : []),
  ...(layout.growth[0] > -5 ? (["growth"] as const) : []),
  ...(layout.nearTrees.length > 0 ? (["near"] as const) : []),
  ...(layout.lantern[3] > 0 ? (["beams"] as const) : []),
  ...(hasWeather(layout) ? (["weather"] as const) : []),
  ...Array.map(layout.figures, ({ kind }) => kind),
  ...(layout.within ? passesOf(layout.within.layout) : [])
]

export const makeStudio = Effect.fnUntraced(function* (canvas: OffscreenCanvas) {
  const { copy, discardEasel, discardSheet, easel, gl, into, ready, sheet, use, work } = yield* makeGpu(canvas, recipes)

  const shapes = sheet(mapSize.width, mapSize.height, "floats")
  const heights = sheet(mapSize.width, mapSize.height, "floats")
  const reliefs = sheet(mapSize.width, mapSize.height, "floats")
  const trees = sheet(2048, 1024, "bytes", 8)

  const under = (block: WebGLBuffer) => gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, block)
  const load = (block: WebGLBuffer, layout: Layout) => {
    under(block)
    gl.bufferData(gl.UNIFORM_BUFFER, pack(layout), gl.DYNAMIC_DRAW)
  }

  /** Whether what is drawn is hidden by what is nearer, and whether it covers what is behind it wholly. */
  const how = (hidden: boolean, solid: boolean) => {
    if (hidden) gl.enable(gl.DEPTH_TEST)
    else gl.disable(gl.DEPTH_TEST)
    gl.depthFunc(gl.LEQUAL)
    gl.depthMask(solid)
    if (solid) gl.disable(gl.BLEND)
    else gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
  }

  /** Covers a target with a pass that is under way, from one share of its height to another. */
  const cover = ({ height, width }: { readonly width: number; readonly height: number }, from: number, to: number) => {
    const low = Math.round(from * height)
    gl.enable(gl.SCISSOR_TEST)
    gl.scissor(0, low, width, Math.round(to * height) - low)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    gl.disable(gl.SCISSOR_TEST)
  }

  // ---- The passes of a scene, in their order.

  /** A map of the land, made from the one before it. */
  const map = (room: Room, pass: "shape" | "carve" | "relief", cost: number, to: Sheet, from?: Sheet): Stroke => ({
    cost,
    draw: (start, end) => {
      under(room.blocks[0])
      into(to)
      how(false, true)
      if (from) use(pass, from.texture)
      else use(pass)
      cover(to, start, end)
    }
  })

  /** Sky and land, on an easel: what is behind the water, or upside down in it. */
  const world = (target: Easel, block: WebGLBuffer, size: number): ReadonlyArray<Stroke> => [
    {
      cost: 6 * size,
      draw: (from, to) => {
        under(block)
        into(target)
        how(false, true)
        if (from === 0) gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
        use("sky")
        cover(target, from, to)
      }
    },
    {
      cost: 3 + 3 * size,
      draw: (from, to) => {
        under(block)
        into(target)
        how(true, true)
        const uniform = use("land", heights.texture, reliefs.texture)
        strips(uniform, landGrid(target), from, to)
      }
    }
  ]

  const strips = (
    uniform: ReturnType<typeof use>,
    { across, away }: { readonly across: number; readonly away: number },
    from: number,
    to: number
  ) => {
    const first = Math.round(from * away)
    gl.uniform2f(uniform("grid"), across, away)
    gl.uniform1f(uniform("first"), first)
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 2 * (across + 1), Math.round(to * away) - first)
  }

  const figureOn = (
    target: Easel,
    block: WebGLBuffer,
    figure: Figure,
    glass?: { readonly backdrop: Sheet; readonly within: Sheet; readonly window: Vec4 }
  ): Stroke =>
    whole(0.6, () => {
      if (glass) copy(target, glass.backdrop, true)
      under(block)
      into(target)
      how(true, false)
      const uniform = glass ? use(figure.kind, glass.backdrop.texture, glass.within.texture) : use(figure.kind)
      const [left, bottom, right, top] = cards[figure.kind]
      // A cabin that faces the other way has its longer side there.
      const [a, b] = figure.kind === "cabin" && figure.manner[0] < 0 ? [-right, -left] : [left, right]
      if (glass) gl.uniform4f(uniform("window"), ...glass.window)
      gl.uniform4f(uniform("stand"), ...figure.stand)
      gl.uniform4f(uniform("manner"), ...figure.manner)
      gl.uniform4f(uniform("card"), a, bottom, b, top)
      gl.uniform3fv(uniform("inks"), Array.flatten(figure.inks))
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    })

  /** Trees, undergrowth and figures, from the farthest to the nearest, since what is thin has to be drawn over what is behind it. */
  const growing = (
    target: Easel,
    block: WebGLBuffer,
    layout: Layout,
    glass?: Parameters<typeof figureOn>[3]
  ): ReadonlyArray<Stroke> => {
    const [nearest, , span] = layout.depths
    const rowsOf = (pass: "forest" | "growth", across: number, away: number, reach: number) => {
      const rowAt = (z: number) =>
        Math.min(away, Math.max(0, Math.round((1 - Math.log(z / nearest) / span / reach) * away)))
      return (from: number, to: number): Stroke => {
        const first = rowAt(from),
          count = rowAt(to) - rowAt(from)
        return {
          cost: (count * across) / 9000,
          draw: (start, end) => {
            const low = Math.round(start * count),
              high = Math.round(end * count)
            if (high <= low) return
            under(block)
            into(target)
            how(true, false)
            const uniform = use(pass, heights.texture, reliefs.texture, trees.texture)
            gl.uniform2f(uniform("grid"), across, away)
            gl.uniform1i(uniform("first"), (first + low) * across)
            gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, across * (high - low))
          }
        }
      }
    }
    const columns = Math.round(layout.trees[2])
    const rows = [
      ...(layout.trees[0] > -5 ? [rowsOf("forest", columns, Math.round(columns * 0.9), 1)] : []),
      ...(layout.growth[0] > -5
        ? [
            rowsOf(
              "growth",
              Math.round(120 * Math.max(1, layout.frame[0] * 2)),
              62,
              Math.log(layout.growth[3] / nearest) / span
            )
          ]
        : [])
    ]
    const farthest = layout.depths[1]
    const standOf = (i: number) =>
      Option.match(Array.get(layout.figures, i), { onNone: () => nearest, onSome: ({ stand }) => stand[2] })
    return [
      ...Array.flatMap(layout.figures, (figure, i) => [
        ...Array.map(rows, (between) => between(i === 0 ? farthest : standOf(i - 1), standOf(i))),
        figureOn(target, block, figure, figure.kind === "bottle" ? glass : undefined),
        ...(figure.kind === "lighthouse" && layout.lantern[3] > 0 ? [veil(target, block, "beams", 1.5)] : [])
      ]),
      ...Array.map(rows, (between) =>
        between(layout.figures.length === 0 ? farthest : standOf(layout.figures.length - 1), nearest)
      ),
      ...(layout.nearTrees.length > 0
        ? [
            whole(0.4, () => {
              under(block)
              into(target)
              how(true, false)
              use("near", heights.texture, reliefs.texture, trees.texture)
              gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, layout.nearTrees.length)
            })
          ]
        : [])
    ]
  }

  /** Something in the air before all that has been drawn. */
  const veil = (target: Easel, block: WebGLBuffer, pass: "beams" | "weather", cost: number): Stroke => ({
    cost: (cost * target.width * target.height) / 2 ** 20,
    draw: (from, to) => {
      under(block)
      into(target)
      how(false, false)
      use(pass)
      cover(target, from, to)
    }
  })

  const paintIn = (room: Room, layout: Layout, within?: Sheet): ReadonlyArray<Stroke> => {
    const { blocks, main, mirror, mirrorMain, scene } = room
    const [upright, upsideDown] = blocks
    const size = (main.width * main.height) / 2 ** 20
    const [half, top, pixel, grain] = layout.frame
    const [eye, focal, horizon] = layout.camera
    // What the water mirrors is far enough away for plants and the bottle not to be missed.
    const mirrored: Layout = {
      ...layout,
      frame: [half, top, pixel * 2, grain],
      camera: [eye, focal, horizon, 1],
      figures: Array.filter(layout.figures, ({ kind }) => kind !== "bottle"),
      nearTrees: [],
      growth: [-9, 0, 0, 1]
    }
    const glass = within && layout.within ? { backdrop: scene, within, window: layout.within.window } : undefined
    return [
      whole(0.1, () => {
        load(upright, layout)
        load(upsideDown, mirrored)
      }),
      map(room, "shape", 3, shapes),
      map(room, "carve", 2, heights, shapes),
      map(room, "relief", 2, reliefs, heights),
      ...(isWet(layout)
        ? [
            ...world(mirrorMain, upsideDown, size / 4),
            ...growing(mirrorMain, upsideDown, mirrored),
            whole(0.2 * size, () => copy(mirrorMain, mirror, false))
          ]
        : []),
      ...world(main, upright, size),
      ...(isWet(layout)
        ? [
            {
              cost: 0.5 + 3 * size,
              draw: (from: number, to: number) => {
                under(upright)
                into(main)
                how(true, true)
                strips(use("water", heights.texture, mirror.texture), waterGrid, from, to)
              }
            }
          ]
        : []),
      ...growing(main, upright, layout, glass),
      ...(hasWeather(layout) ? [veil(main, upright, "weather", 2)] : []),
      whole(0.6 * size, () => copy(main, scene, true))
    ]
  }

  // ---- Rooms.

  const makeRoom = (width: number, height: number): Room => ({
    main: easel(width, height),
    scene: sheet(width, height, "bytes", Math.floor(Math.log2(Math.max(width, height))) + 1),
    mirrorMain: easel(Math.ceil(width / 2), Math.ceil(height / 2)),
    mirror: sheet(Math.ceil(width / 2), Math.ceil(height / 2), "bytes"),
    blocks: [gl.createBuffer(), gl.createBuffer()]
  })
  const discardRoom = ({ blocks, main, mirror, mirrorMain, scene }: Room) => {
    discardEasel(main)
    discardEasel(mirrorMain)
    discardSheet(scene)
    discardSheet(mirror)
    Array.forEach(blocks, (block) => gl.deleteBuffer(block))
  }

  /** The room of a size: one that is there, or a new one in place of the one that was used the longest ago. */
  const roomFor = (width: number, height: number) => {
    const same = Array.findFirst(hung, ({ room }) => room.main.width === width && room.main.height === height)
    if (Option.isSome(same)) return same.value.room
    const last = Array.get(hung, 1)
    if (Option.isSome(last)) discardRoom(last.value.room)
    return makeRoom(width, height)
  }

  /** Two rooms at most, the one used last first, each with the picture that is in it once all of it is painted. */
  let hung: ReadonlyArray<{ readonly room: Room; readonly key?: string }> = []
  let inner: Room | undefined

  // The sheet of trees is the same for every layout, but WebGL draws nothing without one.
  under(gl.createBuffer())
  gl.bufferData(gl.UNIFORM_BUFFER, 4 * Array.reduce(fields, 0, (sum, [, count]) => sum + 4 * count), gl.STATIC_DRAW)
  yield* ready(["sheet"])
  yield* work([
    {
      cost: 12,
      draw: (from, to) => {
        how(false, true)
        into(trees)
        use("sheet")
        cover(trees, from, to)
        if (to < 1) return
        gl.bindTexture(gl.TEXTURE_2D, trees.texture)
        gl.generateMipmap(gl.TEXTURE_2D)
      }
    }
  ])

  /** Has the scene of a picture painted, if it isn't. */
  const prepare = Effect.fnUntraced(function* ({ height, key, layout: compose, width }: Picture) {
    const found = Array.findFirst(hung, (each) => each.key === key)
    if (Option.isSome(found)) {
      hung = [found.value, ...Array.filter(hung, (each) => each.key !== key)]
      return found.value.room
    }
    const share = Math.min(1, largest / Math.max(width, height))
    const page = { width: Math.max(1, Math.round(width * share)), height: Math.max(1, Math.round(height * share)) }
    const layout = compose(page)
    yield* ready(Array.dedupe(passesOf(layout)))
    const room = roomFor(page.width, page.height)
    // It hangs before it is painted, so that nothing is lost or used after its end when someone stops the painting.
    const others = Array.take(
      Array.filter(hung, (each) => each.room !== room),
      1
    )
    hung = [{ room }, ...others]
    if (layout.within) {
      const { layout: content } = layout.within
      const tall = Math.round(Math.min(900, Math.max(room.main.width, room.main.height) * 0.8))
      const wide = Math.round((tall * content.frame[0] * 2) / content.frame[1])
      if (inner && (inner.main.width !== wide || inner.main.height !== tall)) {
        discardRoom(inner)
        inner = undefined
      }
      inner ??= makeRoom(wide, tall)
      const [half, top] = content.frame
      yield* work(paintIn(inner, { ...content, frame: [half, top, 1 / Math.min(wide, tall), layout.frame[3]] }))
    }
    yield* work(paintIn(room, layout, inner?.scene))
    hung = [{ room, key }, ...others]
    return room
  })

  /** Puts a picture on the canvas, from the scene that was prepared for it. */
  const develop = (room: Room, { height, sampled, width }: Picture) => {
    if (canvas.width !== width) canvas.width = width
    if (canvas.height !== height) canvas.height = height
    // A browser gives less than was asked for when that is too much (Chrome, from some 33 million pixels).
    const given = { width: gl.drawingBufferWidth, height: gl.drawingBufferHeight }
    under(room.blocks[0])
    how(false, true)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.viewport(0, 0, given.width, given.height)
    const uniform = use("finish", room.scene.texture)
    gl.uniform4f(uniform("run"), ...sampled.run)
    gl.uniform4f(uniform("guide"), ...sampled.guide)
    gl.uniform2f(uniform("latent"), ...sampled.latent)
    cover(given, 0, 1)
  }

  return { prepare, develop, isLost: () => gl.isContextLost() }
})
