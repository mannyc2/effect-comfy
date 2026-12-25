import { assert, describe, it } from "@effect/vitest"
import { Array, Option } from "effect"
import { addressOf, isNearby, isNextDoor } from "../../src/comfy/address.ts"

const addresses: ReadonlyArray<readonly [typed: string, address: string | undefined]> = [
  ["127.0.0.1:8188", "http://127.0.0.1:8188"],
  ["studio", "http://studio:8188"],
  ["comfy.example.com", "https://comfy.example.com"],
  ["https://comfy.example.com/ui/", "https://comfy.example.com/ui"],
  // What ComfyUI writes when it is started with `--listen`.
  ["http://0.0.0.0:8188", "http://127.0.0.1:8188"],
  ["0.0.0.0", "http://127.0.0.1:8188"],
  ["http://[::]:8188", "http://127.0.0.1:8188"],
  ["http://me:secret@studio:8188/?token=secret", "http://studio:8188"],
  ["ws://127.0.0.1:8188", undefined],
  ["", undefined]
]

describe("addressOf", () => {
  for (const [typed, address] of addresses) {
    it(`reads ${typed === "" ? "nothing" : typed}`, () => {
      assert.strictEqual(Option.getOrUndefined(addressOf(typed)), address)
    })
  }
})

describe("isNearby", () => {
  it("knows the numbers and names that only a network at home has", () => {
    const all = [
      "http://192.168.1.5:8188",
      "http://10.0.0.2:8188",
      "http://172.20.0.2",
      "http://studio.local:8188",
      "http://172.40.0.2",
      "http://8.8.8.8",
      "http://studio:8188"
    ]
    assert.deepStrictEqual(
      Array.map(all, (each) => isNearby(each)),
      [true, true, true, true, false, false, false]
    )
  })
})

describe("isNextDoor", () => {
  it("knows this computer by its names", () => {
    const all = ["http://127.0.0.1:8188", "http://localhost:8188", "http://[::1]:8188", "http://192.168.1.5:8188"]
    assert.deepStrictEqual(
      Array.map(all, (each) => isNextDoor(each)),
      [true, true, true, false]
    )
  })
})
