import { Frame, Layout, Look, WorkflowGeometry, WorkflowImage, WorkflowView } from "../../src/draw/index.ts"
import * as Geometry from "@effect-diagram/scene/Geometry"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Option, Predicate, Record } from "effect"
import { Samples } from "../../src/testing/index.ts"
import { Env, loraStack, open, specs, specsOf, stackOf, viewOf } from "./samples.ts"

const looks = { nodes2: Look.nodes2, classic: Look.classic, overview: Look.overview }

const byId = (geometry: WorkflowGeometry.WorkflowGeometry, id: string) =>
  Effect.orDie(Effect.fromOption(Array.findFirst(geometry.nodes, (node) => node.id === id)))

const widgetOf = ({ widgets }: WorkflowGeometry.Node, name: string) =>
  Effect.orDie(Effect.fromOption(Array.findFirst(widgets, (widget) => widget.name === name)))

const namesOf = (all: ReadonlyArray<{ readonly name: string }>) => Array.map(all, ({ name }) => name)

// A size that feeds the width of a latent, whose class has three widgets.
const fed = (latent: object = {}, extra: object = {}) => ({
  nodes: [
    { id: 1, type: "Size", pos: [0, 0], size: [200, 60], outputs: [{ name: "INT", type: "INT", links: [5] }] },
    {
      id: 2,
      type: "EmptyLatentImage",
      pos: [400, 0],
      size: [240, 160],
      inputs: [{ name: "width", type: "INT", widget: { name: "width" }, link: 5 }],
      outputs: [{ name: "LATENT", type: "LATENT", links: [] }],
      widgets_values: [512, 768, 1],
      ...latent
    }
  ],
  links: [[5, 1, 0, 2, 0, "INT"]],
  extra
})

// A decoder that takes the VAE of a link with its own id.
const decoder = (id: number, y: number) => ({
  id,
  type: "VAEDecode",
  pos: [600, y],
  inputs: [{ name: "vae", type: "VAE", link: id }]
})

