import { assert, describe, it } from "@effect/vitest"
import { frameThrough, type Lens, lensFor, zoomedAt } from "../../src/viewer/flight.ts"

const pane = { width: 900, height: 600 }
const lens: Lens = { x: -120, y: 45, zoom: 0.75 }
const at = { x: 300, y: 200 }

const isNear = (one: Lens, other: Lens) => {
  assert.closeTo(one.x, other.x, 1e-9)
  assert.closeTo(one.y, other.y, 1e-9)
  assert.closeTo(one.zoom, other.zoom, 1e-9)
}

/** What of the world is at this point of the pane. */
const under = ({ x, y, zoom }: Lens) => ({ x: (at.x - x) / zoom, y: (at.y - y) / zoom })

describe("the camera's arithmetic", () => {
  it("gives the lens again for the frame that it shows, so that being told of it moves nothing", () => {
    isNear(lensFor(frameThrough(lens, pane), pane), lens)
  })

  it("shows the middle of a frame in the middle of the pane, as close as all of it fits", () => {
    isNear(lensFor({ x: 100, y: 50, width: 450, height: 600, most: 4 }, pane), { x: 350, y: 250, zoom: 1 })
    isNear(lensFor({ x: 100, y: 50, width: 45, height: 60, most: 2 }, pane), { x: 250, y: 200, zoom: 2 })
  })

  it("zooms around the point under the pointer", () => {
    const closer = zoomedAt(lens, at, 2, { least: 0.1, most: 4 })
    assert.strictEqual(closer.zoom, 1.5)
    assert.closeTo(under(closer).x, under(lens).x, 1e-9)
    assert.closeTo(under(closer).y, under(lens).y, 1e-9)
  })

  it("stays where it is once it can’t go closer or further", () => {
    isNear(zoomedAt(lens, at, 2, { least: 0.1, most: 0.75 }), lens)
    isNear(zoomedAt(lens, at, 0.5, { least: 0.75, most: 4 }), lens)
  })
})
