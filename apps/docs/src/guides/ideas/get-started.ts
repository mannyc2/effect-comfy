import { idea } from "./idea.ts"
import { riding, Wire, wireId } from "./laid.ts"
import { Canvas, Card, Dot, Lines, Node, Picture, Place, Rect, Words } from "../../diagram/shapes.ts"

/** A program in a folder has ComfyUI make a picture, which lands beside it. */
export const getStarted = idea(
  "A program in a folder has ComfyUI make a picture, which lands in the folder",
  { width: 560, height: 300 },
  [[320, 160], [560, 60], 300, [760, 60], [320, 80], 620, [320, 0]],
  (step) => {
    const [isOn, isMade, isBack] = [step >= 1, step >= 4, step >= 6]
    const opacity = isOn ? 1 : 0
    const program = { x: 32, y: 88, width: 172, height: 28 }
    const picture = { x: 32, y: 150, width: 172, height: 118 }
    // What is new on the canvas comes out of the program.
    const from = (box: { x: number; y: number; width: number; height: number }) =>
      isOn ? box : { ...box, x: box.x - 60, y: (box.y + program.y) / 2 }
    return [
      ...Canvas("canvas", { x: 236, y: 0, width: 324, height: 300 }),
      Card("folder", { x: 18, y: 18, width: 200, height: 264 }, { radius: 10 }),
      Lines(
        "folder icon",
        [
          [
            { x: 34, y: 45 },
            { x: 34, y: 34 },
            { x: 40, y: 34 },
            { x: 42, y: 37 },
            { x: 50, y: 37 },
            { x: 50, y: 47 },
            { x: 34, y: 47 },
            { x: 34, y: 45 }
          ]
        ],
        { stroke: "words", wide: 1.5 }
      ),
      Words("folder name", { x: 59, y: 45 }, "my-pictures", { size: 13, weight: 650 }),
      Words("nodes.ts", { x: 42, y: 76 }, "nodes.ts", { size: 12, isCode: true, fill: "quiet" }),
      Rect("program", program, { fill: "lit", radius: 6, opacity: step === 0 ? 0 : 1 }),
      Words("save.ts", { x: 42, y: 106 }, "save.ts", { size: 12, isCode: true, weight: 600 }),
      Words("picture name", { x: 42, y: 138 }, "balloons.png", {
        size: 12,
        isCode: true,
        fill: "quiet",
        opacity: isBack ? 1 : 0
      }),
      Place("picture place", picture, { stroke: "line", opacity: isBack ? 0 : 1 }),
      ...Node("model", from({ x: 266, y: 28, width: 92, height: 54 }), {
        title: "Model",
        gives: "MODEL",
        fields: 2,
        done: step >= 2 ? 1 : 0,
        opacity
      }),
      ...Node("prompt", from({ x: 266, y: 104, width: 92, height: 54 }), {
        title: "Prompt",
        gives: "CONDITIONING",
        fields: 2,
        done: step >= 2 ? 1 : 0,
        opacity
      }),
      ...Node("sampler", from({ x: 412, y: 40, width: 118, height: 88 }), {
        title: "Sampler",
        takes: ["MODEL", "CONDITIONING"],
        gives: "LATENT",
        fields: 4,
        done: step >= 3 ? 1 : 0,
        opacity
      }),
      ...Node("save", from({ x: 412, y: 156, width: 118, height: 118 }), { title: "Picture", opacity }),
      Wire(["program", "right"], ["prompt", "left"], "plain", { opacity }),
      Wire("model/out", "sampler/in MODEL", "MODEL/night", { opacity }),
      Wire("prompt/out", "sampler/in CONDITIONING", "CONDITIONING/night", { opacity }),
      Wire(["sampler", "bottom"], ["save", "top"], "LATENT/night", { opacity }),
      Wire(["save", "left"], ["picture", "right"], "IMAGE/night", { opacity: step >= 5 ? 1 : isOn ? 0.3 : 0 }),
      riding(
        Dot("pulse", { x: 0, y: 0 }, 4.5, { fill: "bright", opacity: step === 1 ? 1 : 0 }),
        wireId(["program", "right"], ["prompt", "left"]),
        isOn ? 1 : 0
      ),
      Picture("saved", { x: 424, y: 190, width: 94, height: 64 }, "shapes/balloons-wide.webp", {
        opacity: isMade ? 1 : 0
      }),
      Picture("picture", picture, "shapes/balloons-wide.webp", { opacity: isBack ? 1 : 0, radius: 6 }),
      riding(
        Picture("on its way", { x: 0, y: 0, width: 66, height: 45 }, "shapes/balloons-wide.webp", {
          opacity: step === 5 ? 1 : 0
        }),
        wireId(["save", "left"], ["picture", "right"]),
        step >= 5 ? 1 : 0
      )
    ]
  }
)
