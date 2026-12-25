/** What a plan makes of the land: its shape, its water, what grows on it, and the inks of all that. */
import { Array } from "effect"
import { adjust, colors, hex, type Ink, mix, under } from "./Inks.ts"
import { type Block, nearCount, type Vec4 } from "./Layout.ts"
import { at, clamp, focal, type Plan, vec } from "./Plan.ts"

const nothing: Vec4 = [0, 0, 0, 0]

/** A thing's ink where the light falls on it, and where only the sky's does. */
export const inLight = ({ mood }: Plan, ink: Ink, share = 0.22): Ink => under(ink, mood.key, 1.2, share)
export const inShade = ({ mood }: Plan, ink: Ink, share = 0.34): Ink => under(ink, mood.shade, 2.1, share)

const between = (light: Ink, shade: Ink, share: number): Ink => adjust(mix(light, shade, share), 1, 1.15)

/** Which trees grow, as the first of their kinds on the sheet and how many there are, and their ink. */
const treesOf = ({ colorOf, d, has, land, water }: Plan) => {
  const flowering = colorOf("blossom")
  if (has("blossom")) return { kinds: [4, 2], ink: flowering ? colors[flowering].ink : hex("#f09ab8") } as const
  if (land === "desert" && water === "none" && !has("palms")) return { kinds: [6, 1], ink: hex("#5c8a5a") } as const
  if (has("palms") || water === "beach" || water === "island" || land === "desert") {
    return { kinds: [7, 1], ink: hex("#4f8a52") } as const
  }
  if (land === "snow") return { kinds: [0, 4], ink: hex("#4d6f63") } as const
  if (has("autumn") || d.chance("autumn", 0.1)) return { kinds: [4, 2], ink: hex("#c97a34") } as const
  if (land === "meadow" && d.chance("broad trees", 0.45)) return { kinds: [4, 2], ink: hex("#5b8a48") } as const
  return { kinds: [0, 4], ink: hex("#4a7a4c") } as const
}

const soilOf = ({ land, water }: Plan): Ink =>
  land === "snow"
    ? hex("#f2f4f6")
    : land === "desert"
      ? hex("#ecb673")
      : water === "beach" || water === "island"
        ? hex("#efd7a4")
        : water === "sea"
          ? hex("#9a9468")
          : hex("#86a552")

const inksOf = (plan: Plan) => {
  const { d, hour, land, mood, water } = plan
  const snowy = land === "snow"
  const rock = hex(land === "desert" ? "#cb7a4d" : "#b3a292")
  const rocks = [inLight(plan, rock), inShade(plan, rock)] as const
  const soil = soilOf(plan)
  const soils = [inLight(plan, soil), inShade(plan, soil)] as const
  const { ink: leaf } = treesOf(plan)
  const leafLight = under(leaf, mood.key, hour === "night" ? 0.75 : 1.05, 0.12)
  const petal = plan.colorOf("flowers")
  return {
    rockLight: vec(rocks[0]),
    rockMid: vec(between(rocks[0], rocks[1], 0.52)),
    rockShade: vec(rocks[1]),
    soilLight: vec(soils[0]),
    soilMid: vec(between(soils[0], soils[1], 0.45)),
    soilShade: vec(soils[1]),
    snowLight: vec(inLight(plan, hex("#ffffff"), 0.1), snowy ? 1 : 0),
    // Above this share of a mountain there is snow.
    snowShade: vec(
      inShade(plan, hex("#ffffff"), 0.4),
      snowy ? 0 : land === "desert" || water === "beach" || water === "island" ? 9 : d.between("snow line", 0.36, 0.62)
    ),
    leafLight: vec(leafLight),
    leafMid: vec(mix(leafLight, under(leaf, mood.shade, 1.5, 0.4), 0.6)),
    leafShade: vec(adjust(under(leaf, mood.shade, 1.5, 0.45), 0.78, 1.1), snowy ? 1 : 0),
    waterLight: vec(mix(mood.sky[2], mood.sky[1], 0.4)),
    waterDeep: vec(mix(mood.shade, mood.sky[0], 0.5)),
    petal: vec(
      inLight(
        plan,
        petal
          ? colors[petal].ink
          : d.pick("petal", [hex("#ffffff"), hex("#f2c43a"), hex("#e8584a"), hex("#b77be0"), hex("#f2c43a")]),
        0.06
      ),
      plan.has("flowers") ? 1 : 0
    )
  } satisfies Partial<Block>
}

type Peak = readonly [stand: Vec4, form: Vec4]

