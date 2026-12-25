/**
 * A declaration file that tells TypeScript what one ComfyUI has, by adding
 * members to an interface the library leaves empty: `ModelCodegen` writes one
 * for `ModelNames`, and `SavedWorkflowCodegen` one for `SavedWorkflowInputs`.
 *
 * A type that an earlier member has is written as the type of that member, when
 * this is shorter. A server can have thousands of model files, and every input
 * that takes one of them lists them all.
 */
import { Array, Codegen, Option, Predicate, Record } from "effect"
import { commentText, literal, propertyKey } from "./nodeModule.ts"

const { code, docComment, indent, join } = Codegen

type Fragment = Codegen.Fragment

/** A member of an interface. */
export interface Member {
  readonly name: string
  /** The lines of its documentation. */
  readonly about?: ReadonlyArray<string> | undefined
  /** Its type, after the space or the line break it starts with, or the members of the object it holds. */
  readonly type: string | ReadonlyArray<Member>
}

// How the type of the member `name` of the object at `place` is written elsewhere:
// `ModelNames["LoraLoader"]["lora_name"]`.
const placeOf = (place: string, name: string): string => `${place}[${literal(name)}]`

// Every type in `members`, with its place, in the order they are written.
const typesIn = (
  place: string,
  members: ReadonlyArray<Member>
): ReadonlyArray<readonly [type: string, place: string]> =>
  Array.flatMap(members, ({ name, type }) =>
    Predicate.isString(type) ? [[type, placeOf(place, name)] as const] : typesIn(placeOf(place, name), type)
  )

/** The file that adds `members` to `name`, an interface that `module` exports. */
export const declarationFile = (options: {
  readonly header: ReadonlyArray<string>
  readonly module: string
  readonly name: string
  readonly members: ReadonlyArray<Member>
}): string => {
  // Reversed, so that the first place of a type is the one kept.
  const firstPlaces = Record.fromEntries(Array.reverse(typesIn(options.name, options.members)))

  const typeAt = (place: string, type: string): string => {
    const first = Option.getOrElse(Record.get(firstPlaces, type), () => place)
    return first === place || first.length >= type.length ? type : ` ${first}`
  }

  const block = (place: string, members: ReadonlyArray<Member>): Fragment =>
    Array.isReadonlyArrayNonEmpty(members)
      ? code` {\n  ${join(
          Array.map(members, ({ about = [], name, type }) => {
            const at = placeOf(place, name)
            const comment = docComment(Array.map(about, (line) => commentText(line)))
            const written = Predicate.isString(type) ? typeAt(at, type) : block(at, type)
            return indent(code`${comment}${propertyKey(name)}:${written}`)
          }),
          "\n  "
        )}\n}`
      : " {}"

  const file = new Codegen.Module()
  // Without an import, `declare module` declares a module and does not add to one. It has to be this
  // import: TypeScript refuses to add to a module that nothing in the program imports.
  file.add(code`import type {} from "${options.module}"`)
  file.add(
    code`declare module "${options.module}" {\n  interface ${options.name}${indent(block(options.name, options.members))}\n}`
  )
  return `${docComment(options.header)}\n${file.print()}`
}
