interface RankedSearchOptions {
  signal: AbortSignal
  search(): Promise<boolean | void>
  candidates(): string[]
  canVisit(): boolean
  visit(url: string): Promise<unknown>
  visitBatch?(urls: string[]): Promise<number>
}

export interface RankedSearchResult {
  searchSucceeded: boolean
  attempted: number
}

export async function searchThenVisitRanked(
  options: RankedSearchOptions,
): Promise<RankedSearchResult> {
  options.signal.throwIfAborted()

  const succeeded = await options.search()

  options.signal.throwIfAborted()

  if (succeeded !== true) {
    return {
      searchSucceeded: false,
      attempted: 0,
    }
  }

  const urls = [...new Set(options.candidates())]
    .slice(0, 3)

  let attempted = 0

  if (options.visitBatch) {
    const count = await options.visitBatch(urls)

    options.signal.throwIfAborted()

    return {
      searchSucceeded: true,
      attempted: Math.max(
        0,
        Math.min(urls.length, count),
      ),
    }
  }

  for (const url of urls) {
    options.signal.throwIfAborted()

    if (!options.canVisit()) break

    await options.visit(url)
    attempted++
  }

  options.signal.throwIfAborted()

  return {
    searchSucceeded: true,
    attempted,
  }
}