const mountainsOf = (plan: Plan): ReadonlyArray<Peak> => {
  const { across, bars, d, has, hero, land, room, setting, side, subjectX, water } = plan
  if (bars("mountains")) return []
  const wide = Math.max(across, 1)
  const peak = (name: string, x: number, z: number, tall: number, reach: number): Peak => {
    const p = d.of(name)
    return [
      [at(x, z), z, at(tall, z), at(reach, z)],
      [
        // An edge toward the viewer, so that one side is in the light and the other in the shade.
        p.between("turn", -0.38, 0.38),
        p.between("skew", -0.35, 0.35),
        p.between("power", 1.15, 1.45),
        at(z > 60 ? 0.75 : 0.5, z)
      ]
    ]
  }

  if (land === "desert" && !has("mountains")) {
    // Mesas: a large one across from the subject, and others that stand back.
    return Array.makeBy(5, (i): Peak => {
      const m = d.of(`mesa ${i}`)
      const x = i === 0 ? -subjectX * m.between("x", 0.7, 1.4) : ((i - 2.5) * 0.3 + m.between("x", -0.1, 0.1)) * wide
      const tall = room * (i === 0 ? m.between("tall", 0.26, 0.36) : m.between("tall", 0.08, 0.2))
      const [stand, form] = peak(
        `mesa ${i}`,
        x,
        i === 0 ? 34 : 44 + i * 7,
        tall,
        tall * m.between("wide", 0.8, 1.5) + 0.05
      )
      return [stand, [form[0], form[1], 6, form[3]]]
    })
  }

  const grand = has("mountains") ? 1.25 : hero && hero !== "cabin" ? 0.55 : water === "sea" ? 0.6 : 1
  const share =
    setting === "within"
      ? has("mountains")
        ? 1
        : 0.3
      : setting === "around" || water === "island"
        ? Math.min(grand, 0.72)
        : grand
  const crest = Math.min(room * 0.62, 0.5) * d.between("crest", 0.72, 1) * share
  const crestX = hero
    ? -side * across * d.between("peak x", 0.05, 0.3)
    : side * across * d.between("peak x", 0.08, 0.22)
  const range = Array.makeBy(6, (i) => {
    const m = d.of(`range ${i}`)
    const step = Math.ceil(i / 2) * (i % 2 === 0 ? 1 : -1)
    const tall = crest * (i === 0 ? 1 : m.between("fall", 0.42, 0.78) * (1 - 0.1 * Math.abs(step)))
    return peak(
      `range ${i}`,
      crestX + step * wide * 0.3 * m.between("gap", 0.85, 1.2),
      40 + Math.abs(step) * 2.5,
      tall,
      Math.max(tall, 0.12) * m.between("wide", 1.8, 2.4)
    )
  })
  const behind = Array.makeBy(3, (i) => {
    const m = d.of(`behind ${i}`)
    return peak(
      `behind ${i}`,
      (i - 1) * across * 0.42 + m.between("x", -0.1, 0.1),
      80,
      crest * m.between("tall", 0.45, 0.72),
      0.5 * wide
    )
  })
  const hills =
    water === "sea" || water === "beach" || water === "island" || land === "desert"
      ? []
      : Array.makeBy(5, (i): Peak => {
          const m = d.of(`hill ${i}`)
          const [stand, form] = peak(
            `hill ${i}`,
            (i - 2) * across * 0.27 + m.between("x", -0.08, 0.08),
            21 + 2 * (i % 3),
            m.between("tall", 0.05, 0.14),
            0.3 * wide
          )
          return [stand, [form[0], form[1], -1, form[3]]]
        })
  return [...range, ...behind, ...hills]
}

const groundOf = (plan: Plan) => {
  const { d, hero, horizon, land, setting, side, storm, subjectX, water } = plan
  const dry = water === "none"
  // Through a bottle one looks lower: the shore has to be farther away to be on the page.
  const nearShore =
    setting === "within"
      ? focal / (horizon - d.between("shore in the bottle", 0.14, 0.2))
      : d.between("near shore", 3.7, 5.2)
  const slant = side * d.between("slant", -0.2, 0.55)
  const roll = land === "desert" ? 0.1 : water === "river" ? 0.2 : land === "meadow" ? 0.55 : 0.32
  return {
    ground:
      water === "sea" || water === "island"
        ? [-0.7, 0.1, 0.2, 0]
        : [0.04, roll, 0.2, land === "valley" || land === "forest" ? 0.12 : 0.2],
    shore:
      water === "lake"
        ? [nearShore, d.between("far shore", 12, 22), 0.25, slant]
        : water === "beach"
          ? [nearShore, 900, 0.2, side * d.between("slant of the beach", 0.5, 0.95)]
          : nothing,
    river:
      water === "river"
        ? [
            d.between("river", 0.13, 0.19),
            d.between("sway", 0.2, 0.34),
            (hero ? -0.25 : 0.1) * subjectX,
            d.between("bends", 0, 6.28)
          ]
        : nothing,
    dunes:
      land === "desert"
        ? [
            d.between("dune", 1.1, 1.7) * (dry ? 1 : 0.4),
            d.between("dune size", 6, 9),
            side * d.between("dune turn", 0.3, 0.9),
            0
          ]
        : [0, 1, 0, 0],
    carve: [0.012, 0.17, 1.1, d.between("rugged", 0.14, 0.34)],
    // How high the waves are, how short, how much of the sky a wave facing you shows, and of the sun's road.
    waves: dry ? nothing : [storm ? 1.7 : water === "sea" || water === "beach" ? 0.8 : 0.45, 2.2, 0.25, 0.85]
  } satisfies Partial<Block>
}

