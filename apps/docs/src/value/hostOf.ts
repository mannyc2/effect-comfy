import { Result } from "effect"
import { Url } from "effect/http"

/** Whose site a link leads to. Workflows name them, and anyone can write a workflow. */
export const hostOf = (href: string): string =>
  Result.match(Url.fromString(href), { onFailure: () => href, onSuccess: ({ host }) => host })
