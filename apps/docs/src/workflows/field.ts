/**
 * Where every recipe is on the canvas. All places are shares of its width and
 * height, so that the page can be written before anyone knows how large it is.
 */
import { Array, HashSet, Number, Option, Order, pipe, Record, String } from "effect"
import type { Recipe, Task } from "../data/Collection.ts"
import { type Fit, fitOf, type Gpu } from "../data/Gpus.ts"
import type { Card } from "../data/Opened.ts"
import { type Make, nameOf, tasks } from "../data/Tasks.ts"
import { marks, short } from "../data/Time.ts"

/** What the canvas is ordered by. */
export type By = "time" | "likeness" | "date"

export interface Timed {
  readonly recipe: Recipe
  readonly fit: Fit
  /** It is one that someone opened here. */
  readonly card?: Card
}

/** A picture on the canvas. `x` goes right and `y` goes up. */
export interface Spot extends Timed {
  readonly x: number
  readonly y: number
  /** The longer side, in pixels on a canvas of the usual size. */
  readonly size: number
  /** Nothing is both quicker and used more often. */
  readonly best: boolean
}

/** A workflow of someone's own at its time. */
export interface Pin extends Timed {
  readonly card: Card
  readonly x: number
}

export interface Mark {
  readonly at: number
  readonly label: string
}

export interface Lane {
  readonly task: Task
  readonly name: string
  /** Its middle and its height. */
  readonly y: number
  readonly height: number
}

export interface Field {
  readonly spots: ReadonlyArray<Spot>
  /** Those that this GPU has no room for. */
  readonly out: ReadonlyArray<Timed>
  /** Your own, under the ruler: they have a time, and nobody else has used them. */
  readonly pins: ReadonlyArray<Pin>
  readonly marks: ReadonlyArray<Mark>
  /** How often those at a height were used, from the bottom to the top. */
  readonly uses: ReadonlyArray<Mark>
  readonly lanes: ReadonlyArray<Lane>
  /** A line through the recipes that nothing beats, in the canvas's shares. */
  readonly front: ReadonlyArray<readonly [x: number, y: number]>
  /** From each recipe to those that are most like it. */
  readonly kin: ReadonlyArray<readonly [from: Spot, to: Spot]>
  /** The name of a model over the recipes around it. */
  readonly names: ReadonlyArray<{ readonly name: string; readonly x: number; readonly y: number }>
}

/** The canvas that the sizes are meant for. */
const usual = { width: 920, height: 600 }

export interface Scale {
  readonly place: (seconds: number) => number
  readonly seconds: (place: number) => number
}

// The slowest and the quickest card that many people have. The ruler has room for both, so that it can stay
// where it is when you choose another card, and the pictures move.
const [slow, quick] = [0.3, 1.4]

/** The value that a part of all values are below. They are in order. */
const share = (values: ReadonlyArray<number>, at: number): number =>
  Option.getOrElse(Array.get(values, Math.round((values.length - 1) * at)), () => 1)

/** A ruler for these recipes, as long on every card. */
export const scaleOf = (recipes: ReadonlyArray<Recipe>): Scale => {
  const seconds = Array.sort(
    Array.map(recipes, ({ cost }) => cost.once + cost.step * cost.steps),
    Number.Order
  )
  const low = Math.log(share(seconds, 0.02) / quick) - 0.1
  const high = Math.log(share(seconds, 0.97) / slow) + 0.25
  return {
    place: (value) => (Math.log(value) - low) / (high - low),
    seconds: (place) => Math.exp(low + place * (high - low))
  }
}

const within = (value: number): number => Math.min(1, Math.max(0, value))

/** The recipes that nothing beats on both, the quickest first. */
export const frontOf = (all: ReadonlyArray<Timed>): ReadonlyArray<Timed> => {
  const inOrder = Array.sort(
    all,
    Order.combine(
      Order.mapInput(Order.Number, ({ fit }: Timed) => fit.seconds),
      Order.mapInput(Order.Number, ({ recipe }: Timed) => -recipe.opened)
    )
  )
  return Array.reduce(inOrder, Array.empty<Timed>(), (front, each) =>
    Option.exists(Array.last(front), ({ recipe }) => recipe.opened >= each.recipe.opened) ? front : [...front, each]
  )
}

