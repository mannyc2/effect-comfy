/** What the pretend ComfyUI does with the workflow, by the ids of its nodes. A picture takes it 11.5 seconds. */
import { Array, Duration, Record } from "effect"
import { FakeComfy } from "effect-comfy/testing"

export const takes = Record.map(
  { "1": 2000, "2": 300, "3": 300, "6": 500 },
  (each) => Duration.millis(each)
)

export const progress = {
  "5": Array.makeBy(28, (index) => ({
    value: index + 1,
    max: 28,
    takes: Duration.millis(300)
  }))
}

export const outputs = {
  "7": { images: [FakeComfy.outputImage] }
}
