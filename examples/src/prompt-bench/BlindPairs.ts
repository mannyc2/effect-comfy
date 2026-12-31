/**
 * Blind human A/B comparison pairs: randomizes which arm sits on the left or
 * right, writes a standalone HTML review page with a separate answer key, and
 * scores returned votes with `Compare.scores`.
 */
import { Array, Effect, FileSystem, Option, Path, Record, Schema, String } from "effect"
import { Base64 } from "effect/encoding"
import { Artifact, Compare, type Report } from "effect-comfy/eval"

export const Side = Schema.Literals(["baseline", "candidate"])
export type Side = typeof Side.Type

export const BlindEntry = Schema.Struct({
  pairId: Schema.String,
  caseId: Schema.String,
  trialId: Schema.String,
  request: Schema.String,
  left: Side,
  right: Side
})
export type BlindEntry = typeof BlindEntry.Type

export const BlindKey = Schema.Struct({
  baseline: Schema.String,
  candidate: Schema.String,
  seed: Schema.Int,
  entries: Schema.Array(BlindEntry)
})
export type BlindKey = typeof BlindKey.Type

export const Vote = Schema.Literals(["left", "right", "tie"])
export type Vote = typeof Vote.Type

export const Votes = Schema.Record(Schema.String, Vote)
export type Votes = typeof Votes.Type