interface Body {
  readonly home: readonly [x: number, y: number]
  readonly half: number
  x: number
  y: number
}

/**
 * Moves pictures that cover each other apart. One gives way up and down before
 * it does sideways, as its place there is its time.
 */
const spread = (
  bodies: ReadonlyArray<Body>,
  options: {
    readonly sideways: number
    readonly rounds?: number
    readonly bounds?: (index: number) => readonly [number, number]
  }
): void => {
  const { bounds, rounds = 70, sideways } = options
  for (let round = 0; round < rounds; round++) {
    for (const [index, one] of bodies.entries()) {
      for (let at = index + 1; at < bodies.length; at++) {
        const other = bodies[at]
        if (other === undefined) {
          continue
        }
        const room = (one.half + other.half) * 1.06
        const [dx, dy] = [other.x - one.x, other.y - one.y]
        const [overX, overY] = [room - Math.abs(dx), room - Math.abs(dy)]
        if (overX > 0 && overY > 0) {
          const up = (dy === 0 ? (index % 2 === 0 ? 1 : -1) : Math.sign(dy)) * overY * 0.26
          const right = (dx === 0 ? 1 : Math.sign(dx)) * overX * 0.26 * sideways
          one.y -= up
          other.y += up
          one.x -= right
          other.x += right
        }
      }
    }
    for (const [index, body] of bodies.entries()) {
      body.x += (body.home[0] - body.x) * 0.06
      body.y += (body.home[1] - body.y) * 0.03
      const [low, high] = bounds?.(index) ?? [body.half, usual.height - body.half]
      body.y = Math.min(high, Math.max(low, body.y))
      body.x = Math.min(usual.width - body.half, Math.max(body.half, body.x))
    }
  }
}

const round = (value: number): number => Math.round(value * 1000) / 1000

const day = (date: string): number => Date.parse(date) / 86_400_000

const yearsFrom = (first: number, last: number): ReadonlyArray<Mark> =>
  pipe(
    Array.range(2023, 2030),
    Array.flatMap((year) => Array.map([1, 7], (month) => ({ year, month }))),
    Array.map(({ month, year }) => ({
      at: (day(`${year}-${String.padStart(`${month}`, 2, "0")}-01`) - first) / (last - first || 1),
      label: month === 1 ? `${year}` : `July`
    })),
    Array.filter(({ at }) => at >= 0 && at <= 1)
  )

const linked = (spots: ReadonlyArray<Spot>): Field["kin"] => {
  const byId = Record.fromEntries(Array.map(spots, (spot) => [spot.recipe.id, spot] as const))
  const seen = new Set<string>()
  return Array.flatMap(spots, (from) =>
    Array.getSomes(
      Array.map(from.recipe.kin, (id) =>
        Option.flatMap(Record.get(byId, id), (to): Option.Option<readonly [Spot, Spot]> => {
          const pair = Array.join(Array.sort([from.recipe.id, id], Order.String), " ")
          if (seen.has(pair)) {
            return Option.none()
          }
          seen.add(pair)
          return Option.some([from, to])
        })
      )
    )
  )
}

const middle = (values: ReadonlyArray<number>) => share(Array.sort(values, Number.Order), 0.5)

/** Names over the families with a few recipes, each above the topmost of those that are together. */
const namesOf = (spots: ReadonlyArray<Spot>): Field["names"] => {
  const families = Record.toEntries(Array.groupBy(spots, ({ recipe }) => recipe.family ?? ""))
  const many = Array.sortWith(
    Array.filter(families, ([name, all]) => name !== "" && all.length >= Math.max(3, spots.length / 40)),
    ([, all]) => -all.length,
    Order.Number
  )

  return Array.reduce(many, Array.empty<Field["names"][number]>(), (names, [name, all]) => {
    const x = middle(Array.map(all, (spot) => spot.x))
    const y = middle(Array.map(all, (spot) => spot.y))
    const near = Array.filter(all, (spot) => Math.hypot(spot.x - x, spot.y - y) < 0.2)
    const top = Math.max(...Array.map(near, (spot) => spot.y + spot.size / 2 / usual.height))
    const isClear = Array.every(names, (other) => Math.abs(other.x - x) > 0.13 || Math.abs(other.y - top) > 0.045)
    return isClear ? [...names, { name, x: round(x), y: round(Math.min(1, top)) }] : names
  })
}

