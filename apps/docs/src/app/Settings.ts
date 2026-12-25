/** What someone sets for the whole site: light or dark, and the card that times are reckoned for. */
import { Option, Schema } from "effect"
import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Popover } from "effect/ui/kit"
import { Icon } from "../ui/Icon.ts"
import { iconButton } from "../ui/IconButton.ts"
import { Segments } from "../ui/Segments.ts"
import { MachineChoice } from "./MachineChoice.ts"
import { ChooseTheme, Theme, ThemeId } from "./Theme.ts"

const Message = UiSchema.TaggedEnum({
  RequestedOpen: {},
  RequestedClose: {},
  PickedTheme: { theme: Schema.String }
})

export const Settings = Html.component({
  name: "Settings",
  model: Schema.Struct({ open: Schema.Boolean }),
  message: Message,
  reads: { theme: Theme }
}).make({
  init: () => ({ open: false }),
  update: {
    RequestedOpen: ($) => $.evolve({ open: true }),
    RequestedClose: ($) => $.evolve({ open: false }),
    PickedTheme: ($, { theme }) =>
      Option.match(Schema.decodeUnknownOption(ThemeId)(theme), {
        onNone: () => $.model,
        onSome: (known) => $.run(ChooseTheme.make({ theme: known }).pipe(Command.asNoop))
      })
  },
  view: (h, { open }) =>
    Popover(h, {
      props: { open, sideOffset: 8, align: "end" },
      onEmit: {
        RequestedOpen: () => Message.RequestedOpen(),
        RequestedClose: () => Message.RequestedClose(),
        Settled: () => undefined
      },
      view: (popover) =>
        h.div.class("settings-place").children(
          popover.trigger({ element: iconButton(h, { name: "Settings" }) }).children(Icon(h, "settings")),
          popover.portal(h.div)?.children(
            popover.positioner(h.div).children(
              popover.popup(h.div.class("popup settings")).children(
                popover.title(h.h2.class("settings-title")).children("Settings"),
                h.div.class("preference").children(
                  h.p.class("preference-name").children("Theme"),
                  Segments(h, {
                    name: "Theme",
                    value: h.reads.theme,
                    items: [
                      { value: "system", label: "System" },
                      { value: "light", label: "Light" },
                      { value: "dark", label: "Dark" }
                    ],
                    onPick: (theme) => Message.PickedTheme({ theme })
                  })
                ),
                h.div
                  .class("preference")
                  .children(
                    h.p.class("preference-name").children("Graphics card"),
                    MachineChoice(h, { key: "machine", props: { look: "field" } }),
                    h.p.class("preference-note").children("Used to estimate how long workflows take to run.")
                  )
              )
            )
          )
        )
    })
})
