/** What someone picked, as the address of the page has it: never a value, so nobody's words are in a link. */
import { Array, Option, Record, String } from "effect"
import type { Picked } from "./fn.ts"
import { freeName, isName } from "./names.ts"
import type { Offer } from "./offers.ts"

/** What someone made of the list: the ids of what they picked, if not what is picked at first, and the names they gave. */
export interface Choice {
  readonly ids: Option.Option<ReadonlyArray<string>>
  readonly names: Readonly<Record<string, string>>
}

export const untouched: Choice = { ids: Option.none(), names: {} }

const nothing = "none"
const safe = (id: string) =>
  String.replaceAll(String.replaceAll(id, "%", "%25"), /[,~]/g, (mark) => (mark === "," ? "%2C" : "%7E"))
const unsafe = (text: string) =>
  String.replaceAll(String.replaceAll(String.replaceAll(text, "%2C", ","), "%7E", "~"), "%25", "%")

/** `57:27.text,57:3.seed~number`: the inputs, and the names that they were given. */
export const written = ({ ids, names }: Choice, offers: ReadonlyArray<Offer>): string | undefined => {
  const picked = Option.getOrElse(ids, () => Array.map(firstOf(offers), ({ id }) => id))
  const isUntouched = Option.isNone(ids) && Record.isEmptyRecord(names)
  return isUntouched
    ? undefined
    : picked.length === 0
      ? nothing
      : Array.join(
          Array.map(picked, (id) =>
            Option.match(Record.get(names, id), { onNone: () => safe(id), onSome: (name) => `${safe(id)}~${name}` })
          ),
          ","
        )
}

export const read = (text: string | undefined): Choice => {
  if (text === undefined || text === "") {
    return untouched
  }
  const parts = text === nothing ? [] : Array.map(String.split(text, ","), (part) => String.split(part, "~"))
  return {
    ids: Option.some(Array.map(parts, ([id = ""]) => unsafe(id))),
    names: Record.fromEntries(
      Array.flatMap(parts, ([id = "", name]) =>
        name !== undefined && isName(name) ? [[unsafe(id), name] as const] : []
      )
    )
  }
}

export const firstOf = (offers: ReadonlyArray<Offer>): ReadonlyArray<Offer> =>
  Array.filter(offers, ({ isFirst }) => isFirst)

/** What the function takes, in the order of the list, and by which names. */
export const pickedOf = (offers: ReadonlyArray<Offer>, { ids, names }: Choice): ReadonlyArray<Picked> => {
  const picked = Option.match(ids, {
    onNone: () => firstOf(offers),
    onSome: (all) => Array.filter(offers, ({ id }) => Array.contains(all, id))
  })
  // A name that someone gave comes first, and what else would have that name gets a number.
  const given = Array.flatMap(picked, ({ id }) => Option.toArray(Record.get(names, id)))
  const [, all] = Array.mapAccum(picked, given, (taken, offer) => {
    const name = Option.getOrElse(Record.get(names, offer.id), () => freeName(offer.name, taken))
    return [Array.append(taken, name), { offer, name }] as const
  })
  return all
}

/** Why an input can't be called this, if so. */
export const refusalOf = (name: string, id: string, picked: ReadonlyArray<Picked>): Option.Option<string> =>
  name === ""
    ? Option.some("It needs a name.")
    : !isName(name)
      ? Option.some("A name has only letters, digits and underscores, and starts with a letter.")
      : Array.some(picked, (other) => other.offer.id !== id && other.name === name)
        ? Option.some(`Another input is called ${name}.`)
        : Option.none()
