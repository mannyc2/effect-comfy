/** The sheet that connects the site to a ComfyUI of your own. There is one for all pages, and anything may open it. */
import { Match, Option, Schema } from "effect"
import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { AskForYours, Asking, AsksFirst, Connect as CallIt, Disconnect, Machine } from "../app/Machine.ts"
import { Button } from "../ui/Button.ts"
import { Busy } from "../ui/Busy.ts"
import { Sample } from "../ui/Sample.ts"
import { Sheet } from "../ui/Sheet.ts"
import { TextField } from "../ui/TextField.ts"
import { addressOf, shortOf } from "./address.ts"
import { CannotReach } from "./Reach.ts"
import { Server } from "./Server.ts"

const Message = UiSchema.TaggedEnum({
  Typed: { text: Schema.String },
  RequestedConnect: {},
  /** The browser is about to ask someone whether this page may call there. */
  FoundOut: { asksFirst: Schema.Boolean },
  Connected: { server: Server },
  Refused: { error: CannotReach },
  RequestedDisconnect: {},
  Closed: {}
})
type Message = typeof Message.Type

/** What the site is written at. The page is the same wherever it is, so it asks only when it shows it. */
const here = (): string => ("location" in globalThis ? location.origin : "https://example.com")

const Line = <M>(h: Html.H<M>, text: string) =>
  Sample(h, { key: text, props: { code: { source: text, lines: [[{ text }]] } } })

const silentAt = (address: string): string =>
  `Nothing answers at ${shortOf(address)}. Check that ComfyUI is running and the port is right.`

/** What to do about each, in the order in which it helps. */
const helpFor = (why: CannotReach["why"] | "unread", address: string): string =>
  Match.value(why).pipe(
    Match.when("unread", () => "That isn’t an address. ComfyUI shows its address in the terminal when it starts."),
    Match.when("silent", () => silentAt(address)),
    Match.when("unsaid", () => `${silentAt(address)} If your browser asks about connecting, choose Allow.`),
    Match.when(
      "apple",
      () =>
        `Nothing answers at ${shortOf(address)}. If ComfyUI is running there, Safari may be blocking this site. Try another browser.`
    ),
    Match.when(
      "shut",
      () => `ComfyUI at ${shortOf(address)} is blocking this site. Restart it with the command below.`
    ),
    Match.when("other", () => `Something answers at ${shortOf(address)}, but it isn’t ComfyUI.`),
    Match.when(
      "far",
      () => "Your browser only lets this site reach this computer. Run this command to forward ComfyUI’s port here."
    ),
    Match.when(
      "kept",
      () =>
        "Your browser is blocking this site from your network. Allow it in the site settings next to the address bar."
    ),
    Match.when("unloaded", () => "This part of the page did not load. Load the page again."),
    Match.exhaustive
  )

const nothing = { typed: null, problem: null, asksFirst: false }

export const Connect = Html.component({
  name: "Connect",
  model: Schema.Struct({
    /** What someone typed, unless they left the last address as it is. */
    typed: Schema.NullOr(Schema.String),
    problem: Schema.NullOr(Schema.Struct({ why: Schema.String, words: Schema.String })),
    asksFirst: Schema.Boolean
  }),
  message: Message,
  reads: { machine: Machine, open: Asking }
}).make({
  init: () => nothing,
  update: ($, message) => {
    const { machine } = $.reads
    const typed = $.model.typed ?? machine.address
    const address = Option.getOrElse(addressOf(typed), () => typed)
    const close = AskForYours.make({ open: false }).pipe(Command.asNoop)
    return Message.match(message, {
      Typed: ({ text }) => $.set({ ...nothing, typed: text }).run(Command.interrupt(CallIt)),
      RequestedConnect: () =>
        Option.isNone(addressOf(typed))
          ? $.evolve({ problem: { why: "unread", words: helpFor("unread", typed) } })
          : $.evolve({ problem: null, asksFirst: false })
              .run(AsksFirst.make({ address }).pipe(Command.map((asksFirst) => Message.FoundOut({ asksFirst }))))
              .run(
                CallIt.make({ address }).pipe(
                  Command.match({
                    onSuccess: (server) => Message.Connected({ server }),
                    onFailure: (error) => Message.Refused({ error })
                  })
                )
              ),
      FoundOut: ({ asksFirst }) => $.evolve({ asksFirst }),
      Connected: () => $.set(nothing).run(close),
      Refused: ({ error: { why } }) => $.evolve({ problem: { why, words: helpFor(why, address) } }),
      RequestedDisconnect: () => $.run(Disconnect.make().pipe(Command.asNoop)),
      Closed: () => $.set(nothing).run(Command.interrupt(CallIt)).run(close)
    })
  },
  view: (h, { asksFirst, problem, typed }) => {
    const { machine, open } = h.reads
    const { server } = machine
    const isCalling = h.isRunning(CallIt)
    return Sheet(h, {
      key: "sheet",
      open,
      small: true,
      title: server === null ? "Connect ComfyUI" : "Your ComfyUI",
      onClose: Message.Closed(),
      body: () =>
        server === null
          ? h.div.class("sheet-body connect").children(
              h.p(
                "Run workflows with your models. Your browser connects to ComfyUI directly, so nothing goes through this site."
              ),
              TextField(h, {
                key: "address",
                label: "ComfyUI address",
                value: typed ?? shortOf(machine.address),
                type: "text",
                isCode: true,
                autofocus: true,
                problem: problem?.words,
                onType: (text) => Message.Typed({ text }),
                onEnter: Message.RequestedConnect()
              }),
              problem?.why === "far"
                ? Line(h, "ssh -N -L 8188:127.0.0.1:8188 you@that-computer")
                : [
                    h.p("Start ComfyUI with this flag to let this site connect:"),
                    Line(h, `python main.py --enable-cors-header ${here()}`),
                    h.p
                      .class("connect-note")
                      .children("In ComfyUI Desktop, turn on “Enable CORS header” in the server settings.")
                  ],
              h.div.class("connect-end").children(
                Button(h, { busy: isCalling, onPress: Message.RequestedConnect() }).children("Connect"),
                Busy(h, {
                  words: !isCalling
                    ? undefined
                    : asksFirst
                      ? "Connecting. If your browser asks, choose Allow"
                      : "Connecting"
                })
              )
            )
          : h.div
              .class("sheet-body connect")
              .children(
                h.dl
                  .class("connect-facts")
                  .children(
                    h.dt("Runs on"),
                    h.dd(server.memory > 0 ? `${server.card}, ${server.memory} GB` : server.card),
                    h.dt("Address"),
                    h.dd(h.code(shortOf(server.address))),
                    server.version !== null && [h.dt("Version"), h.dd(server.version)]
                  ),
                h.p(
                  "Runs on this site now go to this ComfyUI. The time and memory shown before a run are not from your computer."
                ),
                h.div
                  .class("connect-end")
                  .children(
                    Button(h, { look: "outline", onPress: Message.RequestedDisconnect() }).children("Disconnect")
                  )
              )
    })
  }
})
