import { layer } from "@effect/vitest"
import { Array, Effect } from "effect"
import { HtmlLocator } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import type { Code } from "../../src/data/Doc.ts"
import { linesOf } from "../../src/engine/tokens.ts"
import { Busy } from "../../src/ui/Busy.ts"
import { Button } from "../../src/ui/Button.ts"
import { FileList } from "../../src/ui/FileList.ts"
import { Heading } from "../../src/ui/Heading.ts"
import { Icon, iconNames } from "../../src/ui/Icon.ts"
import { IconButton } from "../../src/ui/IconButton.ts"
import { Keys } from "../../src/ui/Keys.ts"
import { Nothing } from "../../src/ui/Nothing.ts"
import { Notice } from "../../src/ui/Notice.ts"
import { Rows } from "../../src/ui/Row.ts"
import { Sample } from "../../src/ui/Sample.ts"
import { button, open, sent } from "./page.ts"

const link = (name: string | RegExp) => HtmlLocator.role("link", { name })

layer(TestHost.layer(), { buildPerTest: true })("Show", (it) => {
  const source = "const images = decode({\n  samples: model\n})"
  const code: Code = {
    source,
    lines: linesOf(source, [
      { start: 6, end: 12, token: { wire: "IMAGE", type: 'const images: Output<"IMAGE">' } },
      { start: 15, end: 21, token: { to: "/reference/graph" } }
    ]),
    errors: [{ line: 1, text: "Type 'MODEL' is not\n  assignable to type 'LATENT'." }]
  }

  it.effect(
    "Sample has the code with its types, its links and what the compiler refuses, and a button for all of it",
    () =>
      Effect.gen(function* () {
        const play = yield* open("", (h) => Sample(h, { key: "decode", props: { code, file: "workflow.ts" } }))
        yield* play.expect(Locator.tag("figcaption")).toHaveText("workflow.ts")
        yield* play
          .expect(Locator.attr("data-wire", "IMAGE"))
          .toHaveAttribute("data-type", 'const images: Output<"IMAGE">')
        yield* play.expect(link("decode")).toHaveAttribute("href", "/reference/graph")
        yield* play.expect(Locator.className("problem")).toHaveText("Type 'MODEL' is not assignable to type 'LATENT'.")
        // Its names can be gone through with the arrow keys.
        yield* play.expect(Locator.tag("pre")).toHaveAttribute("tabindex", "0")
        yield* play.expect(button("Copy the code")).toExist()
      })
  )

  it.effect("Rows are links, each with its facts, and what else can be done is beside the link", () =>
    Effect.gen(function* () {
      const play = yield* open("", (h, { say }) =>
        Rows(h, [
          {
            key: "galaxy",
            href: "/workflows/galaxy-in-a-bottle",
            name: "Galaxy in a bottle",
            words: "One checkpoint, two prompts.",
            end: "12 seconds",
            action: IconButton(h, { icon: "close", name: "Forget Galaxy in a bottle", onPress: say("forgot") })
          },
          { key: "z", href: "/workflows/z-image", name: "Z-Image Turbo" }
        ])
      )
      yield* play.expect(HtmlLocator.role("listitem")).toHaveCount(2)
      yield* play
        .expect(link(/^Galaxy in a bottle/))
        .toHaveText("Galaxy in a bottleOne checkpoint, two prompts.12 seconds")
      yield* play.click(button("Forget Galaxy in a bottle"))
      yield* play.expect(sent).toHaveText("forgot")
    })
  )

  it.effect("FileList puts files under their folders, and a long name in one piece of text", () =>
    Effect.gen(function* () {
      const play = yield* open("", (h) =>
        FileList(h, [
          { folder: "models/vae", name: "ae.safetensors", note: "335 MB" },
          { folder: "models/loras", name: "z_image_turbo_bf16.safetensors", href: "https://huggingface.co/z" },
          { folder: "models/vae", name: "sdxl.vae.safetensors", says: "For SDXL." },
          { name: "notes.txt" }
        ])
      )
      yield* play.expect(HtmlLocator.role("heading")).toHaveCount(2)
      yield* play.expect(HtmlLocator.role("list")).toHaveCount(3)
      yield* play
        .expect(Locator.className("filelist"))
        .toHaveText(/models\/vaeae.safetensors335 MBsdxl.vae.safetensorsFor SDXL./)
      yield* play.expect(link("z_image_turbo_bf16.safetensors")).toHaveAttribute("href", "https://huggingface.co/z")
    })
  )

  it.effect.each([
    ["wrong", "alert"],
    ["doubt", "status"],
    ["note", "status"]
  ] as const)("Notice is read aloud when it is news: %s", ([weight, role]) =>
    Effect.gen(function* () {
      const play = yield* open("", (h, { say }) =>
        Notice(h, {
          weight,
          isNews: true,
          title: "The picture is too large",
          words: "It needs 14 GB.",
          actions: [Button(h, { onPress: say("smaller") }).children("Make it smaller")]
        })
      )
      yield* play.expect(HtmlLocator.role(role)).toHaveText(/^The picture is too largeIt needs 14 GB\./)
      yield* play.click(button("Make it smaller"))
      yield* play.expect(sent).toHaveText("smaller")
    })
  )

  it.effect("Notice that was there from the start is part of the page", () =>
    Effect.gen(function* () {
      const play = yield* open("", (h) => Notice(h, { weight: "wrong", title: "The picture is too large" }))
      yield* play.expect(HtmlLocator.role("alert")).toBeAbsent()
      yield* play.expect(Locator.text("The picture is too large")).toExist()
    })
  )

  it.effect("Nothing says what would be there, and leads to it", () =>
    Effect.gen(function* () {
      const play = yield* open("", (h, { say }) =>
        Nothing(h, {
          title: "No workflow opened yet",
          words: "Drop a picture that ComfyUI made.",
          action: Button(h, { onPress: say("chose") }).children("Choose a file")
        })
      )
      yield* play.expect(Locator.text("Drop a picture that ComfyUI made.")).toExist()
      yield* play.click(button("Choose a file"))
      yield* play.expect(sent).toHaveText("chose")
    })
  )

  it.effect("Busy is there before the wait, so that its words are read aloud when they come", () =>
    Effect.gen(function* () {
      const status = HtmlLocator.role("status")
      const play = yield* open(false, (h, { set, value }) =>
        h.div(
          Button(h, { onPress: set(true) }).children("Read it"),
          Busy(h, { words: value === true ? "Reading the file" : undefined })
        )
      )
      yield* play.expect(status).toHaveText("")
      yield* play.expect(Locator.className("busy-wire")).toBeAbsent()
      yield* play.click(button("Read it"))
      yield* play.expect(status).toHaveText("Reading the file")
      yield* play.expect(Locator.className("busy-wire")).toExist()
    })
  )

  it.effect.each([[2], [3], [4]] as const)("Heading can be linked to, at level %s", ([level]) =>
    Effect.gen(function* () {
      const play = yield* open("", (h) =>
        Heading(h, { level, id: "follow-a-run", words: "Follow a run", end: h.button.children("Copy") })
      )
      yield* play.expect(Locator.tag(`h${level}`)).toHaveAttribute("id", "follow-a-run")
      yield* play.expect(link("Link to Follow a run")).toHaveAttribute("href", "#follow-a-run")
    })
  )

  it.effect("Keys and icons", () =>
    Effect.gen(function* () {
      const play = yield* open("", (h) =>
        h.div(
          Keys(h, ["Ctrl", "K"]),
          h.p.children(...Array.map(iconNames, (name) => h.span.key(name).children(Icon(h, name))))
        )
      )
      yield* play.expect(Locator.tag("kbd")).toHaveCount(2)
      yield* play.expect(Locator.className("icon")).toHaveCount(iconNames.length)
      yield* play.expect(HtmlLocator.role("img")).toBeAbsent()
    })
  )
})
