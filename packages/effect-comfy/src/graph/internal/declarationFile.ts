/**
 * A declaration file that tells TypeScript what one ComfyUI has, by adding
 * members to an interface the library leaves empty: `ModelCodegen` writes one
 * for `ModelNames`, and `SavedWorkflowCodegen` one for `SavedWorkflowInputs`.
 */
import { Array, Codegen } from "effect"
import { propertyKey } from "./nodeModule.ts"

const { code, docComment, indent, join } = Codegen

type Fragment = Codegen.Fragment

/** A member, with its type. `block` starts one with a space, and a union its own line. */
export const member = (name: string, type: Fragment): Fragment => code`${propertyKey(name)}:${type}`

/** ` { ... }` with a member per line. */
export const block = (members: ReadonlyArray<Fragment>): Fragment =>
  Array.isReadonlyArrayNonEmpty(members)
    ? code` {\n  ${join(
        Array.map(members, (each) => indent(each)),
        "\n  "
      )}\n}`
    : code` {}`

/** The file that adds `members` to `name`, an interface that `module` exports. */
export const declarationFile = (options: {
  readonly header: ReadonlyArray<string>
  readonly module: string
  readonly name: string
  readonly members: ReadonlyArray<Fragment>
}): string => {
  const file = new Codegen.Module()
  // Without an import, `declare module` declares a module and does not add to one. It has to be this
  // import: TypeScript refuses to add to a module that nothing in the program imports.
  file.add(code`import type {} from "${options.module}"`)
  file.add(code`declare module "${options.module}" {\n  interface ${options.name}${indent(block(options.members))}\n}`)
  return `${docComment(options.header)}\n${file.print()}`
}