const growthOf = (plan: Plan) => {
  const { across, bars, d, has, hero, horizon, land, setting, side, subjectX, top, water } = plan
  const { kinds } = treesOf(plan)
  const [first, count] = kinds
  const dense = land === "forest" || has("forest") || (has("blossom") && !hero)
  const islet = water === "island"
  const bare = water === "sea" || bars("forest") || (water === "beach" && !has("palms"))
  const sparse = land === "desert"
  const pine = first === 0
  // A bottle shows only the middle of its world, so the trees that were asked for come near there.
  const close = setting === "within" && (dense || has("palms") || has("blossom") || has("autumn"))
  // Trees at the edge of the page, close by, frame what is behind them.
  const framed =
    !bars("forest") &&
    water !== "sea" &&
    !islet &&
    setting === "open" &&
    (!sparse || !(water === "none")) &&
    (has("palms") || d.chance("frame", water === "beach" ? 0.75 : 0.6))
  const edge = hero ? -side : side * (d.chance("frame side", 0.5) ? 1 : -1)
  // So near that the ground before them is below the page.
  const z = clamp(1.3 / horizon, 2.3, 4.2)
  return {
    trees: [
      bare
        ? -9
        : islet
          ? 0.55
          : dense
            ? 0.7
            : sparse
              ? has("cactus") || has("palms")
                ? 0.35
                : 0
              : close && has("palms")
                ? 0.8
                : d.between("wood", -0.1, 0.3),
      islet ? 1.6 : sparse ? 0.8 : 0.95,
      110 * Math.max(1, Math.sqrt(across)),
      0.75
    ],
    treeline: [0.34, close ? 3.4 : sparse ? 4 : 5.5, hero === "cabin" ? 1.9 : 0, islet ? 0.055 : sparse ? 0.03 : 1],
    treeKind: [
      first,
      count,
      hero ? subjectX * 0.8 : -subjectX * 0.4,
      islet ? 0.001 : sparse || close ? 0.12 : across * (dense ? 0.2 : 0.33)
    ],
    nearTrees: framed
      ? Array.makeBy(Math.min(pine ? 4 : 2, nearCount), (i): Vec4 => {
          const t = d.of(`near ${i}`)
          return [
            edge *
              (across / 2 -
                i * t.between("gap", 0.05, 0.09) -
                t.between("in", pine ? -0.06 : -0.02, pine ? 0.02 : 0.06)),
            z * (1 - 0.03 * i),
            t.between("tall", 0.5, 0.86) * (1 - 0.14 * i) * Math.min(1.3, top) * (pine ? 1 : 1.15),
            -0.06 - 0.05 * i
          ]
        })
      : [],
    growth: [
      water === "sea" || (sparse && water === "none")
        ? -9
        : water === "beach" || islet || sparse
          ? -0.25
          : land === "snow"
            ? -0.35
            : 0.55,
      has("flowers") ? 0.75 : bars("flowers") ? -3 : land === "meadow" ? 0.3 : -0.1,
      0.17,
      9
    ]
  } satisfies Partial<Block>
}

export const landOf = (plan: Plan) => {
  const peaks = mountainsOf(plan)
  const salt = (name: string) => plan.d.between(name, 0, 400) + plan.small.between(name, 0, 0.12)
  return {
    salt: [salt("a"), salt("b"), salt("c"), salt("d")],
    ...inksOf(plan),
    ...groundOf(plan),
    ...growthOf(plan),
    peaks: Array.map(peaks, ([stand]) => stand),
    peakShapes: Array.map(peaks, ([, form]) => form)
  } satisfies Partial<Block>
}