/** The name over the topmost of yours. */
const yoursIn = (spots: ReadonlyArray<Spot>): Field["names"] => {
  const yours: ReadonlyArray<Spot> = Array.filter(spots, ({ card }) => card !== undefined)
  const upwards = Array.sortWith(yours, ({ y }) => y, Order.Number)
  return Option.match(Array.last(upwards), {
    onNone: () => [],
    onSome: ({ size, x, y }) => [{ name: "Yours", x, y: round(y + (size / 2 + 4) / usual.height) }]
  })
}

/** More of them than this would be another collection. */
const mostPins = 9

/** The width of one on the usual canvas, with room around it. */
const pinRoom = 58 / usual.width

/** The last ones that someone opened, from left to right, none over another. */
const pinsOf = (own: ReadonlyArray<Timed & { readonly card: Card }>, scale: Scale): ReadonlyArray<Pin> => {
  const inOrder: ReadonlyArray<Pin> = Array.sortWith(
    Array.map(Array.take(own, mostPins), (each): Pin => ({ ...each, x: within(scale.place(each.fit.seconds)) })),
    (pin) => pin.x,
    Order.Number
  )
  // Each goes right until it is clear of the one before, and all of them back as far as they went over the edge.
  const clear = Array.reduce(inOrder, Array.empty<Pin>(), (before, pin) => [
    ...before,
    {
      ...pin,
      x: Option.match(Array.last(before), { onNone: () => pin.x, onSome: ({ x }) => Math.max(pin.x, x + pinRoom) })
    }
  ])
  const over = Math.max(0, ...Array.map(clear, ({ x }) => x - 1))
  return Array.map(clear, (pin) => ({ ...pin, x: round(pin.x - over) }))
}

/** A few are used a hundred times as often as most, so each step up is ten times as many. */
const heightOf = (most: number) => (opened: number) => 0.03 + 0.94 * (Math.log1p(opened) / Math.log1p(most))

const onMap = (value: number, all: ReadonlyArray<number>) =>
  0.04 + 0.92 * within((value - share(all, 0.02)) / (share(all, 0.98) - share(all, 0.02) || 1))

