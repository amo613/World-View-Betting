// Devnet acceptance for the event paths of spec 0017 (acceptance Part 3, steps 6, 10,
// 11, 12, 16, 17 and, with --flights, 18), against the running engine:
//   H  two keys: a proposal without the oracle's attestation is refused; the keeper
//      halts but cannot reopen (only the admin can); the agent's proposal finalizes
//   I1 a scheduled event market closes 5 minutes before the start; a start moved
//      earlier halts trading at once
//   I2 a cancelled event voids its `void` market with reason 6
//   I3 a cancelled event proposes No on its `resolve_no` yes/no market
//   I4 `resolve_no` on a three outcome market is refused at publishing
//   J  a poll market halts at publication and proposes early, then finalizes
//   K  no proposal: the source never has a record; after the grace the market voids
//      as non resolvable (the engine must run with KEEPER_GRACE_SECS=600)
//   L  a user hint on a free form market is fetched, checked and noted; the agent's
//      early check on the hint alone escalates instead of proposing
//   M  an attention market with a "first observed" mark proposes early and finalizes
//   N  (--flights) a flights market resolves from the median of adsb.lol, adsb.fi and
//      OpenSky, matching this script's own median of the three at resolve time
// Short windows for the run (challenge 120 s, dispute 300 s), restored afterwards.
// About 20 minutes (N adds an hour): a compact timeline in which every pool still keeps
// the 10 minutes of trading the engine asks when it opens it (publish.rs).
//   KEEPER_GRACE_SECS=600 in the engine, then:
//   npx tsx --tsconfig apps/web/tsconfig.json scripts/e2e-events.ts [--flights] [--no-grace]
// --no-grace skips K, for a run against an engine on its normal 24 hour grace (a
// shorter grace would void every live market that is waiting in its grace).
import { randomBytes } from "node:crypto";
import { Keypair } from "@solana/web3.js";
import { sql } from "drizzle-orm";
import { admin, env, loadKeypair, sendTx, sleep } from "./lib";
import {
  HOLD_KIND,
  MARKET_STATUS,
  POOL_CONFIG,
  VOID_REASON,
} from "../packages/domain/src/program/constants";
import {
  proposeOutcomeIx,
  suspendMarketIx,
  unsuspendMarketIx,
} from "../packages/domain/src/program/client";
import { getDb } from "../apps/web/lib/db";
import { getProgram } from "../apps/web/lib/solana";
import { submitHint } from "../apps/web/features/resolution/hints";
import { marketIdForDraft } from "../apps/web/features/market-create/oracle";
import {
  Stop,
  chainMarket,
  check,
  conn,
  createAndPublish,
  failureCount,
  mint,
  must,
  nowSecs,
  patiently,
} from "./e2e-lib";
import {
  awaitMarket,
  awaitProposal,
  awaitPublished,
  openSystemMarket,
  panel,
  setWindows,
} from "./e2e-optimistic-lib";

const program = getProgram();
const run = randomBytes(2).toString("hex");
const MIN = 60;

async function refused(what: string, send: () => Promise<unknown>): Promise<string> {
  try {
    await send();
    check(false, what, "the transaction went through");
    return "";
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    check(true, what, msg.split("\n")[0]!.slice(0, 160));
    return msg;
  }
}

async function scheduledEvent(title: string, startsAt: number): Promise<string> {
  const rows = (
    await getDb().execute(sql`
      insert into scheduled_events (kind, title, starts_at, source, external_ref, status, country)
      values ('match', ${title}, to_timestamp(${startsAt}), 'e2e', ${`${run}:${title}`}, 'scheduled', 'US')
      returning id::text as id`)
  ).rows as { id: string }[];
  return rows[0]!.id;
}

async function draftOf(marketId: bigint): Promise<{ status: string; error: string | null }> {
  const draftId = marketId - (1n << 52n);
  const r = (
    await getDb().execute(
      sql`select status::text as status, publish_error from market_drafts where id = ${draftId.toString()}::bigint`,
    )
  ).rows as {
    status: string;
    publish_error: string | null;
  }[];
  return { status: r[0]?.status ?? "missing", error: r[0]?.publish_error ?? null };
}

