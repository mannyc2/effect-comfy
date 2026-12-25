/** The members of something, each with its type, what it is and what it has to be. */
import { Array } from "effect"
import type { Html } from "effect/ui/html"
import { Prose } from "../ui/Prose.ts"
import type { Field, Fields } from "./Data.ts"
import { knownAt, type KnownNames, NameLink, TypeLine } from "./Name.ts"

const FieldView = <M>(h: Html.H<M>, field: Field, names: KnownNames) => {
  const { channels, checks = [], docs, name, optional, type } = field
  const fails = channels?.fails.names ?? []
  return h.div
    .class("member")
    .key(name)
    .children(
      h.dt.children(h.code.class("member-name").children(`${name}${optional ? "?" : ""}`), " ", TypeLine(h, type)),
      h.dd.children(
        docs !== undefined && Prose(h, docs),
        checks.length > 0 && h.p.class("member-checks").children(`It has to be ${Array.join(checks, " and ")}.`),
        fails.length > 0 &&
          h.p.class("member-checks").children(
            "Can fail with ",
            Array.flatMap(fails, (to, index) => [
              ...(index === 0 ? [] : [", "]),
              h.code.key(to).children(NameLink(h, { name: knownAt(names, to).name, to }))
            ]),
            "."
          )
      )
    )
}

/** Whether there is more to say of the members than their types, which the declaration beside them has. */
export const saysMore = ({ docs, fields }: Fields): boolean =>
  docs !== undefined || Array.some(fields, (field) => field.docs !== undefined || field.checks !== undefined)

export const FieldList = <M>(h: Html.H<M>, group: Fields, names: KnownNames) => {
  const { docs, fields, name, optional = false, type } = group
  return h.div
    .class("members")
    .key(name ?? "")
    .children(
      name !== undefined &&
        h.p
          .class("members-of")
          .children(
            h.code.class("member-name").children(`${name}${optional ? "?" : ""}`),
            " ",
            type !== undefined && TypeLine(h, type)
          ),
      docs !== undefined && Prose(h, docs),
      fields.length > 0 && h.dl.children(Array.map(fields, (field) => FieldView(h, field, names)))
    )
}