// Deterministic 32-bit FNV-1a hash + mix so pair flips are reproducible from a seed.
const flipOf = (seed: number, key: string): boolean => {
  let hash = (0x811c9dc5 ^ seed) >>> 0
  for (let i = 0; i < key.length; i++) {
    hash ^= Option.getOrElse(String.charCodeAt(key, i), () => 0)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return (hash & 1) === 1
}

const escapeHtml = (text: string): string =>
  String.replace(
    String.replace(String.replace(String.replace(text, /&/gu, "&amp;"), /</gu, "&lt;"), />/gu, "&gt;"),
    /"/gu,
    "&quot;"
  )

const dataUrl = (mediaType: string, bytes: Uint8Array): string => `data:${mediaType};base64,${Base64.encode(bytes)}`

/**
 * Builds randomized blind pairs for every case/trial where both `baseline` and
 * `candidate` produced an image artifact, and writes:
 * - `review.html`: standalone blind reviewer page (no arm names or labels)
 * - `key.json`: separate mapping from `pairId` to which side was baseline vs candidate
 */
export const exportBlindReview = Effect.fnUntraced(function* (options: {
  readonly report: Report.Report
  readonly requests: Readonly<Record<string, string>>
  readonly baseline: string
  readonly candidate: string
  readonly outDir: string
  readonly seed?: number | undefined
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const seed = options.seed ?? 1
  const baseCells = Array.filter(options.report.cells, (cell) => cell.armId === options.baseline)
  const candCells = Array.filter(options.report.cells, (cell) => cell.armId === options.candidate)
  const candMap: Readonly<Record<string, Report.Cell>> = Record.fromIterableWith(
    candCells,
    (cell) => [`${cell.caseId}::${cell.trialId}`, cell] as const
  )

  const entries: Array<BlindEntry> = []
  const cards: Array<string> = []
  let index = 0
  for (const base of baseCells) {
    const pairKey = `${base.caseId}::${base.trialId}`
    const cand = Record.get(candMap, pairKey)
    const artBase = Array.head(base.artifacts)
    const artCand = Option.flatMap(cand, (cell) => Array.head(cell.artifacts))
    if (Option.isNone(artBase) || Option.isNone(artCand)) {
      continue
    }
    const pairId = `pair-${String.padStart(`${++index}`, 3, "0")}`
    const flipped = flipOf(seed, pairKey)
    const left: Side = flipped ? "candidate" : "baseline"
    const right: Side = flipped ? "baseline" : "candidate"
    const request = Option.getOrElse(Record.get(options.requests, base.caseId), () => base.caseId)
    entries.push({ pairId, caseId: base.caseId, trialId: base.trialId, request, left, right })

    const [bytesBase, bytesCand] = yield* Effect.all([Artifact.get(artBase.value), Artifact.get(artCand.value)], {
      concurrency: 2
    })
    const leftSrc = flipped ? dataUrl(artCand.value.mediaType, bytesCand) : dataUrl(artBase.value.mediaType, bytesBase)
    const rightSrc = flipped ? dataUrl(artBase.value.mediaType, bytesBase) : dataUrl(artCand.value.mediaType, bytesCand)
    cards.push(
      `<section class="pair" data-pair="${escapeHtml(pairId)}">` +
        `<h2>${escapeHtml(pairId)}</h2>` +
        `<p class="request">${escapeHtml(request)}</p>` +
        `<div class="imgs"><figure><img src="${leftSrc}" alt="Left"><figcaption>Left</figcaption></figure>` +
        `<figure><img src="${rightSrc}" alt="Right"><figcaption>Right</figcaption></figure></div>` +
        `<div class="pick">` +
        `<label><input type="radio" name="${escapeHtml(pairId)}" value="left"> Left</label>` +
        `<label><input type="radio" name="${escapeHtml(pairId)}" value="tie"> Tie</label>` +
        `<label><input type="radio" name="${escapeHtml(pairId)}" value="right"> Right</label>` +
        `</div></section>`
    )
  }

  const key: BlindKey = { baseline: options.baseline, candidate: options.candidate, seed, entries }
  const html =
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Blind prompt review</title>' +
    "<style>body{font-family:system-ui,sans-serif;max-width:1100px;margin:2rem auto;padding:0 1rem;background:#111;color:#eee}" +
    ".pair{border:1px solid #333;border-radius:10px;padding:1rem;margin:1.5rem 0;background:#1a1a1a}" +
    ".imgs{display:grid;grid-template-columns:1fr 1fr;gap:1rem}figure{margin:0}img{width:100%;border-radius:6px}" +
    ".pick{display:flex;gap:1.5rem;margin-top:1rem}button{padding:.6rem 1.2rem;font-size:1rem}</style></head><body>" +
    "<h1>Blind A/B Review</h1>" +
    `<p>${entries.length} pairs. Pick the picture that better matches the request, then export votes as JSON.</p>` +
    Array.join(cards, "\n") +
    '<p><button id="export">Copy votes JSON</button></p><pre id="out"></pre>' +
    "<script>document.getElementById('export').onclick=()=>{const v={};for(const s of document.querySelectorAll('.pair')){" +
    "const id=s.dataset.pair;const c=s.querySelector('input:checked');if(c)v[id]=c.value;}" +
    "const t=JSON.stringify(v,null,2);document.getElementById('out').textContent=t;" +
    "navigator.clipboard?.writeText(t).catch(()=>{});};</script></body></html>"

  yield* fs.makeDirectory(options.outDir, { recursive: true })
  const htmlPath = path.join(options.outDir, "review.html")
  const keyPath = path.join(options.outDir, "key.json")
  const encodedKey = yield* Schema.encodeEffect(Schema.fromJsonString(BlindKey, { space: 2 }))(key)
  yield* Effect.all([fs.writeFileString(htmlPath, html), fs.writeFileString(keyPath, `${encodedKey}\n`)], {
    concurrency: 2
  })
  return { htmlPath, keyPath, key }
})

/**
 * Unblinds human votes against `key` and compares baseline vs candidate using
 * `Compare.scores` (1 = preferred, 0.5 = tie, 0 = other side preferred).
 */
export const scoreVotes = (
  key: BlindKey,
  votes: Votes
): {
  readonly comparison: Compare.Numbers
  readonly wins: {
    readonly baseline: number
    readonly candidate: number
    readonly tie: number
    readonly unvoted: number
  }
} => {
  const baseRows: Array<Compare.Scored> = []
  const candRows: Array<Compare.Scored> = []
  let baselineWins = 0
  let candidateWins = 0
  let ties = 0
  let unvoted = 0
  for (const entry of key.entries) {
    const picked = Record.get(votes, entry.pairId)
    if (Option.isNone(picked)) {
      unvoted++
      baseRows.push({ caseId: entry.caseId, trialId: entry.trialId, score: "unscored" })
      candRows.push({ caseId: entry.caseId, trialId: entry.trialId, score: "unscored" })
      continue
    }
    if (picked.value === "tie") {
      ties++
      baseRows.push({ caseId: entry.caseId, trialId: entry.trialId, score: 0.5 })
      candRows.push({ caseId: entry.caseId, trialId: entry.trialId, score: 0.5 })
      continue
    }
    const winner: Side = picked.value === "left" ? entry.left : entry.right
    if (winner === "candidate") {
      candidateWins++
      baseRows.push({ caseId: entry.caseId, trialId: entry.trialId, score: 0 })
      candRows.push({ caseId: entry.caseId, trialId: entry.trialId, score: 1 })
    } else {
      baselineWins++
      baseRows.push({ caseId: entry.caseId, trialId: entry.trialId, score: 1 })
      candRows.push({ caseId: entry.caseId, trialId: entry.trialId, score: 0 })
    }
  }
  return {
    comparison: Compare.scores(baseRows, candRows),
    wins: { baseline: baselineWins, candidate: candidateWins, tie: ties, unvoted }
  }
}
