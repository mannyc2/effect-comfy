/** Whose the things are that the site shows and that this project didn't make. */
import { Array, Schema } from "effect"
import { Head } from "effect/ui"
import { Html } from "effect/ui/html"

const gallery = "https://github.com/Comfy-Org/workflow_templates"
const comfy = "https://github.com/comfyanonymous/ComfyUI"

/** The gallery's `LICENSE`, which asks to go wherever a part of the gallery goes. */
const notice = [
  "MIT License",
  "Copyright (c) 2023-present Comfy Org",
  'Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:',
  "The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.",
  'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.'
]

const fonts = [
  { name: "Inter", license: "SIL Open Font License", href: "/fonts/Inter-LICENSE.txt" },
  { name: "Recursive", license: "SIL Open Font License", href: "/fonts/Recursive-LICENSE.txt" },
  { name: "Noto Emoji", license: "SIL Open Font License", href: "/fonts/NotoEmoji-LICENSE.txt" },
  { name: "DejaVu Sans Mono", license: "Bitstream Vera license", href: "/fonts/DejaVu-LICENSE.txt" }
]

const libraries = [
  { name: "Effect", href: "https://github.com/Effect-TS/effect/blob/main/LICENSE" },
  { name: "effect-diagram", href: "https://github.com/mannyc2/effect-diagram/blob/main/LICENSE" }
]

export const Licences = Html.component({
  name: "Licences",
  model: Schema.Null,
  message: Schema.Never
}).make({
  init: () => null,
  update: ($) => $.model,
  head: () => [Head.title("Licenses")],
  view: (h) => {
    const link = (href: string, words: string) => h.a.attr("href", href).children(words)
    return h.div
      .class("page licences prose")
      .children(
        h.h1("Licenses"),
        h.p.children(
          "effect-comfy and this site are under the ",
          link("https://github.com/mannyc2/effect-comfy/blob/main/LICENSE", "MIT license"),
          ". Some of what the site shows was made by others."
        ),
        h.h2("Workflows"),
        h.p.children(
          "A workflow whose page says that it is from ",
          link(gallery, "ComfyUI’s gallery"),
          " has its text and its picture from there too. The gallery has more: this site leaves out what needs a paid service or custom nodes. The models that a workflow loads are not on this site, and have licenses of their own. This is the gallery’s:"
        ),
        h.blockquote.children(Array.map(notice, (part) => h.p.key(part).children(part))),
        h.h2("Nodes"),
        h.p.children(
          "The names of the nodes and their inputs are those of ",
          link(comfy, "ComfyUI"),
          ", which is under the ",
          link(`${comfy}/blob/master/LICENSE`, "GNU General Public License 3.0"),
          ". What ComfyUI says about them is not on this site."
        ),
        h.h2("Fonts"),
        h.ul.children(
          Array.map(fonts, ({ href, license, name }) => h.li.key(name).children(`${name}: `, link(href, license)))
        ),
        h.h2("Libraries"),
        h.ul.children(
          Array.map(libraries, ({ href, name }) => h.li.key(name).children(`${name}: `, link(href, "MIT license")))
        )
      )
  }
})
