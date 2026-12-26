/** What runs are reckoned for, as a word in a sentence or a button in a bar: a card, or your own ComfyUI. */
import { Array, Schema } from "effect"
import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { GpuId, gpus } from "../data/Gpus.ts"
import { Choice } from "../ui/Choice.ts"
import { AskForYours, ChooseGpu, ChooseYours, gpuFor, Machine, yoursIn } from "./Machine.ts"

const Message = UiSchema.TaggedEnum({ Picked: { value: Schema.String } })

const isGpu = Schema.is(GpuId)
const yours = "yours"

export const MachineChoice = Html.component({
  name: "MachineChoice",
  props: Schema.Struct({ look: Schema.Literals(["word", "button"]) }),
  model: Schema.Null,
  message: Message,
  reads: { machine: Machine }
}).make({
  init: () => null,
  update: {
    Picked: ($, { value }) => {
      const { machine } = $.reads
      return isGpu(value)
        ? $.run(ChooseGpu.make({ gpu: value }).pipe(Command.asNoop))
        : machine.server !== null && !machine.isYours
          ? $.run(ChooseYours.make().pipe(Command.asNoop))
          : // Chosen once more, it shows what it is, and how to let it go.
            $.run(AskForYours.make({ open: true }).pipe(Command.asNoop))
    }
  },
  view: (h) => {
    const { machine } = h.reads
    const { look } = h.props
    const { server } = machine
    const isOn = yoursIn(machine) !== undefined
    const gpu = gpuFor(machine)
    return h.span.class("machine", isOn && "is-yours").children(
      Choice(h, {
        key: "machine",
        props: {
          name: "Graphics card",
          look,
          value: isOn ? yours : machine.gpu,
          shown: look === "word" ? gpu.called : gpu.name,
          title: "Graphics card",
          ...(look === "button" && { icon: "chip" as const }),
          options: [
            ...Array.map(gpus, ({ id, memory, name }) => ({ value: id, label: name, note: `${memory} GB` })),
            server === null
              ? { value: yours, label: "Connect ComfyUI\u{2026}", isApart: true }
              : { value: yours, label: `Your ${server.card}`, note: `${server.memory} GB`, isApart: true }
          ]
        },
        onEmit: { Picked: ({ value }) => Message.Picked({ value }) }
      })
    )
  }
})
