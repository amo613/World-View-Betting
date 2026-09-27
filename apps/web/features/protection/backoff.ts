// The web client's answer to 429 (spec 0020 AC-18): background loads wait for
// `Retry-After` and try again without any visible error, keeping the data they have;
// a user action shows one plain notice with the wait time and never retries itself.

/** The wait a 429 asks for, in whole seconds (1 to 60); null for any other status. */
export function retryAfterSecs(res: Response): number | null {
  if (res.status !== 429) return null;
  const n = Math.ceil(Number(res.headers.get("retry-after")));
  return Number.isFinite(n) && n > 0 ? Math.min(n, 60) : 1;
}

const wait = (ms: number, signal?: AbortSignal | null) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });

/** A background GET: on 429 it waits `Retry-After` and tries again (at most twice);
 * the last answer is returned as is, so a caller that ignores non ok answers keeps
 * its data. An abort during the wait rejects like an aborted fetch. */
export async function backgroundFetch(
  input: string,
  init?: RequestInit,
  fetcher: typeof fetch = fetch,
): Promise<Response> {
  let res = await fetcher(input, init);
  for (let retry = 0; retry < 2; retry++) {
    const secs = retryAfterSecs(res);
    if (secs === null) return res;
    await wait(secs * 1000, init?.signal);
    res = await fetcher(input, init);
  }
  return res;
}
