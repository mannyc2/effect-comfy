/** The canvas that every recipe's picture is on, with the ruler, the line you draw and what is over it. */
import { Array, Option, Order, pipe, String } from "effect"
import { Slider } from "effect/ui/kit"
import type { Html } from "effect/ui/html"
import { alsoCalled } from "../data/Tasks.ts"
import { lasting, lastingShort, short, spoken } from "../data/Time.ts"
import { Glance } from "../open/Glance.ts"
import { saysAll } from "../peek/Following.ts"
import { DocsRoute } from "../routes.ts"
import { Icon } from "../ui/Icon.ts"
import type { By, Field, Spot, Timed } from "./field.ts"
import { Shot } from "./Shot.ts"

const place = (x: number, y: number) => ({ "--x": `${x}`, "--y": `${y}` })

/** Whether it has each of these words in its name, its model, its summary, its parts or what its task is also called. */
export const matches = (recipe: Spot["recipe"], text: string): boolean => {
  const { family, parts, summary, title } = recipe
  const its = String.toLowerCase(Array.join([title, family ?? "", summary, ...parts, alsoCalled(recipe)], " "))
  return pipe(
    String.split(String.toLowerCase(text), /\s+/),
    Array.every((word) => String.includes(its, word))
  )
}

const describe = ({ card, fit, recipe }: Timed): string =>
  `${card === undefined ? "" : "Yours, "}${recipe.title}, ${lasting(fit)}, ${Math.round(recipe.cost.memory)} GB`

/** Its own page, where someone opens it from: the site's own have one each, and yours are on one page. */
export const hrefOf = ({ card, recipe }: Timed): string =>
  card === undefined
    ? DocsRoute.Recipe.href({ params: { id: recipe.id } })
    : DocsRoute.Yours.href({ search: { file: card.id } })

// oxlint-disable-next-line max-params -- `h.lazy` compares each argument with the last one, so an object of them would always be new
const Pictures = <M>(
  h: Html.H<M>,
  field: Field,
  find: string,
  answer: string,
  from: string | undefined,
  options: { readonly onPoint: (id: string) => M; readonly onLeave: M }
) =>
  h.ul
    .class("spots")
    .attrs(saysAll)
    .children(
      // The large ones are over the others, and the keyboard goes from left to right.
      Array.map(
        Array.sortWith(field.spots, ({ x }) => x, Order.Number),
        (spot) => {
          const { best, card, fit, recipe, size, x, y } = spot
          const isFound = find === "" || matches(recipe, find)
          return h.li
            .key(recipe.id)
            .class("spot")
            .attrs({
              "data-best": best ? "" : undefined,
              "data-answer": recipe.id === answer ? "" : undefined,
              "data-arriving": recipe.id === from ? "" : undefined,
              "data-dim": isFound ? undefined : "",
              inert: isFound ? undefined : "",
              "data-unfit": fit.fits ? undefined : "",
              "data-own": card === undefined ? undefined : ""
            })
            .style({
              ...place(x, y),
              "--size": `${size}`,
              "--shape": `${recipe.picture.width / recipe.picture.height}`
            })
            .children(
              h.a
                .class("shot")
                .attrs({
                  href: hrefOf(spot),
                  "data-recipe": recipe.id,
                  "aria-label": describe(spot)
                })
                .on("pointerenter", options.onPoint(recipe.id))
                .on("pointerleave", options.onLeave)
                .on("focus", options.onPoint(recipe.id))
                .on("blur", options.onLeave)
                .children(card === undefined ? Shot(h, recipe, { sizes: `${size}px` }) : Glance(h, card))
            )
        }
      )
    )

const at = ([x, y]: readonly [number, number]) => `${Math.round(x * 1000)} ${Math.round((1 - y) * 1000)}`

const pathOf = (points: Field["front"]): string => {
  return Array.match(points, {
    onEmpty: () => "M0 1000",
    onNonEmpty: (all) =>
      `M${at(Array.headNonEmpty(all))}${Array.join(
        Array.map(Array.zip(all, Array.drop(all, 1)), ([from, to]) => {
          // It leaves and comes in level, as a wire does.
          const middle = (from[0] + to[0]) / 2
          return `C${at([middle, from[1]])} ${at([middle, to[1]])} ${at(to)}`
        }),
        ""
      )}`
  })
}

const Lines = <M>(h: Html.H<M>, field: Field) =>
  h.svg
    .class("field-lines")
    .attrs({ viewBox: "0 0 1000 1000", preserveAspectRatio: "none", "aria-hidden": "true" })
    .children(
      field.kin.length > 0 &&
        h.path.class("kin").attr(
          "d",
          Array.join(
            Array.map(
              field.kin,
              ([from, to]) =>
                `M${Math.round(from.x * 1000)} ${Math.round((1 - from.y) * 1000)}L${Math.round(to.x * 1000)} ${Math.round((1 - to.y) * 1000)}`
            ),
            ""
          )
        ),
      field.front.length > 1 && h.path.class("front").attr("d", pathOf(field.front))
    )

const Scale = <M>(h: Html.H<M>, field: Field) =>
  h.div.class("scale").children(
    Array.map(field.names, ({ name, x, y }) =>
      h.span.key(`name-${name}`).class("family").style(place(x, y)).children(name)
    ),
    Array.map(field.lanes, ({ height, name, task, y }) =>
      h.div
        .key(`lane-${task}`)
        .class("task-lane")
        .style({ "--y": `${y}`, "--height": `${height}` })
        .children(h.a.attr("href", DocsRoute.Workflows.href({ search: { make: task } })).children(name))
    ),
    h.div.class("ruler").children(
      Array.map(field.marks, ({ at: x, label }) =>
        h.span
          .key(`${x}`)
          .class("mark")
          .style({ "--x": `${x}` })
          .children(h.span(label))
      )
    ),
    field.uses.length > 0 &&
      h.div
        .class("uses")
        .attr("aria-hidden", "true")
        .children(
          Array.map(field.uses, ({ at: y, label }, index) =>
            h.span
              .key(label)
              .style({ "--y": `${y}` })
              .children(index === field.uses.length - 1 ? `Used ${label} times` : label)
          )
        )
  )

