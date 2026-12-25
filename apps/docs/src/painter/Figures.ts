/** What a plan puts into the land: its subject, what goes with it, what they stand on, and the light they give. */
import { Array, Order } from "effect"
import { colors, hex, type Ink } from "./Inks.ts"
import { inLight, inShade } from "./Land.ts"
import type { Block, Figure, Layout, Vec4 } from "./Layout.ts"
import { at, clamp, eye, focal, type Hero, type Plan, several, vec } from "./Plan.ts"

const nothing: Vec4 = [0, 0, 0, 0]
const lampInk = hex("#ffd27a")

/** The paints that each comes in, when the prompt names no color, and its walls and woodwork. */
const looks: {
  readonly [Kind in Hero]: { readonly paints: Array.NonEmptyReadonlyArray<Ink>; readonly wall: Ink; readonly dark: Ink }
} = {
  lighthouse: {
    paints: [hex("#cf3b2f"), hex("#cf3b2f"), hex("#23466e"), hex("#2f2f36")],
    wall: hex("#f6efe0"),
    dark: hex("#5a5550")
  },
  sailboat: {
    paints: [hex("#f6ecd9"), hex("#f6ecd9"), hex("#cf4a32"), hex("#e0a030")],
    wall: hex("#f6efe0"),
    dark: hex("#6b4a36")
  },
  cabin: { paints: [hex("#8c3f33"), hex("#4c5c62"), hex("#39584e")], wall: hex("#a87449"), dark: hex("#5a5550") },
  balloon: {
    paints: [hex("#d9422f"), hex("#e58a25"), hex("#2a6f97"), hex("#c8375f")],
    wall: hex("#f6efe0"),
    dark: hex("#5a5550")
  }
}

/** Where a figure stands on the page: across, and how tall; and in the world: how high up and how far away. */
interface Spot {
  readonly x: number
  readonly tall: number
  readonly up: number
  readonly away: number
}

const placed = (plan: Plan, kind: Hero, spot: Spot, manner: Vec4, name: string = kind): Figure => {
  const { paints, wall, dark } = looks[kind]
  const own = plan.colorOf(kind)
  const paint = own ? colors[own].ink : plan.d.of(name).pick("paint", paints)
  return {
    kind,
    stand: [at(spot.x, spot.away), spot.up, spot.away, at(spot.tall, spot.away)],
    manner,
    inks: [
      inLight(plan, paint, 0.12),
      inShade(plan, paint, 0.2),
      inLight(plan, wall, 0.12),
      inShade(plan, wall, 0.3),
      inLight(plan, dark, 0.1),
      inShade(plan, dark, 0.4),
      lampInk,
      hex("#ffffff")
    ]
  }
}

const headland = 0.86

const lighthouseOf = (plan: Plan, lamps: number) => {
  const { across, d, dark, has, horizon, mood, room, side, storm, subjectX } = plan
  const away = 9.5
  const tall = Math.min(room * d.between("lighthouse", 0.66, 0.82), 0.95)
  const up = headland - 0.04
  const lampY = horizon + (focal * (up - eye)) / away + 0.806 * tall
  const both = has("cabin")
  const lit = dark || storm
  return {
    figures: [
      placed(plan, "lighthouse", { x: subjectX, tall, up, away }, [
        // Said to be red, it is red all over rather than here and there.
        plan.colorOf("lighthouse") ? d.pick("bands of its color", [3, 0, 3]) : d.pick("bands", [0, 0, 1, 2, 0]),
        -side * 0.13,
        both ? 1 : 0,
        lamps
      ])
    ],
    site: [at(subjectX + side * 0.04, away), away, headland, both ? 3.4 : 2.5],
    siteShape: [0.42, 0.34, side, 1],
    lantern: [subjectX, lampY, 0.046 * tall, lit ? 0.95 : 0],
    lanternInk: vec(hex("#fff0bd")),
    // The strong beam goes out over the open side, and what is behind the lamp sends a weaker one the other way.
    beams: [
      side > 0 ? Math.PI - d.between("beam", -0.16, 0.16) : d.between("beam", -0.16, 0.16),
      0.105,
      across * (mood.sky[1][2] < 0.35 ? 1.2 : 0.9),
      0.55
    ]
  } satisfies Partial<Block> & { readonly figures: ReadonlyArray<Figure> }
}

