/** Where a file goes that someone opens: to a page of its own, unless the page that they are on does something with it. */
import { DocsRoute } from "../routes.ts"

export const leadsTo = (route: DocsRoute, id: string): DocsRoute =>
  DocsRoute.guards.Picture(route)
    ? DocsRoute.Picture({ search: { of: id } })
    : DocsRoute.guards.Tools(route)
      ? DocsRoute.Tools({ search: { file: id } })
      : DocsRoute.Yours({ search: { file: id } })

/** The opened workflow that a page shows, by what it is called on the shelf. */
export const shownOn = (route: DocsRoute): string | undefined =>
  DocsRoute.guards.Picture(route)
    ? route.search.of
    : DocsRoute.guards.Tools(route) || DocsRoute.guards.Yours(route)
      ? route.search.file
      : undefined
