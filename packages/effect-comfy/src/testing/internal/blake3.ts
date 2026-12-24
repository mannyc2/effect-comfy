/**
 * BLAKE3, the hash ComfyUI's Assets API names files by, which neither
 * JavaScript nor Web Crypto has. Written for the short files of tests: it
 * holds the input whole and uses one thread. From the paper's reference
 * implementation (https://github.com/BLAKE3-team/BLAKE3).
 */
import { Array, pipe, String } from "effect"

const blockBytes = 64
const chunkBytes = 1024

const chunkStart = 1
const chunkEnd = 2
const parent = 4
const root = 8

const iv: ReadonlyArray<number> = [
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
]

// The order each round reads the words of the block in, from the one before.
const permutation = [2, 6, 3, 10, 7, 0, 4, 13, 1, 11, 12, 5, 9, 14, 15, 8]
const firstOrder: ReadonlyArray<number> = Array.range(0, 15)
const schedule = Array.scan(Array.range(1, 6), firstOrder, (order) =>
  Array.map(permutation, (index) => order.at(index) ?? 0)
)

// The words of the state each of a round's eight mixes takes: columns, then diagonals.
const mixes = [
  [0, 4, 8, 12],
  [1, 5, 9, 13],
  [2, 6, 10, 14],
  [3, 7, 11, 15],
  [0, 5, 10, 15],
  [1, 6, 11, 12],
  [2, 7, 8, 13],
  [3, 4, 9, 14]
] as const

/** A step of the tree, kept until it is known whether it is the last one, the root. */
interface Node {
  readonly chaining: ArrayLike<number>
  readonly block: Uint32Array
  readonly counter: number
  readonly length: number
  readonly flags: number
}

const rotate = (word: number, by: number): number => (word >>> by) | (word << (32 - by))

const compress = ({ block, chaining, counter, flags, length }: Node): Uint32Array => {
  const state = new Uint32Array(16)
  const at = (index: number): number => state.at(index) ?? 0
  state.set(chaining)
  state.set(iv.slice(0, 4), 8)
  state.set([counter, Math.floor(counter / 2 ** 32), length, flags], 12)
  for (const order of schedule) {
    for (const [index, [a, b, c, d]] of mixes.entries()) {
      for (const [offset, first, second] of [
        [0, 16, 12],
        [1, 8, 7]
      ] as const) {
        state[a] = at(a) + at(b) + (block.at(order.at(2 * index + offset) ?? 0) ?? 0)
        state[d] = rotate(at(d) ^ at(a), first)
        state[c] = at(c) + at(d)
        state[b] = rotate(at(b) ^ at(c), second)
      }
    }
  }
  return Uint32Array.from({ length: 8 }, (_, index) => at(index) ^ at(index + 8))
}

const wordsOf = (bytes: Uint8Array): Uint32Array => {
  const padded = new Uint8Array(blockBytes)
  padded.set(bytes)
  const view = new DataView(padded.buffer)
  return Uint32Array.from({ length: 16 }, (_, index) => view.getUint32(index * 4, true))
}

const chunkNode = (bytes: Uint8Array, counter: number): Node => {
  const blocks = Math.max(1, Math.ceil(bytes.length / blockBytes))
  const nodeAt = (index: number, chaining: ArrayLike<number>): Node => {
    const block = bytes.subarray(index * blockBytes, (index + 1) * blockBytes)
    const flags = (index === 0 ? chunkStart : 0) | (index === blocks - 1 ? chunkEnd : 0)
    return { chaining, block: wordsOf(block), counter, length: block.length, flags }
  }
  return Array.reduce(
    Array.makeBy(blocks - 1, (index) => index + 1),
    nodeAt(0, iv),
    (node, index) => (index < blocks ? nodeAt(index, compress(node)) : node)
  )
}

// A tree over the chunks: the left side has the most that is a power of two
// and leaves some for the right.
const treeOf = (bytes: Uint8Array, counter: number): Node => {
  if (bytes.length <= chunkBytes) {
    return chunkNode(bytes, counter)
  }
  const chunks = Math.ceil(bytes.length / chunkBytes)
  const left = 2 ** Math.floor(Math.log2(chunks - 1))
  const block = new Uint32Array(16)
  block.set(compress(treeOf(bytes.subarray(0, left * chunkBytes), counter)))
  block.set(compress(treeOf(bytes.subarray(left * chunkBytes), counter + left)), 8)
  return { chaining: iv, block, counter: 0, length: blockBytes, flags: parent }
}

/** The BLAKE3 digest of `bytes`, in 64 lowercase hex digits. */
export const blake3 = (bytes: Uint8Array): string => {
  const node = treeOf(bytes, 0)
  const digest = new DataView(new ArrayBuffer(32))
  for (const [index, word] of compress({ ...node, counter: 0, flags: node.flags | root }).entries()) {
    digest.setUint32(index * 4, word, true)
  }
  return pipe(
    Array.fromIterable(new Uint8Array(digest.buffer)),
    Array.map((byte) => String.padStart(byte.toString(16), 2, "0")),
    Array.join("")
  )
}
