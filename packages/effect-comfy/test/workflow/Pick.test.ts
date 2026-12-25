import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Record, Schema } from "effect"
import { Samples } from "../../src/testing/index.ts"
import { EditorWorkflow } from "../../src/workflow/index.ts"

const toJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))

/** The part of a file with these nodes, and these of its groups. */
const pick = (file: unknown, nodes: ReadonlyArray<string>, groups: ReadonlyArray<number> = []) =>
  Effect.map(EditorWorkflow.decode(file), (editor) => EditorWorkflow.pick(editor, { nodes, groups }))

// A subgraph that holds one node of each of these types.
const subgraph = (id: string, types: ReadonlyArray<string>) => ({
  id,
  name: id,
  nodes: Array.map(types, (type, index) => ({ id: 100 + index, type }))
})

describe("EditorWorkflow.pick", () => {
  it.effect("keeps the links between the nodes it takes, and cuts the others", () =>
    Effect.gen(function* () {
      const { links, nodes } = yield* pick(Samples.txt2imgEditor, ["3", "4"])
      assert.deepStrictEqual(links, [[1, 4, 0, 3, 0, "MODEL"]])
      const [sampler, loader, ...others] = nodes
      assert.deepStrictEqual(others, [])
      assert.deepStrictEqual(
        Array.map(sampler?.inputs ?? [], ({ link, name }) => [name, link]),
        [
          ["model", 1],
          ["positive", null],
          ["negative", null],
          ["latent_image", null],
          ["seed", null]
        ]
      )
      assert.deepStrictEqual(
        Array.map([...(sampler?.outputs ?? []), ...(loader?.outputs ?? [])], (output) => [output.name, output.links]),
        [
          ["LATENT", []],
          ["MODEL", [1]],
          ["CLIP", []],
          ["VAE", []]
        ]
      )
      // All else a node has stays.
      assert.deepStrictEqual(sampler?.["pos"], [863, 186])
      assert.deepStrictEqual(sampler?.widgets_values, [156680208700286, "randomize", 20, 8, "euler", "normal", 1])
    })
  )

  it.effect("takes of a subgraph how it looks, and nothing that an extension keeps with it", () =>
    Effect.gen(function* () {
      const reroutes = [{ id: 1, pos: [0, 0], linkIds: [] }]
      const extra = { workflowRendererVersion: "Vue", reroutes, chat: "secret" }
      const { definitions } = yield* pick(
        {
          nodes: [{ id: 1, type: "a" }],
          definitions: { subgraphs: [{ ...subgraph("a", ["b"]), extra }, subgraph("b", [])] }
        },
        ["1"]
      )
      assert.deepStrictEqual(
        Array.map(definitions?.subgraphs ?? [], (each) => each["extra"]),
        [{ workflowRendererVersion: "Vue", reroutes }, undefined]
      )
    })
  )

  it.effect("takes over nothing else of the workflow", () =>
    Effect.gen(function* () {
      const part = yield* pick(
        {
          id: "secret",
          revision: 3,
          version: 0.4,
          last_node_id: 9,
          last_link_id: 9,
          secret: 1,
          config: { secret: 1 },
          models: [{ name: "secret" }],
          nodes: [
            { id: 1, type: "Note", widgets_values: ["shown"] },
            { id: 2, type: "secret" }
          ],
          links: [[1, 2, 0, 2, 0, "secret"]],
          floatingLinks: [{ id: 2, type: "secret" }],
          groups: [
            { title: "secret", bounding: [0, 0, 9, 9] },
            { title: "Notes", bounding: [0, 0, 9, 9] }
          ],
          definitions: { subgraphs: [subgraph("secret", [])], secret: 1 },
          extra: {
            ds: { scale: 1, offset: [0, 0] },
            frontendVersion: "1.61.13",
            workflowRendererVersion: "Vue-corrected",
            prompt: { 1: { class_type: "secret" } },
            "effect-comfy": { params: { secret: { input: "2.text" } } },
            groupNodes: { secret: { nodes: [] } },
            linkPresentation: { 1: { label: "secret" } }
          }
        },
        ["1"],
        [1]
      )
      assert.deepStrictEqual(part, {
        version: 0.4,
        last_node_id: 9,
        last_link_id: 9,
        nodes: [{ id: 1, type: "Note", widgets_values: ["shown"] }],
        links: [],
        groups: [{ title: "Notes", bounding: [0, 0, 9, 9] }],
        definitions: { subgraphs: [] },
        extra: { frontendVersion: "1.61.13", workflowRendererVersion: "Vue-corrected", linkPresentation: {} }
      })
      assert.notInclude(yield* toJson(part), "secret")
    })
  )

  it.effect("keeps the subgraphs that the nodes are made of, all the way down", () =>
    Effect.gen(function* () {
      const file = {
        nodes: [
          { id: 1, type: "outer" },
          { id: 2, type: "other" }
        ],
        definitions: {
          subgraphs: [
            subgraph("other", ["inner"]),
            subgraph("outer", ["KSampler", "middle"]),
            subgraph("inner", ["VAEDecode"]),
            // One from elsewhere can have those it uses in a list of its own.
            {
              ...subgraph("middle", ["deep"]),
              definitions: { subgraphs: [subgraph("deep", []), subgraph("spare", [])] }
            }
          ]
        }
      }
      const subgraphsIn = Effect.fnUntraced(function* (node: string) {
        const { definitions } = yield* pick(file, [node])
        return Array.map(definitions?.subgraphs ?? [], (each) => [each.id, Record.has(each, "definitions")])
      })
      assert.deepStrictEqual(yield* subgraphsIn("1"), [
        ["outer", false],
        ["middle", false],
        ["deep", false]
      ])
      assert.deepStrictEqual(yield* subgraphsIn("2"), [
        ["other", false],
        ["inner", false]
      ])
    })
  )

  it.effect("keeps what a legacy group node is made of", () =>
    Effect.gen(function* () {
      const { extra } = yield* pick(
        {
          nodes: [
            { id: 1, type: "workflow/Sample" },
            { id: 2, type: "workflow>Save" }
          ],
          extra: {
            groupNodes: {
              Sample: { nodes: [{ type: "KSampler" }, { type: "workflow>Decode" }] },
              Decode: { nodes: [{ type: "VAEDecode" }] },
              Save: { nodes: [{ type: "SaveImage" }] }
            }
          }
        },
        ["1"]
      )
      assert.deepStrictEqual(extra, {
        groupNodes: {
          Sample: { nodes: [{ type: "KSampler" }, { type: "workflow>Decode" }] },
          Decode: { nodes: [{ type: "VAEDecode" }] }
        }
      })
    })
  )

  it.effect("keeps the reroute dots and the names of the links it keeps, in either version", () =>
    Effect.gen(function* () {
      const nodes = [
        { id: 1, type: "LoadImage", outputs: [{ name: "IMAGE", type: "IMAGE", links: [1, 2] }] },
        { id: 2, type: "SaveImage", inputs: [{ name: "images", type: "IMAGE", link: 1 }] },
        { id: 3, type: "SaveImage", inputs: [{ name: "images", type: "IMAGE", link: 2 }] }
      ]
      const dots = [
        { id: 1, pos: [10, 10], linkIds: [1, 2], floating: { slotType: "output" } },
        { id: 2, parentId: 1, pos: [20, 20], linkIds: [1] },
        { id: 3, parentId: 1, pos: [30, 30], linkIds: [2] },
        // One that is damaged goes without the others.
        { id: 4, pos: [40, 40], linkIds: "1" }
      ]
      const kept = [
        { id: 1, pos: [10, 10], linkIds: [1] },
        { id: 2, parentId: 1, pos: [20, 20], linkIds: [1] }
      ]
      const old = yield* pick(
        {
          version: 0.4,
          nodes,
          links: [
            [1, 1, 0, 2, 0, "IMAGE"],
            [2, 1, 0, 3, 0, "IMAGE"]
          ],
          extra: {
            reroutes: dots,
            linkExtensions: [null, { id: 1, parentId: 2 }, { id: 2, parentId: 3 }],
            linkPresentation: { 1: { hidden: true, label: "to save" }, 2: { hidden: true } }
          }
        },
        ["1", "2"]
      )
      assert.deepStrictEqual(old.links, [[1, 1, 0, 2, 0, "IMAGE"]])
      assert.deepStrictEqual(old.extra, {
        reroutes: kept,
        linkExtensions: [{ id: 1, parentId: 2 }],
        linkPresentation: { 1: { hidden: true, label: "to save" } }
      })
      const link = { id: 1, origin_id: 1, origin_slot: 0, target_id: 2, target_slot: 0, type: "IMAGE", parentId: 2 }
      const current = yield* pick(
        {
          version: 1,
          state: { lastNodeId: 3 },
          nodes,
          links: [link, { ...link, id: 2, target_id: 3 }],
          reroutes: dots
        },
        ["1", "2"]
      )
      assert.deepStrictEqual(current.links, [link])
      assert.deepStrictEqual(current["reroutes"], kept)
      assert.deepStrictEqual(current["state"], { lastNodeId: 3 })
    })
  )
})
