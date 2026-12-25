import { AsyncResult } from "effect/reactivity"
import { Router } from "effect/ui"

/** A link to a part of a page finds it only once the page is there. Until then the navigation isn't over. */
export const untilRead = (page: AsyncResult.AsyncResult<unknown, unknown>) =>
  AsyncResult.isInitial(page) && Router.unsettled