const cabinOf = (plan: Plan, lamps: number) => {
  const { d, hero, room, side, subjectX, water } = plan
  const lead = hero === "cabin"
  const beside = plan.has("lighthouse")
  const away = beside ? 9.2 : 9
  const ground = beside ? headland : water === "lake" || water === "river" ? 0.26 : 0.34
  const x = lead ? subjectX : beside ? subjectX + side * 0.19 : -subjectX
  const tall = Math.min(0.26, room * 0.42) * d.between("cabin", 0.85, 1.1) * (lead ? 1 : 0.62)
  const figure = placed(plan, "cabin", { x, tall, up: ground - 0.02, away }, [side, 0, 1, Math.max(lamps, 0.5)])
  if (beside) return { figures: [figure] }
  return {
    figures: [figure],
    site: [at(x, away), away, ground, 2],
    siteShape: [0.45, 0.1, 0, 0],
    // Its windows light the ground before it.
    spill: [at(x - side * 0.02, away), ground + at(tall * 0.24, away), away - 0.62, at(tall * 1.05, away)],
    spillInk: vec(hex("#ffb14e"), lamps > 0.9 ? 0.95 : lamps > 0.5 ? 0.45 : 0)
  } satisfies Partial<Block> & { readonly figures: ReadonlyArray<Figure> }
}

const sailboatsOf = (plan: Plan, lamps: number): ReadonlyArray<Figure> => {
  const { across, d, hero, isMany, room, side, storm, subjectX } = plan
  const lead = hero === "sailboat"
  const tall = Math.min(room * d.between("boat", 0.5, 0.66), 0.62)
  const manner: Vec4 = [-side, storm ? 0.12 : 0.02, 0, lamps]
  const first = lead
    ? placed(plan, "sailboat", { x: subjectX, tall, up: -0.03, away: 6.5 }, manner)
    : placed(plan, "sailboat", { x: -subjectX * 1.1, tall: tall * 0.4, up: -0.03, away: 13 }, manner)
  if (!isMany("sailboat")) return [first]
  return [
    first,
    ...Array.makeBy(3, (i) => {
      const b = d.of(`boat ${i}`)
      const away = 12 + i * 6 + b.between("away", -1, 1)
      const x = clamp(-subjectX * (0.2 + 0.8 * i) + b.between("x", -0.08, 0.08), -across * 0.42, across * 0.42)
      return placed(plan, "sailboat", { x, tall: (tall * 5.4) / away, up: -0.03, away }, manner, `boat ${i}`)
    })
  ]
}

const balloonsOf = (plan: Plan, lamps: number): ReadonlyArray<Figure> => {
  const { across, d, hero, horizon, isMany, room, subjectX } = plan
  const lead = hero === "balloon"
  const tall = Math.min(room * d.between("balloon", 0.42, 0.56), 0.5)
  const balloon = (name: string, x: number, y: number, size: number, away: number) => {
    const b = d.of(name)
    return placed(
      plan,
      "balloon",
      { x, tall: size, up: eye + ((y - horizon) * away) / focal, away },
      [b.pick("gores", [0, 1, 2, 3]), b.between("spin", 0, 6), 0, lamps],
      name
    )
  }
  const first = balloon(
    "balloon",
    lead ? subjectX : -subjectX,
    horizon + room * (lead ? 0.34 : 0.48),
    tall * (lead ? 1 : 0.5),
    16
  )
  // Others drift behind it, smaller the farther they are.
  const others = isMany("balloon") ? 5 : lead ? Math.floor(d.between("other balloons", 0, 3.6)) : 0
  return [
    first,
    ...several(others, (i) => {
      const b = d.of(`balloon ${i}`)
      const size = tall * b.between("size", 0.16, 0.4)
      const x = -Math.sign(subjectX) * across * (b.between("x", -0.08, 0.1) + 0.12 * i) + subjectX * 0.1
      return balloon(
        `balloon ${i}`,
        clamp(x, -across * 0.44, across * 0.44),
        horizon + room * b.between("y", 0.16, 0.72),
        size,
        17 + 40 * (1 - size / tall)
      )
    })
  ]
}

type Placed = Pick<Layout, "figures" | "site" | "siteShape" | "spill" | "spillInk" | "lantern" | "lanternInk" | "beams">

/** Everything that stands in the land, from the farthest to the nearest. */
export const figuresOf = (plan: Plan): Placed => {
  const { dark, has, hour, storm } = plan
  const lamps = dark || storm ? 1 : hour === "sunset" || has("fog") ? 0.6 : 0.12
  const cabin = has("cabin") ? cabinOf(plan, lamps) : { figures: [] }
  const lighthouse = has("lighthouse") ? lighthouseOf(plan, lamps) : { figures: [] }
  const figures = [
    ...lighthouse.figures,
    ...cabin.figures,
    ...(has("sailboat") ? sailboatsOf(plan, lamps) : []),
    ...(has("balloon") ? balloonsOf(plan, lamps) : [])
  ]
  return {
    site: plan.water === "island" ? [at(plan.subjectX, 8), 8, 0.3, 2.9] : [0, 1, 0, 0],
    siteShape: [0.3, 0.3, 0, 0.2],
    spill: [0, 0, 1, 1],
    spillInk: nothing,
    lantern: nothing,
    lanternInk: nothing,
    beams: nothing,
    ...cabin,
    ...lighthouse,
    figures: Array.sort(
      figures,
      Order.mapInput(Order.flip(Order.Number), (figure: Figure) => figure.stand[2])
    )
  }
}
