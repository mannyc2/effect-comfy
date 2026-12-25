/** A plan as a drawing: the program over the layers that give it something, and those over what they need. */
import { Array, Effect, String } from "effect"
import { Diagram, Look, Text } from "effect-diagram"
import { Flowchart } from "effect-diagram/types/flowchart"
import { paper } from "../../diagram/paper.ts"
import type { Plan } from "./plan.ts"

/** What a service is called on a line. */
export type NameOf = (service: string) => string

type Form = "wide" | "narrow"

/** With more characters than this, a name goes on after its module on a line of its own. */
const longest = 24

const onLines = (name: string): string => (name.length > longest ? String.replace(name, /\.(?=\w+$)/, ".\n") : name)

/** Measures a name as it is given here, where the drawing would break it at one of its capitals. */
const measuring = (written: (name: string) => string) =>
  Effect.map(Text.TextMetrics, ({ prepare }) =>
    Text.TextMetrics.of({
      prepare: (fonts) =>
        Effect.map(
          prepare(fonts),
          (measure) => (run) => measure({ ...run, text: written(run.text), maxWidth: Number.POSITIVE_INFINITY })
        )
    })
  )

const program = "program"

const rules: ReadonlyArray<Look.Rule> = [
  { when: { collection: "nodes", role: "node" }, set: { weight: 600 } },
  { when: { collection: "nodes", class: program, role: "node" }, set: { fill: "text", stroke: "text" } },
  { when: { collection: "nodes", class: "open", role: "label" }, set: { color: "text2" } },
  { when: { collection: "edges", role: "label" }, set: { color: "text2" } }
]

/** Boxes over each other, or on a phone a line from one name to the next. */
const forms = {
  wide: {
    width: 640,
    layout: { direction: "TB" },
    between: "\n",
    metrics: measuring((name) => onLines(name)),
    look: Look.merge(paper, {
      metrics: { space: { nodePadding: [13, 30] } },
      rules: [
        ...rules,
        { when: { collection: "nodes", class: program, role: "label" }, set: { color: "canvas" } },
        { when: { collection: "nodes", class: "platform", role: "node" }, set: { fill: "subtle" } },
        { when: { collection: "nodes", class: "open", role: "node" }, set: { fill: "canvas", dash: [5, 5] } }
      ]
    })
  },
  narrow: {
    width: 340,
    layout: { engine: "rail" },
    between: ", ",
    metrics: measuring((name) => name),
    look: Look.merge(paper, {
      metrics: { font: { size: 14 } },
      rules: [...rules, { when: { collection: "nodes", role: "node" }, set: { fill: "text", stroke: "text" } }]
    })
  }
} as const

const drawPlan = ({ links, open, steps }: Plan, nameOf: NameOf, form: Form) => {
  const missing = Array.dedupe(Array.map(open, ({ service }) => service))
  const idOf = (name: string | undefined) => name ?? program
  return Effect.map(
    Diagram.draw(
      Flowchart,
      {
        layout: forms[form].layout,
        nodes: [
          { id: program, label: "Your program", shape: "stadium", class: program },
          ...Array.map(steps, ({ giver: { from, name } }) => ({
            id: name,
            label: name,
            class: String.startsWith(from, "effect-comfy") ? "own" : "platform"
          })),
          ...Array.map(missing, (service) => ({ id: service, label: nameOf(service), class: "open" }))
        ],
        // What a layer gives goes up to what needs it.
        edges: [
          ...Array.map(links, ({ from, services, to }) => ({
            from: idOf(to),
            to: from,
            label: Array.join(
              Array.map(services, (service) => nameOf(service)),
              forms[form].between
            ),
            head: "none" as const,
            tail: "arrow" as const
          })),
          ...Array.map(open, ({ by, service }) => ({
            from: idOf(by),
            to: service,
            line: "dotted" as const,
            head: "none" as const
          }))
        ]
      },
      { width: forms[form].width, look: forms[form].look }
    ),
    ({ scene }) => scene
  ).pipe(Effect.provideServiceEffect(Text.TextMetrics, forms[form].metrics))
}

export const drawForms = (plan: Plan, nameOf: NameOf) =>
  Effect.all({ wide: drawPlan(plan, nameOf, "wide"), narrow: drawPlan(plan, nameOf, "narrow") })