/** All recipes of one task, or every task in a lane of its own. */
export const fieldOf = (options: {
  readonly recipes: ReadonlyArray<Recipe>
  /** The last one opened comes first. */
  readonly own: ReadonlyArray<Card>
  readonly make: Make
  readonly gpu: Gpu
  readonly by: By
}): Field => {
  const { by, gpu, make, own, recipes } = options
  const shown = make === "anything" ? recipes : Array.filter(recipes, ({ task }) => task === make)
  const yours = Array.map(
    Array.filter(own, ({ recipe }) => make === "anything" || recipe.task === make),
    (card) => ({ card, recipe: card.recipe, fit: fitOf(card.recipe.cost, gpu) })
  )
  const timed = [
    ...Array.map(shown, (recipe): Timed => ({ recipe, fit: fitOf(recipe.cost, gpu) })),
    // Among what is like it, one of yours is a workflow as any other.
    ...(by === "likeness" ? yours : [])
  ]
  const scale = scaleOf(shown)
  const isLanes = make === "anything" && by === "time"
  const fitting = by === "time" && !isLanes ? Array.filter(timed, ({ fit }) => fit.fits) : timed
  const out = by === "time" && !isLanes ? Array.filter(timed, ({ fit }) => !fit.fits) : []
  const days = Array.map(shown, ({ date }) => day(date))
  const [first, last] = [Math.min(...days) - 20, Math.max(...days) + 20]
  // One task is a part of the map, and it gets all of the canvas.
  const across = Array.sort(
    Array.map(shown, ({ place }) => place.x),
    Number.Order
  )
  const down = Array.sort(
    Array.map(shown, ({ place }) => place.y),
    Number.Order
  )

  const front =
    by === "date"
      ? // Each that is used more than all that were there before it.
        Array.reduce(
          Array.sortWith(fitting, ({ recipe }) => recipe.date, Order.String),
          Array.empty<Timed>(),
          (best, each) =>
            Option.exists(Array.last(best), ({ recipe }) => recipe.opened >= each.recipe.opened)
              ? best
              : [...best, each]
        )
      : by === "time" && !isLanes
        ? frontOf(fitting)
        : []
  const best = HashSet.fromIterable(Array.map(front, ({ recipe }) => recipe.id))

  // Lanes are as high as they have to be for what is in them.
  const counted = Array.map(tasks, (task) => ({
    task,
    weight: Math.sqrt(Array.countBy(shown, (recipe) => recipe.task === task) + 2)
  }))
  const allWeights = Number.sumAll(Array.map(counted, ({ weight }) => weight))
  const [, lanes] = Array.mapAccum(counted, 1, (top, { task, weight }) => {
    const height = weight / allWeights
    return [top - height, { task, name: nameOf(task), y: top - height / 2, height }] as const
  })
  const laneOf = (task: Task): Lane =>
    Option.getOrElse(
      Array.findFirst(lanes, (lane) => lane.task === task),
      () => ({ task, name: nameOf(task), y: 0.5, height: 1 })
    )

  const most = Math.max(1, ...Array.map(shown, ({ opened }) => opened))
  const heightAt = heightOf(most)
  const homeOf = ({ fit, recipe }: Timed): readonly [number, number] => {
    if (isLanes) {
      return [within(scale.place(fit.seconds)), laneOf(recipe.task).y]
    }
    if (by === "likeness") {
      return [onMap(recipe.place.x, across), 1 - onMap(recipe.place.y, down)]
    }
    const x = by === "date" ? (day(recipe.date) - first) / (last - first || 1) : within(scale.place(fit.seconds))
    return [x, heightAt(recipe.opened)]
  }
  const crowd = Math.sqrt((usual.width * usual.height) / Math.max(1, fitting.length))
  const plain = isLanes ? 30 : Math.min(76, Math.max(26, crowd * 0.56))
  const bodies = Array.map(fitting, (each): Body => {
    const [x, y] = homeOf(each)
    const home = [x * usual.width, y * usual.height] as const
    const size = HashSet.has(best, each.recipe.id) || each.card !== undefined ? Math.max(plain * 1.45, 64) : plain
    return { home, half: size / 2, x: home[0], y: home[1] }
  })
  spread(bodies, {
    sideways: by === "likeness" ? 1 : 0.18,
    ...(isLanes && {
      bounds: (index: number): readonly [number, number] => {
        const lane = laneOf(
          Option.getOrElse(
            Option.map(Array.get(fitting, index), ({ recipe }) => recipe.task),
            () => "other"
          )
        )
        const reach = (lane.height * usual.height) / 2 - plain / 2
        return [lane.y * usual.height - reach, lane.y * usual.height + reach]
      }
    })
  })
  const spots = Array.zipWith(fitting, bodies, (each, { half, x, y }): Spot => ({
    ...each,
    x: round(x / usual.width),
    y: round(y / usual.height),
    size: Math.round(half * 2),
    best: HashSet.has(best, each.recipe.id)
  }))
  const line = Array.getSomes(
    Array.map(front, ({ recipe }) => Array.findFirst(spots, (spot) => spot.recipe.id === recipe.id))
  )
  return {
    spots,
    out,
    pins: by === "time" ? pinsOf(yours, scale) : [],
    lanes: isLanes ? lanes : [],
    marks:
      by === "date"
        ? yearsFrom(first, last)
        : by === "time"
          ? Array.filter(
              Array.map(marks, (seconds) => ({ at: scale.place(seconds), label: short(seconds) })),
              ({ at }) => at > 0.02 && at < 0.985
            )
          : [],
    uses:
      by === "likeness" || isLanes
        ? []
        : Array.map(
            Array.filter([10, 100, 1000, 10_000, 100_000], (times) => times <= most),
            (times) => ({ at: round(heightAt(times)), label: times.toLocaleString("en") })
          ),
    front: Array.map(line, ({ x, y }) => [x, y] as const),
    kin: by === "likeness" ? linked(spots) : [],
    names: by === "likeness" ? [...namesOf(spots), ...yoursIn(spots)] : []
  }
}

/** What to make it with: the one that is used most of those that are done in time. */
export const answerOf = (front: ReadonlyArray<Timed>, seconds: number): Option.Option<Timed> =>
  Array.findLast(front, ({ fit }) => fit.seconds <= seconds)
