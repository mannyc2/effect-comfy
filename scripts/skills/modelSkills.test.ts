import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, FileSystem, Order, Path, Record, String } from "effect"
import { allInOne, read, render, SkillFault } from "./modelSkills.ts"

const markdown = (metadata: ReadonlyArray<string>, description = "Write a prompt for Ink 1, a picture model.") =>
  Array.join(
    [
      "---",
      "name: ink-1",
      `description: ${description}`,
      "license: MIT",
      "metadata:",
      ...metadata,
      "---",
      "",
      "Write."
    ],
    "\n"
  )

const facts = ['  version: "1"', "  since: 1.0.0", "  model-files: ink 1", "  makes: image", "  writes: prose"]

layer(NodeServices.layer)("the skills", (it) => {
  it.effect("have given every file that is made of them: `bun run skills:update` writes them anew", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const files = render(yield* read("."))
      yield* Effect.forEach(Record.toEntries(files), ([file, text]) =>
        Effect.map(fs.readFileString(file), (onDisk) => assert.strictEqual(onDisk, text, file))
      )
      const folder = path.join("skills", allInOne)
      assert.deepStrictEqual(
        Array.sort(
          Array.filter(yield* fs.readDirectory(folder, { recursive: true }), (file) => file !== "references"),
          Order.String
        ),
        Array.sort(
          Array.map(
            Array.filter(Record.keys(files), (file) => String.startsWith(file, folder)),
            (file) => path.relative(folder, file)
          ),
          Order.String
        )
      )
    })
  )

  it.effect.each<readonly [what: string, files: Readonly<Record<string, string>>, says: RegExp]>([
    [
      "a fact that is missing",
      { "SKILL.md": markdown([...facts.slice(1), "  source: Our own words."]) },
      /^skills\/ink-1: its header's metadata lacks version$/
    ],
    [
      "words of others without their license",
      { "SKILL.md": markdown([...facts, "  source: https://example.com/guide"]) },
      /LICENSE/
    ],
    [
      "a license without the address of the words",
      { "SKILL.md": markdown([...facts, "  source: Our own words."]), LICENSE: "MIT" },
      /LICENSE/
    ],
    [
      "a description that does not name the model first",
      { "SKILL.md": markdown([...facts, "  source: Our own words."], "Prompts for Ink 1.") },
      /Write a prompt for/
    ],
    [
      "praise without a source",
      {
        "SKILL.md": markdown(
          [...facts, "  source: Our own words."],
          "Write a prompt for Ink 1, a picture model. Good at ink."
        )
      },
      /good-at-source/
    ]
  ])("are refused with %s", ([, files, says]) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped()
      yield* fs.makeDirectory(path.join(root, "skills/ink-1"), { recursive: true })
      yield* Effect.forEach(Record.toEntries(files), ([file, text]) =>
        fs.writeFileString(path.join(root, "skills/ink-1", file), text)
      )
      const fault = yield* Effect.flip(read(root))
      assert.instanceOf(fault, SkillFault)
      assert.match(fault.message, says)
    })
  )
})
