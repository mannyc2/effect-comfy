/** Icons of one line, as thick as the text beside them. */
import { Array, Struct } from "effect"
import type { Html } from "effect/ui/html"

const paths = {
  down: ["M4.5 7.5 10 13l5.5-5.5"],
  save: ["M10 3.5v8.7", "m6.4 8.8 3.6 3.6 3.6-3.6", "M4 15.8h12"],
  fit: ["M7.5 4H4v3.5", "M12.5 4H16v3.5", "M7.5 16H4v-3.5", "M12.5 16H16v-3.5"],
  search: ["M9 15A6 6 0 1 0 9 3a6 6 0 0 0 0 12Z", "m13.4 13.4 4 4"],
  close: ["m5 5 10 10", "M15 5 5 15"],
  check: ["m4.5 10.5 3.6 3.6 7.4-8"],
  alert: ["M10 2.8a7.2 7.2 0 1 0 0 14.4 7.2 7.2 0 0 0 0-14.4Z", "M10 6.4v4.4", "M10 13.5h.01"],
  note: ["M10 2.8a7.2 7.2 0 1 0 0 14.4 7.2 7.2 0 0 0 0-14.4Z", "M10 9.4v4.2", "M10 6.6h.01"],
  list: ["M7.5 5h9", "M7.5 10h9", "M7.5 15h9", "M3.5 5h.01M3.5 10h.01M3.5 15h.01"],
  play: ["M6.5 4.2v11.6L16 10Z"],
  pause: ["M7 4.5v11", "M13 4.5v11"],
  stop: ["M5.5 5.5h9v9h-9Z"],
  chip: ["M6 6h8v8H6Z", "M8 3v3M12 3v3M8 14v3M12 14v3M3 8h3M3 12h3M14 8h3M14 12h3"],
  copy: ["M7 7h9v9H7Z", "M4 13V4h9"],
  back: ["M12.5 4.5 7 10l5.5 5.5"],
  plus: ["M10 4.5v11", "M4.5 10h11"],
  minus: ["M4.5 10h11"],
  undo: ["M7.5 4 4 7.5 7.5 11", "M4 7.5h7.5a4.25 4.25 0 0 1 0 8.5H8"],
  dice: [
    "M5.5 3.5h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2Z",
    "M7.2 7.2h.01M12.8 7.2h.01M10 10h.01M7.2 12.8h.01M12.8 12.8h.01"
  ],
  settings: [
    "M3.5 6.5h6M15 6.5h1.5",
    "M12.3 4.2a2.3 2.3 0 1 0 0 4.6 2.3 2.3 0 0 0 0-4.6Z",
    "M3.5 13.5H5M10.4 13.5h6.1",
    "M7.7 11.2a2.3 2.3 0 1 0 0 4.6 2.3 2.3 0 0 0 0-4.6Z"
  ],
  page: ["M5 3h6.5L15.5 7v10H5Z", "M11.3 3.2V7.2h4", "M7.7 10.6h5M7.7 13.6h5"],
  go: ["M4 10h12", "m11.2 5.2 4.8 4.8-4.8 4.8"],
  link: ["M8.5 11.5a3 3 0 0 0 4.2 0l3-3a3 3 0 0 0-4.2-4.2l-1 1", "M11.5 8.5a3 3 0 0 0-4.2 0l-3 3a3 3 0 0 0 4.2 4.2l1-1"]
} as const
export type IconName = keyof typeof paths
export const iconNames: ReadonlyArray<IconName> = Struct.keys(paths)

export const Icon = <M>(h: Html.H<M>, name: IconName) =>
  h.svg
    .class("icon")
    .attrs({
      viewBox: "0 0 20 20",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.75",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true"
    })
    .children(Array.map(paths[name], (d) => h.path.key(d).attr("d", d)))
