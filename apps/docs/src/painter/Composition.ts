/** Where everything goes: a scene and a seed become a layout for a page of any shape. */
import { Array, Result } from "effect"
import { dice } from "./Dice.ts"
import { figuresOf } from "./Figures.ts"
import { adjust, hex, type Ink, mix } from "./Inks.ts"
import { landOf } from "./Land.ts"
import type { Layout, Vec4 } from "./Layout.ts"
import { at, clamp, eye, far, focal, near, type Page, planOf, type Setting, vec } from "./Plan.ts"
import { skyOf } from "./Sky.ts"
import type { Said, Scene, Word } from "./Words.ts"

/** The subjects that go into a bottle, wherever the prompt puts them, since the bottle is the picture's own subject. */
const kept: ReadonlyArray<Word> = ["lighthouse", "sailboat", "cabin", "balloon"]
/** The skies that do as long as the prompt puts nothing else there. */
const glowing: ReadonlyArray<Word> = ["galaxy", "aurora", "planet", "moon", "crescent", "storm", "lightning"]

/** What of a scene is in its bottle, and what is around it. */
const parted = (words: ReadonlyArray<Said>): readonly [inside: ReadonlyArray<Said>, around: ReadonlyArray<Said>] => {
  const told = Array.some(words, ({ within }) => within === true)
  return Array.partition(
    Array.filter(words, ({ word }) => word !== "bottle"),
    (said) =>
      said.within === true || Array.contains(kept, said.word) || (!told && Array.contains(glowing, said.word))
        ? Result.succeed(said)
        : Result.fail(said)
  )
}

const inkOf = ([red, green, blue]: Vec4): Ink => [red, green, blue]

/** How dark a landscape is, for what light in it shows. */
const dim = ({ skyLow: [red, green, blue] }: Layout) => clamp(1.25 - (red + green + blue) * 0.36, 0.3, 0.95)

/**
 * What of a scene comes through when the picture is hardly guided by it: the
 * subject does, but what is around it and the colors may not.
 */
const heard = (scene: Scene, seed: number, faith: number): Scene => {
  const d = dice(seed).of("heard")
  const comes = (name: string) => d.roll(name) < 0.4 + 0.6 * faith
  return {
    ...scene,
    words: Array.map(
      Array.filter(scene.words, ({ word }, i) => i === 0 || comes(word)),
      (said) => (comes(`the color of the ${said.word}`) ? said : { ...said, color: undefined })
    ),
    colors: Array.filter(scene.colors, (color) => comes(color))
  }
}

/** How strong the speckle is: less in a small picture, where a dot of it covers more. */
const grainOf = ({ height, width }: Page) => clamp(Math.min(width, height) / 900, 0.35, 1)

const landscape = (scene: Scene, seed: number, page: Page, setting: Setting, faith: number): Layout => {
  const plan = planOf(scene, seed, page, setting, faith)
  const { across, horizon, top } = plan
  return {
    frame: [across / 2, top, 1 / Math.min(page.width, page.height), grainOf(page)],
    camera: [eye, focal, horizon, 0],
    depths: [near, far, Math.log(far / near), (across / 2) * 1.3],
    ...skyOf(plan),
    ...landOf(plan),
    ...figuresOf(plan)
  }
}

/** The three shapes of the bottle, by what of its picture each shows: left, bottom, right and top, in the bottle's height. */
const windows: Array.NonEmptyReadonlyArray<readonly [shape: number, window: Vec4]> = [
  [0, [-0.31, -0.05, 0.31, 0.88]],
  [1, [-0.36, -0.05, 0.36, 0.86]],
  [0, [-0.31, -0.05, 0.31, 0.88]],
  [2, [-0.25, -0.05, 0.25, 0.9]]
]

const bottled = (scene: Scene, seed: number, page: Page, faith: number): Layout => {
  const d = dice(seed).of("bottle")
  const [shape, window] = d.pick("shape", windows)
  const [inside, around] = parted(scene.words)
  // The bottle's own color, or its galaxy's, is that of the whole world in it.
  const dyes = Array.flatMap(scene.words, ({ color, word }) =>
    color && (word === "bottle" || word === "galaxy" || word === "aurora") ? [color] : []
  )
  const inner = landscape(
    {
      ...scene,
      words: Array.isReadonlyArrayNonEmpty(inside) ? inside : [{ word: "galaxy" }],
      colors: Array.isReadonlyArrayNonEmpty(dyes) ? dyes : scene.colors
    },
    seed + 1,
    { width: (window[2] - window[0]) * 1000, height: (window[3] - window[1]) * 1000 },
    "within",
    faith
  )
  const outer = landscape({ ...scene, words: around }, seed, page, "around", faith)

  const across = outer.frame[0] * 2
  const top = outer.frame[1]
  const tall = Math.min(top * d.between("tall", 0.68, 0.76), 1.18, across * 1.5)
  const foot = Math.max(0.075, (top - tall) * d.between("foot", 0.36, 0.5))
  const x =
    across > 1.25 ? (d.chance("side", 0.5) ? 1 : -1) * across * d.between("x", 0.08, 0.15) : d.between("x", -0.05, 0.05)
  // Near enough for the ground under it to be above the water.
  const away = Math.min(3.3, (0.84 * focal) / (outer.camera[2] - foot))
  const ground = eye + ((foot - outer.camera[2]) * away) / focal
  const glow = inner.heavens[1] > 0 ? mix(inkOf(inner.galaxyGlow), inkOf(inner.galaxyEdge), 0.35) : inkOf(inner.skyRim)
  const cork = hex("#c89a66")
  return {
    ...outer,
    within: { layout: inner, window },
    nearTrees: [],
    figures: [
      {
        kind: "bottle",
        stand: [at(x, away), ground, away, at(tall, away)],
        manner: [shape, 0, 0, 1],
        inks: [
          hex("#ffffff"),
          hex("#ffffff"),
          hex("#ffffff"),
          hex("#888888"),
          mix(cork, inkOf(outer.soilLight), 0.12),
          mix(adjust(cork, 0.52, 1), inkOf(outer.soilShade), 0.35),
          hex("#ffffff"),
          hex("#ffffff")
        ]
      }
    ],
    // We stand on the same rise as the bottle.
    site: [at(x, away), away - 0.75, ground, 2.3],
    siteShape: [0.5, 0.2, 0, 0.3],
    treeline: [outer.treeline[0], 7.5, 0, outer.treeline[3]],
    treeKind: [outer.treeKind[0], outer.treeKind[1], x, across * 0.42],
    growth: [Math.min(outer.growth[0], 0.4), Math.max(outer.growth[1], 0.1), 0.13, 9],
    spill: [at(x, away), ground + at(tall * 0.16, away), away - 0.25, at(0.6, away)],
    spillInk: vec(adjust(glow, 1, 1.35), Math.min(1, dim(outer) * 1.35))
  }
}

/** Composes a scene. `faith` is how closely the picture keeps to it, from 0 to 1. */
export const compose = (scene: Scene, seed: number, page: Page, faith = 1): Layout => {
  const said = faith < 1 ? heard(scene, seed, faith) : scene
  return Array.some(said.words, ({ word }) => word === "bottle")
    ? bottled(said, seed, page, faith)
    : landscape(said, seed, page, "open", faith)
}
