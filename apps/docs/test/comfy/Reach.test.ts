import { assert, describe, it } from "@effect/vitest"
import { Option } from "effect"
import { whyNot } from "../../src/comfy/Reach.ts"

const here = "http://127.0.0.1:8188"
const athome = "http://192.168.1.5:8188"
const elsewhere = "http://comfy.example.com:8188"

type Found = Parameters<typeof whyNot>[0]
/** A stopped ComfyUI, called from this site in a browser that asks nobody. */
const plain: Found = {
  address: here,
  answers: false,
  permission: Option.none(),
  isSecure: true,
  isApple: false
}

const causes: ReadonlyArray<readonly [when: string, why: ReturnType<typeof whyNot>, found: Partial<Found>]> = [
  ["ComfyUI is stopped", "silent", {}],
  ["ComfyUI runs without the header", "shut", { answers: true }],
  ["someone told the browser no", "kept", { permission: Option.some("denied") }],
  ["nobody has answered the browser", "unsaid", { permission: Option.some("prompt") }],
  ["someone told the browser yes", "silent", { permission: Option.some("granted") }],
  ["Safari may block it", "apple", { isApple: true }],
  ["Safari shows a copy of the site over http", "silent", { isApple: true, isSecure: false }],
  ["it is in the network, and the browser never lets a page call there", "far", { address: athome }],
  [
    "it is stopped in the network, where the browser lets this page call",
    "silent",
    { address: athome, permission: Option.some("granted") }
  ],
  ["it is elsewhere over http", "far", { address: elsewhere, permission: Option.some("granted") }],
  ["it is elsewhere, and this page came over http", "silent", { address: elsewhere, isSecure: false }]
]

describe("whyNot", () => {
  for (const [when, why, found] of causes) {
    it(`says ${why} when ${when}`, () => {
      assert.strictEqual(whyNot({ ...plain, ...found }), why)
    })
  }
})
