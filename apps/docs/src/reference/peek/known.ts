/** Where what there is to say of a name is written: a file for each module, and one for all names of Effect. */
import { Option, String } from "effect"

const effect = "https://effect.website/docs/v4/api/"

export const fileOf = (to: string): Option.Option<string> => {
  if (String.startsWith(to, effect)) {
    return Option.some("effect")
  }
  const [, module] = /^\/reference\/([^/#?]+\/[^/#?]+)(?:#.+)?$/.exec(to) ?? []
  return Option.fromUndefinedOr(module)
}