/** The workflows that someone opened here, under the ruler, or the place to drop the first one. */
const Pins = <M>(
  h: Html.H<M>,
  pins: Field["pins"],
  options: { readonly onPoint: (id: string) => M; readonly onLeave: M }
) =>
  h.div.class("own").children(
    h.span.class("own-name").attr("id", "own").children("Yours"),
    Array.isReadonlyArrayNonEmpty(pins)
      ? [
          h.ul.attr("aria-labelledby", "own").children(
            Array.map(pins, (pin) =>
              h.li
                .key(pin.card.id)
                .class("pin")
                .attr("data-unfit", pin.fit.fits ? undefined : "")
                .style({ "--x": `${pin.x}` })
                .children(
                  h.a
                    .attrs({ href: hrefOf(pin), "aria-label": describe(pin) })
                    .on("pointerenter", options.onPoint(pin.card.id))
                    .on("pointerleave", options.onLeave)
                    .on("focus", options.onPoint(pin.card.id))
                    .on("blur", options.onLeave)
                    .children(Glance(h, pin.card))
                )
            )
          ),
          h.a
            .class("own-more")
            .attrs({
              href: DocsRoute.Yours.href({ search: {} }),
              title: "Open another one of yours",
              "aria-label": "Open another one of yours"
            })
            .children(Icon(h, "plus"))
        ]
      : h.a
          .class("own-room")
          .attr("href", DocsRoute.Yours.href({ search: {} }))
          .children(Icon(h, "plus"), h.span("Drop a workflow of yours, and see it next to these"))
  )

/** The picture that someone points at, and where it is. */
export type Pointed = Timed & { readonly x: number; readonly y: number; readonly size: number }

export const Canvas = <M>(
  h: Html.H<M>,
  options: {
    readonly field: Field
    readonly by: By
    readonly find: string
    /** The longest you want to wait, as a share of the ruler. */
    readonly until: { readonly at: number; readonly seconds: number }
    readonly onDrag: (at: number) => M
    readonly onDrop: (at: number) => M
    readonly pointing: { readonly onPoint: (id: string) => M; readonly onLeave: M }
    /** The picture under the pointer, to say what it is. */
    readonly pointed: Option.Option<Pointed>
    /** The recipe that the page recommends. */
    readonly answer: Option.Option<string>
    /** The recipe that someone comes back from, whose picture goes back to its place. */
    readonly from: string | undefined
    readonly memory: number
  }
) => {
  const { answer, by, field, find, from, memory, onDrag, onDrop, pointed, pointing, until } = options
  const isTimed = by === "time"
  return h.div
    .class("plot", field.lanes.length > 0 && "has-lanes")
    .style({ "--until": isTimed ? `${until.at}` : "2" })
    .children(
      h.lazy(Scale<M>, field),
      h.lazy(Lines<M>, field),
      h.lazy(
        Pictures<M>,
        field,
        find,
        Option.getOrElse(answer, () => ""),
        from,
        pointing
      ),
      isTimed &&
        Slider(h, {
          props: { value: Math.round(until.at * 1000), min: 0, max: 1000, step: 1, largeStep: 40 },
          onEmit: {
            Moved: ({ value }) => onDrag(Number(value) / 1000),
            Committed: ({ value }) => onDrop(Number(value) / 1000)
          },
          view: (slider) =>
            slider.root(h.div.class("until")).children(
              slider.control(h.div.class("until-control")).children(
                slider.track(h.div.class("until-track")).children(
                  slider
                    .thumb({
                      element: h.div.class("until-thumb"),
                      input: h.input.attrs({
                        "aria-label": "The longest you want to wait",
                        "aria-valuetext": spoken(until.seconds)
                      })
                    })
                    .children(h.span.class("until-label").children(short(until.seconds)))
                )
              )
            )
        }),
      isTimed && h.lazy(Pins<M>, field.pins, pointing),
      Option.getOrUndefined(
        Option.map(pointed, (spot) =>
          h.div
            .class("tag")
            // Under its picture, except at the bottom, where the ruler is.
            .attrs({
              "aria-hidden": "true",
              "data-over": spot.y < 0.3 ? "" : undefined,
              "data-pin": isTimed && spot.card !== undefined ? "" : undefined
            })
            .style({ ...place(spot.x, spot.y), "--size": `${spot.size}` })
            .children(
              h.strong(spot.recipe.title),
              h.span(`${lastingShort(spot.fit)}, ${Math.round(spot.recipe.cost.memory)} GB`)
            )
        )
      ),
      field.out.length > 0 &&
        h.div.class("tray").children(
          h.span(`No room in ${memory} GB`),
          h.ul.children(
            Array.map(field.out, ({ recipe }) =>
              h.li.key(recipe.id).children(
                h.a
                  .class("shot")
                  .attrs({
                    href: DocsRoute.Recipe.href({ params: { id: recipe.id } }),
                    "aria-label": `${recipe.title}, ${Math.round(recipe.cost.memory)} GB`
                  })
                  .children(Shot(h, recipe, { sizes: "36px" }))
              )
            )
          )
        )
    )
}
