/** Every service that a layer gives, with those layers, and the layers that give none. */
import { Array, Record } from "effect"
import type { Html } from "effect/ui/html"
import type { Giver, LayersData, Provided } from "../Data.ts"
import { knownAt, type KnownNames, NameLink, Says } from "../Name.ts"

const Layer = <M>(h: Html.H<M>, { name, needs, says, to }: Giver, names: KnownNames) =>
  h.li
    .key(to)
    .children(
      h.code.children(NameLink(h, { name, to })),
      h.p.children(Says(h, says)),
      needs.length > 0 &&
        h.p
          .class("layer-needs")
          .children(
            "Needs ",
            ...Array.flatMap(needs, (need, index) => [
              index === 0 ? "" : index === needs.length - 1 ? " and " : ", ",
              h.code.children(NameLink(h, { name: knownAt(names, need).name, to: need }))
            ])
          )
    )

export const Services = <M>(h: Html.H<M>, { doers, givers, names, services }: LayersData) => {
  const byName = Record.fromEntries(Array.map(givers, (giver) => [giver.name, giver] as const))
  const Service = ({ by, from, name, says, to }: Provided) =>
    h.section
      .key(to)
      .class("provided")
      .children(
        h.div
          .class("provided-words")
          .children(
            h.h3.children(h.a.class("name").attr("href", to).children(name)),
            h.p.children(Says(h, says)),
            h.p.class("provided-from").children(from)
          ),
        h.ul.children(
          Array.map(Array.getSomes(Array.map(by, (each) => Record.get(byName, each))), (giver) =>
            Layer(h, giver, names)
          )
        )
      )
  return [
    h.section
      .key("services")
      .class("all-provided")
      .children(
        h.h2("Every service"),
        ...Array.map(
          Array.filter(services, ({ isOwn }) => isOwn),
          (service) => Service(service)
        )
      ),
    h.section
      .key("doers")
      .class("all-provided")
      .children(
        h.h2("Layers without a service"),
        h.p(
          "They do something for as long as they are there: serve routes, offer tools, or see that ComfyUI is ready."
        ),
        h.ul.class("doers").children(Array.map(doers, (each) => Layer(h, each, names)))
      )
  ]
}
