import { Array } from "effect"
import { idea } from "./idea.ts"
import { Wire } from "./laid.ts"
import { Canvas, Card, Dot, Node, Picture, Rect, Tick, Words } from "../../diagram/shapes.ts"

const tests = [54, 38, 60, 46] as const
const shelf = ["balloons", "storm", "autumn"] as const

/** The tests are plugged into a fake ComfyUI, and pass at once. */
export const testWithoutAGpu = idea(
  "Tests run against a fake ComfyUI in place of the real one",
  { width: 300, height: 176 },
  [[320, 220], [620, 80], ...Array.map(tests, () => 130), [160, 0]],
  (step) => {
    const isFake = step >= 1
    return [
      Card("tests", { x: 16, y: 30, width: 100, height: 116 }),
      ...Array.flatMap(tests, (length, row) => {
        const y = 51 + row * 25
        const isPassed = step > row + 1
        return [
          Dot(`wait ${row}`, { x: 32, y }, 2, { fill: "line", opacity: isPassed ? 0 : 1 }),
          Tick(`tick ${row}`, { x: 32, y }, { opacity: isPassed ? 1 : 0, wide: 2 }),
          Rect(`test ${row}`, { x: 45, y: y - 2.5, width: length, height: 5 }, { fill: "faint", radius: 2.5 })
        ]
      }),
      ...Canvas("real", { x: 162, y: 14, width: 124, height: 68 }, { radius: 8 }),
      Words("real name", { x: 174, y: 32 }, "ComfyUI", { size: 10.5, fill: "bright" }),
      ...Node("real a", { x: 174, y: 42, width: 42, height: 30 }, { gives: "LATENT", fields: 1 }),
      ...Node("real b", { x: 232, y: 42, width: 42, height: 30 }, { takes: ["LATENT"], fields: 1 }),
      Wire("real a/out", "real b/in LATENT", "LATENT/night"),
      Card(
        "fake",
        { x: 162, y: 94, width: 124, height: 68 },
        { stroke: isFake ? "words" : "line", dash: [4, 3], radius: 8 }
      ),
      Words("fake name", { x: 174, y: 112 }, "FakeComfy", { size: 10.5, isCode: true }),
      ...Array.map(shelf, (picture, index) =>
        Picture(`shelf ${index}`, { x: 174 + index * 35, y: 122, width: 30, height: 30 }, `small/${picture}.webp`)
      ),
      Rect("plug", { x: 156, y: isFake ? 121 : 41, width: 9, height: 14 }, { fill: "words", radius: 3 }),
      Wire(["tests", "right"], ["plug", "left"], "words", { wide: 2.25 })
    ]
  }
)
