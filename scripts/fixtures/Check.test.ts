/**
 * What `fixtures:update --check` reports, against the recordings on disk:
 * every change to what ComfyUI sent, and nothing for what timing alone
 * changes between two runs.
 */
import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, HashMap, Path, Record, Schema } from "effect"
import { root, Transcript } from "../../packages/effect-comfy/test/recorded/Recording.ts"
import { changes, filesIn, RecordingChanged, transcriptChanges } from "./Check.ts"

const TranscriptJson = Schema.fromJsonString(Transcript)

// The files of the recording of ComfyUI `version`, by their path in its folder.
const recording = Effect.fnUntraced(function* (version: string) {
  const path = yield* Path.Path
  return yield* filesIn(path.join(yield* path.fromFileUrl(root), version))
})

const file = (files: HashMap.HashMap<string, Uint8Array>, name: string) => Effect.fromOption(HashMap.get(files, name))

const transcriptIn = Effect.fnUntraced(function* (files: HashMap.HashMap<string, Uint8Array>, scenario: string) {
  const bytes = yield* file(files, `transcripts/${scenario}.json`)
  return yield* Schema.decodeEffect(TranscriptJson)(new TextDecoder().decode(bytes))
})

// `files`, with the transcript of its scenario replaced by `transcript`.
const withTranscript = Effect.fnUntraced(function* (
  files: HashMap.HashMap<string, Uint8Array>,
  transcript: Transcript
) {
  const text = yield* Schema.encodeEffect(TranscriptJson)(transcript)
  return HashMap.set(files, `transcripts/${transcript.scenario}.json`, new TextEncoder().encode(text))
})

layer(NodeServices.layer)("fixtures:update --check", (it) => {
  it.effect("finds nothing in the recording it replaces", () =>
    Effect.gen(function* () {
      const files = yield* recording("0.46.4")
      assert.deepStrictEqual(yield* changes(files, files), [])
      const assets = yield* recording("0.48.0-assets")
      assert.deepStrictEqual(yield* changes(assets, assets), [])
    })
  )

  it.effect("lets timing change how many progress messages a scenario got", () =>
    Effect.gen(function* () {
      const files = yield* recording("0.46.4")
      const transcript = yield* transcriptIn(files, "interrupt")
      // The messages the same interrupted prompt got in 0.46.0's run: two
      // more progress messages, as it happened.
      const { frames } = yield* transcriptIn(yield* recording("0.46.0"), "interrupt")
      assert.notDeepEqual(frames, transcript.frames)
      assert.deepStrictEqual(yield* changes(files, yield* withTranscript(files, { ...transcript, frames })), [])
    })
  )

  it.effect("finds a new message type, or a message with other keys", () =>
    Effect.gen(function* () {
      const files = yield* recording("0.46.4")
      const transcript = yield* transcriptIn(files, "success")
      const after = yield* withTranscript(files, {
        ...transcript,
        frames: [...transcript.frames, { type: "progress_text", data: { nodeId: "3", text: "" } }]
      })
      assert.deepStrictEqual(yield* changes(files, after), ["transcripts/success.json: other frames"])
    })
  )

  it.effect("finds an answer that changed during a scenario", () =>
    Effect.gen(function* () {
      const files = yield* recording("0.46.4")
      const transcript = yield* transcriptIn(files, "interrupt")
      const after = yield* withTranscript(files, {
        ...transcript,
        exchanges: Array.map(transcript.exchanges, (exchange) =>
          exchange.name === "interrupt the running prompt"
            ? { ...exchange, response: { ...exchange.response, status: 409 } }
            : exchange
        )
      })
      assert.deepStrictEqual(yield* changes(files, after), ["transcripts/interrupt.json: other exchanges"])
    })
  )

  it.effect("finds a request a scenario no longer makes", () =>
    Effect.gen(function* () {
      const files = yield* recording("0.46.4")
      const transcript = yield* transcriptIn(files, "interrupt")
      const after = yield* withTranscript(files, {
        ...transcript,
        exchanges: Array.filter(transcript.exchanges, (exchange) => exchange.name !== "queue after the delete")
      })
      assert.deepStrictEqual(yield* changes(files, after), ["transcripts/interrupt.json: other exchanges"])
    })
  )

  it.effect("finds other prompts queued", () =>
    Effect.gen(function* () {
      const files = yield* recording("0.46.4")
      const transcript = yield* transcriptIn(files, "success")
      const after = yield* withTranscript(files, { ...transcript, prompts: Record.map(transcript.prompts, () => ({})) })
      assert.deepStrictEqual(yield* changes(files, after), ["transcripts/success.json: other prompts"])
    })
  )

  it.effect("finds keys present only in one transcript or with other values", () =>
    Effect.gen(function* () {
      const files = yield* recording("0.46.4")
      const transcript = yield* transcriptIn(files, "success")
      const withExtra = { ...transcript, extra: "value" }
      assert.deepStrictEqual(transcriptChanges(transcript, withExtra), ["extra"])
      assert.deepStrictEqual(transcriptChanges(withExtra, transcript), ["extra"])
      assert.deepStrictEqual(
        transcriptChanges(transcript, { ...transcript, description: "other", clientId: "other" }),
        ["description", "clientId"]
      )
      assert.strictEqual(new RecordingChanged({ changes: ["http.json: other bytes"] }).message, "1 file changed")
      assert.strictEqual(
        new RecordingChanged({ changes: ["http.json: other bytes", "manifest.json: other bytes"] }).message,
        "2 files changed"
      )
    })
  )

  it.effect("compares every other file byte for byte", () =>
    Effect.gen(function* () {
      const files = yield* recording("0.46.4")
      const http = yield* file(files, "http.json")
      const shorter: Uint8Array = http.subarray(0, -1)
      const after = files.pipe(
        HashMap.set("http.json", shorter),
        HashMap.remove("images/fixture_00001_.png"),
        HashMap.set("images/fixture_00002_.png", shorter)
      )
      assert.deepStrictEqual(yield* changes(files, after), [
        "http.json: other bytes",
        "images/fixture_00001_.png: no longer recorded",
        "images/fixture_00002_.png: new"
      ])
    })
  )
})
