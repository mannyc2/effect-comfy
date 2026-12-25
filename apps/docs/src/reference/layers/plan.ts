/**
 * Which layers go together to give a program what it needs: the usual one for
 * each service, or the one that was chosen in its place, and the same for
 * what those need.
 */
import { Array, Option, Order } from "effect"
import type { Giver, LayersData, Platform } from "../Data.ts"

export type Givers = Pick<LayersData, "givers" | "services">

export interface Question {
  /** The services that the program needs, by where they lead. */
  readonly needs: ReadonlyArray<string>
  readonly on: Platform
  /** The names of layers to take over the usual ones. Of two that fit, the first is nearer to the program. */
  readonly chosen: ReadonlyArray<string>
}

/** A layer in its place. */
export interface Step {
  readonly giver: Giver
  /** The service that it was taken for. */
  readonly service: string
  /** All that can stand here, by name. */
  readonly choices: ReadonlyArray<string>
  /** How many layers there are at most from the program to it, itself counted. */
  readonly depth: number
}

/** What one gives another. Without a name, the one that gets it is the program. */
export interface Link {
  readonly to: string | undefined
  readonly from: string
  readonly services: ReadonlyArray<string>
}

/** What nothing here gives, and what needs it. */
export interface Open {
  readonly service: string
  readonly by: string | undefined
}

export interface Plan {
  /** From the program on. */
  readonly steps: ReadonlyArray<Step>
  readonly links: ReadonlyArray<Link>
  readonly open: ReadonlyArray<Open>
}

type Path = ReadonlyArray<string>

const makeFinding = ({ givers, services }: Givers, on: Platform) => {
  const byName = new Map(Array.map(givers, (giver) => [giver.name, giver] as const))
  const by = new Map(
    Array.map(services, (service) => [
      service.to,
      Array.filter(
        Array.flatMap(service.by, (name) => Option.toArray(Option.fromNullishOr(byName.get(name)))),
        (giver) => giver.on === undefined || Array.contains(giver.on, on)
      )
    ])
  )
  /** All that can give a service at the end of a path. One on the path needs it itself. */
  const all = (service: string, path: Path): ReadonlyArray<Giver> =>
    Array.filter(by.get(service) ?? [], ({ name }) => !Array.contains(path, name))
  /** Whether there is something for all that a layer needs, and for all that those need. */
  const isMet = ({ name, needs }: Giver, path: Path): boolean =>
    Array.every(needs, (need) => Array.some(all(need, [...path, name]), (giver) => isMet(giver, [...path, name])))
  return { all, isMet }
}

export const planOf = (data: Givers, { chosen, needs, on }: Question): Plan => {
  const { all, isMet } = makeFinding(data, on)
  const steps = new Map<string, Omit<Step, "depth">>()
  const links: Array<{ readonly to: string | undefined; readonly from: string; readonly services: Array<string> }> = []
  const open: Array<Open> = []

  const pick = (service: string, path: Path): Option.Option<Giver> => {
    const choices = all(service, path)
    return Option.firstSomeOf([
      Array.findFirst(chosen, (name) => Array.findFirst(choices, (giver) => giver.name === name)),
      Array.findFirst(choices, (giver) => isMet(giver, path)),
      Array.head(choices)
    ])
  }
  const link = (to: string | undefined, from: string, service: string): void => {
    const known = Array.findFirst(links, (each) => each.to === to && each.from === from)
    if (Option.isSome(known)) {
      known.value.services.push(service)
    } else {
      links.push({ to, from, services: [service] })
    }
  }
  const give = (service: string, path: Path): void => {
    const to = path.at(-1)
    const there = Array.findFirst(
      steps.values(),
      ({ giver }) => Array.contains(giver.gives, service) && !Array.contains(path, giver.name)
    )
    if (Option.isSome(there)) {
      return link(to, there.value.giver.name, service)
    }
    const found = pick(service, path)
    if (Option.isNone(found)) {
      open.push({ service, by: to })
      return
    }
    const giver = found.value
    steps.set(giver.name, { giver, service, choices: Array.map(all(service, path), ({ name }) => name) })
    link(to, giver.name, service)
    for (const need of giver.needs) {
      give(need, [...path, giver.name])
    }
  }

  // One that few layers give can come with another that the program needs.
  const rarest = Array.sort(
    needs,
    Order.mapInput(Order.Number, (service: string) => all(service, []).length)
  )
  for (const service of rarest) {
    give(service, [])
  }

  const depthOf = (name: string): number =>
    1 + Math.max(0, ...Array.flatMap(links, ({ from, to }) => (from === name && to !== undefined ? [depthOf(to)] : [])))
  return {
    steps: Array.map(Array.fromIterable(steps.values()), (step) => ({ ...step, depth: depthOf(step.giver.name) })),
    links,
    open
  }
}

const namesOf = ({ steps }: Plan): ReadonlyArray<string> => Array.map(steps, ({ giver }) => giver.name)

/** What tells one plan from another. */
export const keyOf = ({ links, open }: Plan): string =>
  Array.join(
    [
      ...Array.map(links, ({ from, services, to = "" }) => `${from}>${to}:${Array.join(services, "+")}`),
      ...Array.map(open, ({ by = "", service }) => `${service}>${by}`)
    ],
    " "
  )

/** Leaves out what would be taken anyway, or isn't. */
export const needed = (data: Givers, question: Question): Question => {
  const key = keyOf(planOf(data, question))
  return Array.reduce(question.chosen, question, (all, name) => {
    const chosen = Array.filter(all.chosen, (each) => each !== name)
    return keyOf(planOf(data, { ...all, chosen })) === key ? { ...all, chosen } : all
  })
}

/** The question with another layer in the place of one. What only adds to a service is put around the one there. */
export const replaced = (
  data: Givers,
  question: Question,
  { by, name }: { readonly name: string; readonly by: string }
): Question => {
  const plan = planOf(data, question)
  const adds = Array.some(
    data.givers,
    (giver) =>
      giver.name === by &&
      Array.some(plan.steps, (step) => step.giver.name === name && Array.contains(giver.needs, step.service))
  )
  return needed(data, {
    ...question,
    chosen: Array.dedupe(Array.flatMap(namesOf(plan), (each) => (each === name ? (adds ? [by, name] : [by]) : [each])))
  })
}