async function flow(): Promise<void> {
  const t0 = nowSecs();
  const keeper = loadKeypair(env("KEEPER_SECRET_KEY"));
  const a = admin();

  // Events for I1 to I3, nineteen minutes out (trading closes 5 minutes before).
  const start = t0 + 19 * MIN;
  const [e1, e2, e3] = [
    await scheduledEvent("E2E I1 moved", start),
    await scheduledEvent("E2E I2 cancelled", start),
    await scheduledEvent("E2E I3 cancelled", start),
  ];
  // Every pool needs 10 minutes of trading when the engine opens it (publish.rs).
  const H = await openSystemMarket({
    label: "H two keys",
    closeAt: t0 + 13 * MIN,
    resolveAt: t0 + 14 * MIN,
  });
  const ev = {
    closeAt: start - 300,
    resolveAt: start + 5 * MIN,
    deadlineKind: "scheduled_event" as const,
  };
  const I1 = await openSystemMarket({
    label: "I1 moved earlier",
    ...ev,
    cancelRule: "void",
    scheduledEventId: e1,
  });
  const I2 = await openSystemMarket({
    label: "I2 cancelled void",
    ...ev,
    cancelRule: "void",
    scheduledEventId: e2,
  });
  const I3 = await openSystemMarket({
    label: "I3 cancelled resolve_no",
    ...ev,
    cancelRule: "resolve_no",
    scheduledEventId: e3,
  });
  const I4 = await openSystemMarket({
    label: "I4 three outcomes resolve_no",
    ...ev,
    cancelRule: "resolve_no",
    outcomes: ["Low", "Mid", "High"],
    buckets: [{ hi: 10 }, { lo: 10, hi: 50 }, { lo: 50 }],
  });
  const J = await openSystemMarket({
    label: "J poll",
    kind: "poll_threshold",
    closeAt: t0 + 16 * MIN,
    resolveAt: t0 + 16 * MIN,
  });
  const K = process.argv.includes("--no-grace")
    ? null
    : await openSystemMarket({
        label: "K no proposal",
        query: "nodata",
        closeAt: t0 + 13 * MIN,
        resolveAt: t0 + 14 * MIN,
      });
  const M = await openSystemMarket({
    label: "M attention first observed",
    kind: "attention",
    closeAt: t0 + 16 * MIN,
    resolveAt: t0 + 16 * MIN,
    params: { first_observed: true },
  });
  // L: a free form market whose own search finds nothing, so only a hint can speak.
  // The last trading day before today (the Dow has no close on a weekend).
  let back = 86_400;
  while ([0, 6].includes(new Date((t0 - back) * 1000).getUTCDay())) back += 86_400;
  const day = new Date((t0 - back) * 1000).toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
  // Every market report states the day's direction, so a report decides it.
  const lQuestion = `Did the Dow Jones Industrial Average close lower on ${day} than on the trading day before? (${run})`;
  const lBinding = {
    feed_source: "searxng",
    metric: "free_form",
    params: {
      query: `zzqv e2e ${run} nothing matches this`,
      hints: [],
      window_start: t0 - 2 * 86_400,
      window_end: t0 + 16 * MIN,
    },
  };
  const lRow = (
    await getDb().execute(sql`
      insert into market_drafts (question, category, proposed_binding, resolved_binding, proposed_outcomes, proposed_resolve_at, status, validation_status,
                                 dedup_hash, published_by, filled_params, kind, resolution_mode, rules_text, deadline_kind, cancel_rule)
      values (${lQuestion}, 'Economy', ${JSON.stringify(lBinding)}::jsonb, ${JSON.stringify(lBinding)}::jsonb, '["Yes","No"]'::jsonb, to_timestamp(${t0 + 16 * MIN}),
              'pending', 'valid', ${randomBytes(16).toString("hex")}, 'system', ${JSON.stringify({ tradingClosesAt: t0 + 16 * MIN })}::jsonb, 'free_form', 'optimistic',
              ${`${lQuestion}\n\nResolves Yes if the Dow Jones Industrial Average's official close on ${day} was below its close on the trading day before, as reported by major financial news; otherwise No.`},
              'by_date', 'void')
      returning id::text as id`)
  ).rows as { id: string }[];
  const L = marketIdForDraft(BigInt(lRow[0]!.id));

  await awaitPublished([H, I1, I2, I3, J, ...(K === null ? [] : [K]), M, L]);

  // I4: resolve_no on three outcomes never opens.
  for (let i = 0; i < 40; i++) {
    if ((await draftOf(I4)).status === "rejected") break;
    await sleep(5_000);
  }
  const i4 = await draftOf(I4);
  check(
    i4.status === "rejected" && (i4.error ?? "").includes("resolve_no"),
    "I4: resolve_no on a three outcome market is refused at publishing",
    i4.error ?? i4.status,
  );
  check((await chainMarket(I4.toString())) === null, "I4: no pool was opened");

  // H: two keys. The keeper halts (an early proposal is then allowed), but its
  // proposal without the oracle's attestation is refused.
  const h = await chainMarket(H.toString());
  await sendTx(
    conn,
    [await suspendMarketIx(program, keeper.publicKey, H, HOLD_KIND.earlyHalt)],
    [keeper],
  );
  const halted = await chainMarket(H.toString());
  check(
    halted?.status === MARKET_STATUS.SUSPENDED && halted.holdKind === HOLD_KIND.earlyHalt,
    "H: the keeper halts trading",
  );
  const noAttestation = await refused(
    "H: a proposal without the oracle's attestation is refused (AC-13)",
    async () =>
      sendTx(
        conn,
        [
          await proposeOutcomeIx(program, keeper.publicKey, mint, {
            marketId: H,
            round: 0,
            outcome: 0,
            observedValue: 42n,
            evidenceHash: new Uint8Array(32),
            isEarly: true,
          }),
        ],
        [keeper],
      ),
  );
  check(
    /attestation/i.test(noAttestation),
    "H: refused for the missing attestation",
    noAttestation.match(/Error Message: [^.\n]*/)?.[0] ??
      noAttestation.split("\n")[0]!.slice(0, 120),
  );
  await refused("H: the keeper cannot reopen a halted market (only the admin can)", async () =>
    sendTx(conn, [await unsuspendMarketIx(program, keeper.publicKey, H)], [keeper]),
  );
  check(
    (await chainMarket(H.toString()))?.status === MARKET_STATUS.SUSPENDED,
    "H: still halted after the keeper's attempt",
  );
  await sendTx(conn, [await unsuspendMarketIx(program, a.publicKey, H)], [a]);
  check(
    (await chainMarket(H.toString()))?.status === MARKET_STATUS.OPEN,
    "H: the admin reopens it",
    h ? `closes ${new Date(h.tradingClosesAt * 1000).toISOString()}` : "",
  );

  // I1: trading closes 5 minutes before the start; an earlier start halts at once.
  const i1 = await chainMarket(I1.toString());
  check(
    i1?.tradingClosesAt === start - 300,
    "I1: trading closes 5 minutes before the event starts (AC-3)",
    `${i1?.tradingClosesAt} vs ${start - 300}`,
  );
  await getDb().execute(
    sql`update scheduled_events set starts_at = to_timestamp(${nowSecs() + 6 * MIN}) where id = ${e1}::bigint`,
  );
  const moved = await awaitMarket(
    I1,
    (m) => m?.status === MARKET_STATUS.SUSPENDED,
    nowSecs() + 3 * MIN,
    "I1: the moved start halts trading within the events pass",
  );
  check(
    moved?.holdKind === HOLD_KIND.earlyHalt,
    "I1: halted as an early halt, not an admin hold",
    `hold ${moved?.holdKind}`,
  );

  // I2, I3: cancellations end the markets by their rule.
  await getDb().execute(
    sql`update scheduled_events set status = 'cancelled' where id in (${e2}::bigint, ${e3}::bigint)`,
  );
  const voided = await awaitMarket(
    I2,
    (m) => m?.status === MARKET_STATUS.VOID,
    nowSecs() + 4 * MIN,
    "I2: the cancelled event voids its market",
  );
  check(
    voided?.voidReason === VOID_REASON.eventCancelled,
    "I2: void reason 6, event cancelled",
    `reason ${voided?.voidReason}`,
  );
  // The mirror writes the resolution row from the finalized void: allow it a minute.
  let i2Reason: string | null = null;
  for (let i = 0; i < 12 && !i2Reason; i++) {
    i2Reason = (await panel(I2)).voidReason;
    if (!i2Reason) await sleep(5_000);
  }
  check(i2Reason !== null, "I2: the market panel shows the void reason", i2Reason ?? "none");
  const no = await awaitProposal(I3, 0, nowSecs() + 4 * MIN);
  check(
    no.outcome === 1,
    "I3: the cancelled event proposes No on the resolve_no market",
    `outcome ${no.outcome}`,
  );

  // J: the poll halts and proposes early.
  const jp = await awaitProposal(J, 0, nowSecs() + 5 * MIN);
  check(
    jp.isEarly && jp.outcome === 0,
    "J: the published poll proposes early (AC-15)",
    `early ${jp.isEarly}, outcome ${jp.outcome}`,
  );
  const jm = await chainMarket(J.toString());
  check(
    jm?.proposalLive === true && jm.status === MARKET_STATUS.SUSPENDED,
    "J: trading is halted while the proposal is live",
  );

  // M: first observed mark.
  const mp = await awaitProposal(M, 0, nowSecs() + 5 * MIN);
  check(
    mp.isEarly && mp.outcome === 0,
    "M: the first observed mark proposes early",
    `early ${mp.isEarly}, outcome ${mp.outcome}`,
  );

  // L: the hint.
  const candidates = await findHints(day);
  must(
    candidates.length > 0,
    "L: public pages about the close were found for the hint",
    candidates.join(" "),
  );
  const user = { userId: `e2e:hint:${run}`, wallet: Keypair.generate().publicKey.toBase58() };
  // News sites may refuse a fetcher (403): up to three links (the per market limit),
  // each checked by the engine, until one is readable; a refused one is rejected with its note.
  let hintId = "0";
  let hint: { status: string; note: string | null; checked: number } | undefined;
  for (const url of candidates.slice(0, 3)) {
    const sent = await submitHint(user, L.toString(), url);
    must(
      sent.ok,
      "L: the hint is accepted (202)",
      sent.ok ? `${sent.evidenceId}: ${url}` : sent.error,
    );
    hintId = sent.ok ? sent.evidenceId : "0";
    for (let i = 0; i < 80; i++) {
      hint = (
        await getDb().execute(
          sql`select review_status::text as status, review_note as note, extract(epoch from fetched_at)::bigint as checked from evidence where id = ${hintId}::bigint`,
        )
      ).rows[0] as typeof hint;
      if (hint && hint.status !== "pending") break;
      await sleep(5_000);
    }
    if (hint?.status === "checked") break;
    check(
      hint?.status === "rejected" && Boolean(hint.note),
      "L: an unreadable link is rejected with its note",
      hint?.note ?? "",
    );
  }
  check(
    hint?.status === "checked",
    "L: the engine fetched and checked the link (AC-21)",
    hint?.note ?? hint?.status ?? "",
  );
  const shown = (await panel(L)).evidence.find((e) => e.id === hintId);
  check(Boolean(shown?.note), "L: the note is visible in the market panel", shown?.note ?? "none");
  let early: { verdict: string; reason: string | null } | undefined;
  for (let i = 0; i < 40 && !early; i++) {
    early = (
      await getDb().execute(sql`
        select a.verdict::text as verdict, a.reason from agent_runs a join markets m on m.id = a.market_id
        where m.market_id = ${L.toString()}::numeric and a.kind = 'early_check' order by a.id desc limit 1`)
    ).rows[0] as typeof early;
    if (!early) await sleep(5_000);
  }
  check(
    early?.verdict === "escalate",
    "L: the hint alone escalates instead of proposing early (AC-21)",
    `${early?.verdict}: ${early?.reason}`,
  );
  check(
    (await patiently(() => chainMarket(L.toString()), null))?.proposalLive === false,
    "L: no proposal was made",
  );

  // H finalizes after its regular proposal; J and M after their early ones.
  for (const [label, id] of [
    ["H", H],
    ["J", J],
    ["M", M],
  ] as const) {
    // H proposes at its resolve time, J and M proposed early: each has its window after that.
    const resolveAt =
      (await patiently(() => chainMarket(id.toString()), null))?.resolveAt ?? nowSecs();
    const by = label === "H" ? Math.max(nowSecs(), resolveAt) + 8 * MIN : nowSecs() + 12 * MIN;
    // A market nobody traded is closed by the close crank right after it resolves: the
    // chain account is gone, the mirror keeps the resolution.
    await awaitMarket(
      id,
      (m) => m === null || m.status === MARKET_STATUS.RESOLVED,
      by,
      `${label}: finalized after the 2 minute window`,
    );
    const final = await mirroredFinal(id);
    check(
      final?.status === "resolved" && final.outcome === 0,
      `${label}: resolved Yes`,
      `${final?.status} outcome ${final?.outcome}`,
    );
  }
  const m = await chainMarket(M.toString());
  check(
    m === null || m.status === MARKET_STATUS.RESOLVED,
    "M: stays final",
    m === null ? "closed after resolving" : "resolved",
  );

  // K: nothing to propose; the grace (600 s in this run) voids it.
  if (K !== null) {
    const k = await awaitMarket(
      K,
      (m) => m === null || m.status === MARKET_STATUS.VOID,
      t0 + 14 * MIN + 600 + 5 * MIN,
      "K: voided after the grace (KEEPER_GRACE_SECS=600)",
    );
    // Closed right after the void when nobody traded: the mirror keeps the reason.
    let kReason: string | null = null;
    for (let i = 0; i < 12 && !kReason; i++) {
      kReason =
        (
          (
            await getDb().execute(
              sql`select r.void_reason::text as reason from resolutions r join markets m on m.id = r.market_id where m.market_id = ${K.toString()}::numeric`,
            )
          ).rows[0] as { reason: string | null } | undefined
        )?.reason ?? null;
      if (!kReason) await sleep(5_000);
    }
    check(
      (k === null || k.voidReason === VOID_REASON.nonResolvable) &&
        kReason === "void_non_resolvable",
      "K: void reason 1, non resolvable (AC-19)",
      `chain ${k?.voidReason ?? "closed"}, mirror ${kReason}`,
    );
    const kRuns = (
      await getDb().execute(
        sql`select count(*)::int as n from agent_runs a join markets m on m.id = a.market_id where m.market_id = ${K.toString()}::numeric and a.verdict = 'not_yet'`,
      )
    ).rows[0] as { n: number };
    check(
      kRuns.n > 0,
      "K: the agent recorded why it could not propose",
      `${kRuns.n} not_yet run(s)`,
    );
  }
}

/** The mirrored end of a market: its status and winning outcome. */
async function mirroredFinal(
  id: bigint,
): Promise<{ status: string; outcome: number | null } | undefined> {
  for (let i = 0; i < 12; i++) {
    const r = (
      await getDb().execute(sql`
        select m.status::text as status, r.winning_outcome_index as outcome from markets m left join resolutions r on r.market_id = m.id
        where m.market_id = ${id.toString()}::numeric`)
    ).rows[0] as { status: string; outcome: number | null } | undefined;
    if (r?.status === "resolved" && r.outcome !== null) return r;
    await sleep(5_000);
  }
  return undefined;
}

/** Public pages reporting yesterday's Dow close, from the same SearXNG the agent uses,
 * the sources that let a fetcher read them first. */
async function findHints(day: string): Promise<string[]> {
  const url = `${env("SEARXNG_URL")}/search?q=${encodeURIComponent(`Dow Jones close ${day}`)}&format=json&language=en`;
  const body = (await (await fetch(url)).json().catch(() => ({}))) as {
    results?: { url: string }[];
  };
  const urls = (body.results ?? []).map((r) => r.url);
  const rank = (u: string) =>
    [
      "yahoo",
      "apnews",
      "foxbusiness",
      "nasdaq",
      "investopedia",
      "cnbc",
      "marketwatch",
      "reuters",
    ].findIndex((d) => u.includes(d));
  const known = urls.filter((u) => rank(u) >= 0).sort((a, b) => rank(a) - rank(b));
  return [...known, ...urls.filter((u) => rank(u) < 0)];
}

/** N: a live flights market resolves from the median of three sources. */
async function flights(): Promise<void> {
  const creator = Keypair.generate();
  const place = { name: "Chicago O'Hare", latitude: 41.978, longitude: -87.904 };
  const id = await createAndPublish(
    "N flights median",
    { userId: `e2e:${creator.publicKey.toBase58()}`, wallet: creator.publicKey },
    {
      template: "flights",
      ...place,
      threshold: 20,
      horizonSecs: 3_600,
    },
  );
  const m = await chainMarket(id);
  must(m !== null, "N: the flights pool is open");
  // At resolve time the script counts the three sources itself.
  while (nowSecs() < m!.resolveAt) await sleep(10_000);
  const own = await ownMedian(`${place.latitude},${place.longitude},100`);
  const done = await awaitMarket(
    BigInt(id),
    (x) => x?.status === MARKET_STATUS.RESOLVED,
    m!.resolveAt + 20 * MIN,
    "N: the keeper resolved the flights market",
  );
  const onChain = Number(done?.observedValue ?? 0n);
  check(
    own !== null && Math.abs(onChain - own) <= Math.max(5, own * 0.1),
    "N: the observed value is the median of adsb.lol, adsb.fi and OpenSky",
    `chain ${onChain}, own median ${own}`,
  );
}

async function ownMedian(query: string): Promise<number | null> {
  const [lat, lon, nm] = query.split(",").map(Number) as [number, number, number];
  const dist = (a: number, b: number) => {
    const r = Math.PI / 180;
    const x =
      Math.sin(((a - lat) * r) / 2) ** 2 +
      Math.cos(lat * r) * Math.cos(a * r) * Math.sin(((b - lon) * r) / 2) ** 2;
    return 2 * 3440.065 * Math.asin(Math.sqrt(x));
  };
  const readsb = async (u: string, list: string) => {
    const j = (await (await fetch(u)).json().catch(() => null)) as Record<
      string,
      { lat?: number; lon?: number; alt_baro?: unknown; seen_pos?: number }[]
    > | null;
    const ac = j?.[list];
    return ac
      ? ac.filter(
          (p) =>
            p.alt_baro !== "ground" &&
            (p.seen_pos ?? 99) <= 60 &&
            p.lat !== undefined &&
            p.lon !== undefined &&
            dist(p.lat, p.lon!) <= nm,
        ).length
      : null;
  };
  const dlat = nm / 60;
  const dlon = dlat / Math.cos((lat * Math.PI) / 180);
  const sky = async () => {
    const j = (await (
      await fetch(
        `https://opensky-network.org/api/states/all?lamin=${lat - dlat}&lomin=${lon - dlon}&lamax=${lat + dlat}&lomax=${lon + dlon}`,
      )
    )
      .json()
      .catch(() => null)) as {
      time: number;
      states: (number | string | boolean | null)[][] | null;
    } | null;
    if (!j) return null;
    return (j.states ?? []).filter(
      (s) =>
        s[8] === false &&
        typeof s[3] === "number" &&
        j.time - s[3] <= 60 &&
        typeof s[6] === "number" &&
        dist(s[6], s[5] as number) <= nm,
    ).length;
  };
  const counts = (
    await Promise.all([
      readsb(`https://api.adsb.lol/v2/lat/${lat}/lon/${lon}/dist/${nm}`, "ac"),
      readsb(`https://opendata.adsb.fi/api/v2/lat/${lat}/lon/${lon}/dist/${nm}`, "aircraft"),
      sky(),
    ])
  ).filter((c): c is number => c !== null);
  counts.sort((x, y) => x - y);
  if (counts.length < 2) return null;
  return counts.length === 2 ? Math.floor((counts[0]! + counts[1]!) / 2) : counts[1]!;
}

async function main(): Promise<void> {
  const restore = {
    challenge: POOL_CONFIG.challengeWindowSecs,
    dispute: POOL_CONFIG.disputeTimeoutSecs,
  };
  await setWindows(120, 300);
  check(true, "short windows for the run: challenge 120 s, dispute timeout 300 s");
  try {
    await flow();
    if (process.argv.includes("--flights")) await flights();
  } finally {
    await setWindows(restore.challenge, restore.dispute);
    check(
      true,
      "the windows are restored",
      `challenge ${restore.challenge} s, dispute ${restore.dispute} s`,
    );
  }
}

main()
  .catch((e) => {
    if (!(e instanceof Stop)) {
      console.error(e);
      check(
        false,
        "the run ended without an unexpected error",
        e instanceof Error ? e.message : String(e),
      );
    }
  })
  .finally(() => {
    console.log(failureCount() === 0 ? "\nALL PASS" : `\n${failureCount()} FAIL`);
    process.exit(failureCount());
  });
