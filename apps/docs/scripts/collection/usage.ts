/** What people set the inputs of a class to, counted over the collection. */
import { Array, Number, Option, Predicate, Record } from "effect"
import type { Usage } from "../../src/data/Collection.ts"
import { type Api, valueOf } from "../../src/estimate/settings.ts"

const counted: ReadonlyArray<readonly [classType: string, inputs: ReadonlyArray<string>]> = [
  ["KSampler", ["steps", "cfg", "sampler_name", "scheduler", "denoise"]],
  ["KSamplerSelect", ["sampler_name"]],
  ["BasicScheduler", ["steps", "scheduler"]],
  ["CFGGuider", ["cfg"]],
  ["FluxGuidance", ["guidance"]],
  ["EmptyLatentImage", ["width", "height", "batch_size"]],
  ["EmptySD3LatentImage", ["width", "height", "batch_size"]],
  ["LoraLoaderModelOnly", ["strength_model"]],
  ["ModelSamplingAuraFlow", ["shift"]],
  ["ModelSamplingSD3", ["shift"]]
]

const isCounted = (value: unknown): value is string | number | boolean =>
  Predicate.isString(value) || Predicate.isNumber(value) || Predicate.isBoolean(value)

export const usageIn = (workflows: ReadonlyArray<Api>): ReadonlyArray<Usage> =>
  Array.flatMap(counted, ([classType, inputs]) =>
    Array.flatMap(inputs, (input): ReadonlyArray<Usage> => {
      const values = Array.flatMap(workflows, (api) =>
        Array.getSomes(
          Array.map(
            Array.filter(Record.toEntries(api), ([, node]) => node.class_type === classType),
            ([id]) => Option.filter(valueOf(api, id, input), (each) => isCounted(each))
          )
        )
      )
      const groups = Record.values(Array.groupBy(values, (value) => `${value}`))
      return values.length === 0
        ? []
        : [
            {
              classType,
              input,
              values: Array.sortWith(
                Array.map(groups, (same) => ({ value: Array.headNonEmpty(same), count: same.length })),
                ({ count }) => -count,
                Number.Order
              )
            }
          ]
    })
  )