layer(Env)("WorkflowGeometry", (it) => {
  it.effect("has everything where the picture has it", () =>
    Effect.gen(function* () {
      const view = yield* viewOf(Samples.txt2imgEditor)
      for (const look of Record.values(looks)) {
        const options: WorkflowImage.Options = { look, layout: Layout.tidy, size: Frame.sizes.og }
        const { groups = [], height, marks, width } = yield* WorkflowImage.scene(view, options)
        const { bounds, links, nodes, picture } = yield* WorkflowGeometry.make(view, options)
        const { scale, x, y } = picture
        assert.deepStrictEqual([picture.width, picture.height], [width, height])
        assert.deepInclude(
          Array.map(groups, ({ transform }) => transform),
          [scale, 0, 0, scale, x, y]
        )
        assert.lengthOf(nodes, view.nodes.length)
        for (const { body, box, header, id } of nodes) {
          const own = Array.filter(marks, ({ part }) => part === `node-${id}`)
          const isIn = Array.some(
            own,
            (mark) =>
              Predicate.isTagged(mark, "Rect") && mark.x === box.x && mark.y === box.y && mark.width === box.width
          )
          assert.isTrue(isIn, id)
          const fills = Array.map(own, ({ paint }) => paint?.fill)
          assert.includeMembers(fills, [header, body])
          assert.deepStrictEqual(Geometry.union([bounds, box]), bounds)
        }
        assert.lengthOf(links, view.links.length)
        for (const { color, id, path } of links) {
          const drawn = Array.flatMap(marks, (mark) =>
            mark.part === `link-${id}` && mark.paint?.stroke === color && Predicate.isTagged(mark, "Path")
              ? Array.flatMap(mark.outline.contours, ({ points }) => points)
              : []
          )
          assert.deepStrictEqual(Option.getOrThrow(path), drawn)
        }
      }
    })
  )

  it.effect("has the whole way of each link that runs through a dot", () =>
    Effect.gen(function* () {
      const view = yield* viewOf(
        {
          nodes: [
            { id: 1, type: "VAELoader", pos: [0, 100], outputs: [{ name: "VAE", type: "VAE", links: [2, 3] }] },
            decoder(2, 0),
            decoder(3, 200)
          ],
          links: [
            [2, 1, 0, 2, 0, "VAE"],
            [3, 1, 0, 3, 0, "VAE"]
          ],
          extra: {
            reroutes: [{ id: 7, pos: [400, 114], linkIds: [2, 3] }],
            linkExtensions: [
              { id: 2, parentId: 7 },
              { id: 3, parentId: 7 }
            ]
          }
        },
        specsOf({})
      )
      const { links, nodes } = yield* WorkflowGeometry.make(view)
      const loader = Option.getOrThrow(Array.head(nodes))
      const start = Option.getOrThrow(Option.getOrThrow(Array.head(loader.outputs)).at)
      for (const { path, to } of links) {
        const points = Option.getOrThrow(path)
        const { inputs } = Option.getOrThrow(Array.findFirst(nodes, ({ id }) => id === to.nodeId))
        const end = Option.getOrThrow(Option.getOrThrow(Array.get(inputs, to.slot)).at)
        assert.lengthOf(points, 2 + 6 * 2)
        assert.deepStrictEqual(points.slice(0, 2), [start.x, start.y])
        assert.deepStrictEqual(points.slice(6, 8), [400, 114])
        assert.deepStrictEqual(points.slice(-2), [end.x, end.y])
      }
    })
  )

  it.effect("lists what a node does not show, without a place", () =>
    Effect.gen(function* () {
      const names = ["width", "height", "batch_size"]
      for (const [name, look] of Record.toEntries({ nodes2: Look.nodes2, classic: Look.classic })) {
        const shown = yield* byId(yield* WorkflowGeometry.make(yield* viewOf(fed()), { look }), "2")
        assert.deepStrictEqual(namesOf(shown.widgets), names)
        // Nodes 2.0 shows only the socket of a widget that a link feeds.
        assert.deepStrictEqual(
          Array.map(shown.widgets, ({ box }) => Option.isSome(box)),
          [name === "classic", true, true]
        )
        const [width] = shown.inputs
        assert.deepStrictEqual(width?.widget, Option.some("width"))
        assert.isTrue(Option.isSome(width?.at ?? Option.none()))
        const { box } = yield* widgetOf(shown, "height")
        assert.strictEqual(Option.getOrThrow(box).width, shown.box.width)

        const folded = yield* viewOf(fed({ flags: { collapsed: true } }))
        const closed = yield* byId(yield* WorkflowGeometry.make(folded, { look }), "2")
        assert.deepStrictEqual(namesOf(closed.widgets), names)
        assert.isTrue(Array.every(closed.widgets, (widget) => Option.isNone(widget.box)))
        assert.deepStrictEqual(namesOf(closed.inputs), namesOf(shown.inputs))
      }
      // A tile of the overview shows none, and only the sockets with a link.
      const tile = yield* byId(yield* WorkflowGeometry.make(yield* viewOf(fed()), { look: Look.overview }), "2")
      assert.deepStrictEqual(namesOf(tile.widgets), names)
      assert.isTrue(Array.every(tile.widgets, (widget) => Option.isNone(widget.box)))
      const placed = Array.filter([...tile.inputs, ...tile.outputs], ({ at }) => Option.isSome(at))
      assert.deepStrictEqual(namesOf(placed), ["width"])
    })
  )

  it.effect("has a place for the socket of a widget only when a link feeds it", () =>
    Effect.gen(function* () {
      const inputs = [
        { name: "width", type: "INT", widget: { name: "width" }, link: 5 },
        { name: "height", type: "INT", widget: { name: "height" }, link: null }
      ]
      const view = yield* viewOf(fed({ inputs }))
      for (const look of Record.values(looks)) {
        const node = yield* byId(yield* WorkflowGeometry.make(view, { look }), "2")
        assert.deepStrictEqual(
          Array.map(node.inputs, ({ at, name }) => [name, Option.isSome(at)]),
          [
            ["width", true],
            ["height", false],
            ["batch_size", false]
          ]
        )
      }
    })
  )

  it.effect("has a hidden link without a path", () =>
    Effect.gen(function* () {
      const view = yield* viewOf(fed())
      const hidden = { ...view, links: Array.map(view.links, (link) => ({ ...link, hidden: true })) }
      const [link] = (yield* WorkflowGeometry.make(hidden)).links
      assert.deepStrictEqual(link?.path, Option.none())
      assert.deepStrictEqual([link?.from.nodeId, link?.to.nodeId], ["1", "2"])
    })
  )

  it.effect("has a group of rows, and in Nodes 2.0 each field of it", () =>
    Effect.gen(function* () {
      const view = yield* viewOf(stackOf([["ink.safetensors", 0.5, true]]), loraStack)
      const stackIn = Effect.fnUntraced(function* (look: Look.Look) {
        const node = yield* byId(yield* WorkflowGeometry.make(view, { look }), "1")
        const boxOf = (name: string) => Effect.map(widgetOf(node, name), ({ box }) => box)
        return [yield* boxOf("loras"), yield* boxOf("loras.0.lora_name"), yield* boxOf("loras.0.strength")] as const
      })
      const [all, name, strength] = yield* stackIn(Look.nodes2)
      const whole = Option.getOrThrow(all)
      for (const field of [Option.getOrThrow(name), Option.getOrThrow(strength)]) {
        assert.isBelow(field.height, whole.height)
        assert.deepStrictEqual(Geometry.union([whole, field]), whole)
      }
      const [row, ...fields] = yield* stackIn(Look.classic)
      assert.isTrue(Option.isSome(row))
      assert.deepStrictEqual(fields, [Option.none(), Option.none()])
    })
  )

  it.effect("has the sockets that a subgraph has on its panels", () =>
    Effect.gen(function* () {
      const file = {
        nodes: [{ id: 1, type: "sizes" }],
        definitions: {
          subgraphs: [
            {
              id: "sizes",
              name: "Sizes",
              inputNode: { id: -10, bounding: [0, 0, 120, 80] },
              outputNode: { id: -20, bounding: [800, 0, 120, 80] },
              inputs: [{ name: "size", type: "INT" }],
              outputs: [
                { name: "latent", type: "LATENT" },
                { name: "mask", type: "MASK" }
              ],
              ...fed(),
              links: [{ id: 5, origin_id: -10, origin_slot: 0, target_id: 2, target_slot: 0, type: "INT" }]
            }
          ]
        }
      }
      const view = yield* WorkflowView.makeInside(yield* open(file), yield* specs, "Sizes")
      const { nodes } = yield* WorkflowGeometry.make(view)
      const panels = Array.filter(nodes, ({ kind }) => kind === "Inputs" || kind === "Outputs")
      assert.deepStrictEqual(
        Array.map(panels, ({ inputs, outputs }) => [namesOf(inputs), namesOf(outputs)]),
        [
          [[], ["size"]],
          [["latent", "mask"], []]
        ]
      )
      for (const { inputs, outputs } of panels) {
        assert.isTrue(Array.every([...inputs, ...outputs], ({ at }) => Option.isSome(at)))
      }
    })
  )

  it.effect("has the groups, one that was saved with a side below zero too", () =>
    Effect.gen(function* () {
      const groups = [
        { title: "Sizes", bounding: [0, -80, 700, 300], color: "#aa8844" },
        { title: "Drawn from the right", bounding: [700, 400, -300, 200] }
      ]
      const geometry = yield* WorkflowGeometry.make(yield* viewOf({ ...fed(), groups }))
      assert.deepStrictEqual(geometry.groups, [
        { index: 0, title: "Sizes", color: "#aa8844", box: { x: 0, y: -80, width: 700, height: 300 } },
        { index: 1, title: "Drawn from the right", color: "#333355", box: { x: 400, y: 400, width: 300, height: 200 } }
      ])
    })
  )

  it.effect("fails where there is no picture", () =>
    Effect.gen(function* () {
      const view = yield* viewOf(fed())
      const error = yield* Effect.flip(WorkflowGeometry.make(view, { size: { width: 0, height: 100 } }))
      assert.instanceOf(error, WorkflowImage.DrawFailed)
      assert.include(error.reason, "no picture is 0 by 100 pixels")
    })
  )
})
