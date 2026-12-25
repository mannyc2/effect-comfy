import { assert, describe, it } from "@effect/vitest"
import { frameThrough, type Lens, lensFor, shareInSight, zoomedAt } from "../../src/viewer/flight.ts"

const pane = { width: 900, height: 600 }
const lens: Lens = { x: -120, y: 45, zoom: 0.75 }
const at = { x: 300, y: 200 }

/** Without what the arithmetic of a computer adds. */
const rounded = ({ x, y, zoom }: Lens): Lens => ({
  x: Number(x.toFixed(9)),
  y: Number(y.toFixed(9)),
  zoom: Number(zoom.toFixed(9))
})

/** What of the world is at this point of the pane. */
const under = ({ x, y, zoom }: Lens) => ({ x: (at.x - x) / zoom, y: (at.y - y) / zoom })

describe("the camera's arithmetic", () => {
  it("gives the lens again for the frame that it shows, so that being told of it moves nothing", () => {
    assert.deepStrictEqual(rounded(lensFor(frameThrough(lens, pane), pane)), lens)
  })

  it("shows the middle of a frame in the middle of the pane, as close as all of it fits", () => {
    assert.deepStrictEqual(rounded(lensFor({ x: 100, y: 50, width: 450, height: 600, most: 4 }, pane)), {
      x: 350,
      y: 250,
      zoom: 1
    })
    assert.deepStrictEqual(rounded(lensFor({ x: 100, y: 50, width: 45, height: 60, most: 2 }, pane)), {
      x: 250,
      y: 200,
      zoom: 2
    })
  })

  it("knows how much of a node is in sight, by the pane and not only by what was asked for", () => {
    // It comes no closer than 1, so the pane shows 900 × 600 around the middle.
    const frame = { x: 0, y: 0, width: 300, height: 200, most: 1 }
    const node = { y: 0, width: 200, height: 100 }
    assert.strictEqual(shareInSight(frame, pane, { ...node, x: 0 }), 1)
    assert.strictEqual(shareInSight(frame, pane, { ...node, x: 350 }), 1)
    assert.strictEqual(shareInSight(frame, pane, { ...node, x: 450 }), 0.5)
    assert.strictEqual(shareInSight(frame, pane, { ...node, x: 900 }), 0)
  })

  it("zooms around the point under the pointer", () => {
    const closer = zoomedAt(lens, at, 2, { least: 0.1, most: 4 })
    assert.strictEqual(closer.zoom, 1.5)
    assert.closeTo(under(closer).x, under(lens).x, 1e-9)
    assert.closeTo(under(closer).y, under(lens).y, 1e-9)
  })

  it("stays where it is once it can’t go closer or further", () => {
    assert.deepStrictEqual(rounded(zoomedAt(lens, at, 2, { least: 0.1, most: 0.75 })), lens)
    assert.deepStrictEqual(rounded(zoomedAt(lens, at, 0.5, { least: 0.75, most: 4 })), lens)
  })
})
