import { Array } from "effect"
import { code, demo } from "../design/demo.ts"
import { oneOf, to } from "../design/knobs.ts"
import { IconButton } from "./IconButton.ts"
import { type Row, Rows } from "./Row.ts"

const parts = oneOf("parts", ["all", "words"])
const recipes = [
  {
    key: "galaxy-in-a-bottle",
    name: "Galaxy in a bottle",
    words: "One checkpoint, two prompts, 28 steps, a portrait picture.",
    end: "12 seconds"
  },
  {
    key: "z-image-turbo",
    name: "Z-Image Turbo",
    words: "Eight steps, and words in the picture that can be read.",
    end: "3 seconds"
  }
]

export const RowDemo = demo<Row<never>>({
  name: "Rows",
  says: "Things that each have a page, one under the other. All of a row is the link. Its light goes past the words on both sides, so that the words stay in line with the page.",
  code: code`Rows(h, [
  {
    key: "galaxy-in-a-bottle",
    href: "/workflows/galaxy-in-a-bottle",
    picture: Shot(h, galaxy, { sizes: "96px" }),
    name: "Galaxy in a bottle",
    words: "One checkpoint, two prompts, 28 steps, a portrait picture.",
    end: "12 seconds"
  },
  …
])`,
  view: (h, { get, say }) =>
    Rows(
      h,
      Array.map(recipes, ({ key, name, ...recipe }) => ({
        key,
        name,
        href: `/workflows/${key}`,
        words: recipe.words,
        ...(get(parts) === "all"
          ? { end: recipe.end, picture: h.img.attrs({ src: `/collection/${key}-tiny.webp`, alt: "" }) }
          : {
              action: IconButton(h, { icon: "close", name: `Take ${name} off the list`, onPress: say("ClickedForget") })
            })
      }))
    ),
  states: [
    { name: "Hover", under: "hover", at: ".row-link" },
    { name: "Focus", under: "focus", at: ".row-link" },
    { name: "Without a picture, and with a button", settings: to(parts, "words") }
  ],
  isWide: true,
  props: {
    key: "Tells it from the others.",
    href: "Where it leads.",
    name: "What it is called.",
    words: "What tells it from the others, in a sentence or two.",
    picture: "It lies in a frame of one size, whatever its own is.",
    end: "A fact to compare the rows by, such as how long a run takes.",
    action: "What else can be done with it, such as an `IconButton` that takes it off the list."
  }
})
