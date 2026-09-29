"use client";
import dynamic from "next/dynamic";
import { fromE6 } from "@gev/domain/program";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StatusBar, type FreshnessSummary } from "@/components/hud/StatusBar";
import { NewsTicker } from "@/components/hud/NewsTicker";
import { NavRail, navKey, type Nav } from "@/components/hud/NavRail";
import { CommandPalette, type PaletteAction } from "@/features/palette/CommandPalette";
import { useT } from "@/features/i18n/useT";
import { LayerRail } from "@/components/hud/LayerRail";
import { Legend } from "@/components/hud/Legend";
import { readUrlState, writeUrlState, type MapView } from "@/features/map/url-state";
import { PanelHost } from "@/components/hud/PanelHost";
import { MarketModal } from "@/features/trade/MarketModal";
import type { ExitControls } from "@/features/trade/ExitOrders";
import { MarketsColumn } from "@/features/markets/MarketsColumn";
import { pricesOf } from "@/features/markets/list";
import type { EventPreset } from "@/features/market-create/presets";
import { AnalysisPanel } from "@/features/analysis/AnalysisPanel";
import { NewsPanel } from "@/features/osint/NewsPanel";
import type { OsintEvent } from "@/features/osint/types";
import { Timebar } from "@/features/map/Timebar";
import { PLAYBACK_SECS, type TimeWindow } from "@/features/map/timeline";
import { InboxPanel } from "@/features/alerts/InboxPanel";
import { WatchAreaDialog } from "@/features/alerts/WatchAreaDialog";
import { useInbox } from "@/features/alerts/useInbox";
import type { Shape } from "@/features/alerts/validate";
import { EventMarketFlow, type EventCreateBody } from "@/features/market-create/EventMarketFlow";
import { fromDto, type MarketViewDto } from "@/features/trade/dto";
import { isOddsState, mergeLiveOdds } from "@/features/trade/live";
import {
  useRealtimeAuth,
  useRealtimeChannel,
  useRealtimeStatus,
} from "@/features/realtime/useMarketChannel";
import type { FeeRates } from "@/features/trade/quote";
import type { MarketView, TradeIntent } from "@/features/trade/types";
import { authedFetch, useAuth, type ServerViewer } from "@/features/account/useAuth";
import { isOAuthReturn } from "@/features/account/redirect";
import { QuoteChangedError } from "@/features/account/tx-errors";
import { PortfolioPanel } from "@/features/portfolio/PortfolioPanel";
import { portfolioFromDto, type PortfolioDto } from "@/features/portfolio/dto";
import type { PortfolioView } from "@/features/portfolio/types";
import { AccountPanel } from "@/features/account/AccountPanel";
import { LeaderboardPanel } from "@/features/leaderboard/LeaderboardPanel";
import { useSession } from "@/features/account/useSession";
import { ChatPanel } from "@/features/chat/ChatPanel";
import { RadioPanel } from "@/features/radio/RadioPanel";
import { AdminConsole } from "@/features/admin/AdminConsole";
import { CountryPanel } from "@/features/map/CountryPanel";
import { PricesPanel } from "@/features/prices/PricesPanel";
import type { CountryHit } from "@/features/map/click";
import type { LinkableMarket } from "@/features/map/linking";
import type { MarketDraftSubmission } from "@/features/market-create/types";
import { LAYERS, defaultActiveLayers, type LayerId } from "@/features/map/registry";
import type { LayerFreshness } from "@/features/map/aggregation";
import { backgroundFetch } from "@/features/protection/backoff";
import { limitNotice } from "@/features/protection/notice";

/** The right panel's sections; the left column holds markets or layers. */
type Section = Exclude<Nav, "markets" | "layers">;
type Left = "markets" | "layers" | null;
/** The left HUD's width on wide screens: the 56 px rail plus the 372 px column. */
const RAIL_PX = 56;
const COLUMN_PX = 372;

const LAYERS_KEY = "gev.activeLayers";
const MODE_KEY = "gev.mapMode";
const DAYNIGHT_KEY = "gev.dayNight";

const MapShell = dynamic(() => import("@/features/map/MapShell").then((m) => m.MapShell), {
  ssr: false,
  loading: () => (
    <div className="grid h-full place-items-center font-data text-[13px] text-content-faint">
      Acquiring globe…
    </div>
  ),
});

export function Home({ server, fees }: { server: ServerViewer; fees: FeeRates }) {
  const { ready, authenticated, address, login, logout, runTx, faucet } = useAuth(server);
  const inbox = useInbox(authenticated);
  useEffect(() => {
    if (!address) {
      setMyRank(null);
      return;
    }
    let alive = true;
    const load = () =>
      backgroundFetch(`/api/leaderboard?period=all&wallet=${address}`, { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((d: { me?: { rank: number; realizedE6: string } | null } | null) => {
          if (alive) setMyRank(d?.me ? { rank: d.me.rank, realizedE6: d.me.realizedE6 } : null);
        })
        .catch(() => {});
    void load();
    const id = setInterval(load, 300_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [address]);
  // The trading session (spec 0016 AC-11 to AC-13): local key + mirrored row.
  const session = useSession(authenticated ? address : null, runTx);
  const [active, setActive] = useState<Set<LayerId>>(() => new Set<LayerId>(defaultActiveLayers()));
  const [mode, setMode] = useState<"2d" | "3d">("3d");
  const [section, setSection] = useState<Section | null>(null);
  const [left, setLeft] = useState<Left>("markets");
  const [selected, setSelected] = useState<string | null>(null);
  const [focus, setFocus] = useState<{ lat: number; lon: number; key: number } | null>(null);
  // The News panel's tab and the OSINT event last shown (spec 0021 AC-11).
  const [newsTab, setNewsTab] = useState<"news" | "osint">("news");
  const [osintShown, setOsintShown] = useState<string | null>(null);
  // The country brief (spec 0016 AC-14): the only map click that opens the side panel.
  const [country, setCountry] = useState<CountryHit | null>(null);
  const [briefWide, setBriefWide] = useState(false);
  const [radioAt, setRadioAt] = useState<{ lat: number; lon: number; label: string } | null>(null);
  const [markets, setMarkets] = useState<MarketView[]>([]);
  const [isAdmin, setIsAdmin] = useState(false);
  // The signed in viewer's Privy id (chat: their own messages carry no report
  // action). The server knows it from the cookies; /api/me confirms it below, also
  // after a sign in that did not reload the page (the OAuth return).
  const [viewerId, setViewerId] = useState<string | null>(server.userId);
  const [notice, setNotice] = useState<{ msg: string; sig?: string } | null>(null);
  const [tradeNonce, setTradeNonce] = useState(0);
  const [eventOpen, setEventOpen] = useState(false);
  const [eventPreset, setEventPreset] = useState<EventPreset | null>(null);
  // Event layers' time window and the playback moment (spec 0019 AC-27, AC-31).
  const [timeWindow, setTimeWindow] = useState<TimeWindow>("live");
  const [playhead, setPlayhead] = useState<number | null>(null);
  // A watch area being named (spec 0019 AC-25).
  const [areaShape, setAreaShape] = useState<Shape | null>(null);
  const [freshness, setFreshness] = useState<Partial<Record<LayerId, LayerFreshness>>>({});
  const [counts, setCounts] = useState<Partial<Record<LayerId, number>>>({});
  const [menuOpen, setMenuOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const { lang, t, setLang } = useT();
  const [initialView] = useState<MapView | null>(() =>
    typeof window === "undefined" ? null : (readUrlState(window.location.search).view ?? null),
  );
  const view = useRef<MapView | null>(initialView);
  const [viewTick, setViewTick] = useState(0);
  const onView = useCallback((v: MapView) => {
    view.current = v;
    setViewTick((n) => n + 1);
  }, []);
  const [dayNight, setDayNight] = useState(true);
  // The viewer's all time rank for the status bar (spec 0019 AC-16), every 5 minutes.
  const [myRank, setMyRank] = useState<{ rank: number; realizedE6: string } | null>(null);
  useEffect(() => {
    try {
      if (localStorage.getItem(DAYNIGHT_KEY) === "off") setDayNight(false);
    } catch {
      /* ignore */
    }
  }, []);
  const toggleDayNight = (on: boolean) => {
    setDayNight(on);
    try {
      localStorage.setItem(DAYNIGHT_KEY, on ? "on" : "off");
    } catch {
      /* ignore */
    }
  };
  // Live viewers per market for the cards (spec 0019 AC-1), refreshed every 30 s.
  const [viewers, setViewers] = useState<Record<string, number>>({});
  useEffect(() => {
    let ok = true;
    const load = () =>
      backgroundFetch("/api/markets/viewers", { cache: "no-store" })
        .then((r) => (r.ok ? (r.json() as Promise<{ counts?: Record<string, number> }>) : null))
        .then((j) => ok && j?.counts && setViewers(j.counts))
        .catch(() => {});
    void load();
    const id = setInterval(load, 30_000);
    return () => {
      ok = false;
      clearInterval(id);
    };
  }, []);

  // Shared links (spec 0019 AC-6): the market, country, section, column, layers and
  // view come from the URL and go back into it as they change.
  useEffect(() => {
    try {
      const u = readUrlState(window.location.search);
      if (u.country) setCountry({ iso: u.country, name: u.country });
      if (u.market) setSelected(u.market);
      if (
        u.nav === "portfolio" ||
        u.nav === "chat" ||
        u.nav === "account" ||
        u.nav === "prices" ||
        u.nav === "leaderboard" ||
        u.nav === "analysis" ||
        u.nav === "news"
      )
        setSection(u.nav);
      if (u.osint) openOsint(u.osint);
      if (u.left === "layers" || u.nav === "layers") setLeft("layers");
      // A phone starts on the globe; the menu opens the column.
      if (window.matchMedia("(max-width: 767px)").matches) setLeft(null);
    } catch {
      /* ignore */
    }
  }, []);

  // Restore the viewer's layer selection + map mode (spec 0005 AC-12: per-viewer
  // persistence), client-only to avoid an SSR hydration mismatch.
  useEffect(() => {
    try {
      const fromUrl = readUrlState(window.location.search).layers;
      const raw = fromUrl ? JSON.stringify(fromUrl) : localStorage.getItem(LAYERS_KEY);
      if (raw) {
        const ids = JSON.parse(raw) as string[];
        // A hidden layer (quotes: now the prices section) never comes back from a stored selection.
        const valid = Array.isArray(ids)
          ? ids.filter((id) => LAYERS.some((l) => l.id === id && !l.hidden))
          : [];
        if (valid.length) setActive(new Set(valid as LayerId[]));
      }
      const m = localStorage.getItem(MODE_KEY);
      if (m === "2d" || m === "3d") setMode(m);
    } catch {
      /* private mode / blocked storage: fall back to defaults */
    }
  }, []);
  useEffect(() => {
    try {
      localStorage.setItem(LAYERS_KEY, JSON.stringify([...active]));
    } catch {
      /* ignore */
    }
  }, [active]);
  useEffect(() => {
    try {
      localStorage.setItem(MODE_KEY, mode);
    } catch {
      /* ignore */
    }
  }, [mode]);

  // Markets, refetched with the wallet so positions come back, and again after
  // every trade (tradeNonce) so Sell/Portfolio/odds reflect the fresh chain state.
  useEffect(() => {
    let ok = true;
    const q = address ? `?wallet=${address}` : "";
    backgroundFetch(`/api/markets${q}`, { cache: "no-store" })
      .then(async (r) => {
        if (!r.ok) throw new Error(`markets request failed (${r.status})`);
        return (await r.json()) as { markets?: MarketViewDto[] };
      })
      .then((j) => {
        if (ok && Array.isArray(j.markets)) setMarkets(j.markets.map(fromDto));
      })
      // Stale markets would quote from an old pool and offer shares already sold: say so.
      .catch(
        (e: unknown) =>
          ok &&
          setNotice({
            msg: `Markets could not refresh: ${e instanceof Error ? e.message : String(e)}`,
          }),
      );
    return () => {
      ok = false;
    };
  }, [address, tradeNonce]);

  // Server-verified admin check (spec 0015): the admin console is only shown to a
  // verified admin (the cookies carry the login). The admin API routes are
  // independently gated regardless.
  useEffect(() => {
    if (!authenticated) {
      setIsAdmin(false);
      setViewerId(null);
      return;
    }
    let ok = true;
    backgroundFetch("/api/me", { cache: "no-store" })
      .then((r) => r.json())
      .then((j: { isAdmin?: boolean; userId?: string | null }) => {
        if (!ok) return;
        setIsAdmin(!!j.isAdmin);
        setViewerId(j.userId ?? null);
      })
      .catch(() => {
        if (ok) setIsAdmin(false);
      });
    return () => {
      ok = false;
    };
  }, [authenticated]);

  // Leave the admin section when the viewer is no admin (signed out).
  useEffect(() => {
    if (section === "admin" && !isAdmin) setSection(null);
  }, [section, isAdmin]);

  // Real on-chain markets carry a location, so a clicked event can link to them
  // geospatially (spec 0005 AC-5). Markets without a location are omitted rather
  // than pinned at 0,0.
  const linkableMarkets = useMemo<LinkableMarket[]>(
    () =>
      markets
        .filter((m) => typeof m.latitude === "number" && typeof m.longitude === "number")
        .filter((m) => m.status <= 2)
        .map((m) => ({
          marketId: m.marketId,
          latitude: m.latitude as number,
          longitude: m.longitude as number,
          title: m.title,
          chanceBps: pricesOf(m)[0],
          mode: m.resolutionMode,
          pool: fromE6(m.poolAmount + m.bonusAmount),
        })),
    [markets],
  );

  const market = useMemo(
    () => (selected ? (markets.find((m) => m.marketId === selected) ?? null) : null),
    [selected, markets],
  );

  // Realtime (spec 0012, spec 0016 slice 12): the selected market's odds channel
  // moves its prices ahead of the next refetch; the wallet's portfolio channel
  // refetches markets and portfolio rows after any of its chain events; the
  // socket state drives the status bar's live dot.
  const liveOdds = useRealtimeChannel<unknown>({ kind: "marketOdds", marketId: selected ?? "0" });
  useEffect(() => {
    if (!selected || !isOddsState(liveOdds.latest)) return;
    setMarkets((prev) =>
      mergeLiveOdds(prev, liveOdds.latest as Parameters<typeof mergeLiveOdds>[1]),
    );
  }, [liveOdds.latest, liveOdds.version, selected]);
  // The portfolio channel flows only to this wallet's signed in socket (spec 0020 AC-21).
  useRealtimeAuth(authenticated);
  const livePortfolio = useRealtimeChannel<unknown>(
    address ? { kind: "userPortfolio", userId: address } : null,
  );
  const seenPortfolioVersion = useRef(-1);
  useEffect(() => {
    if (!address || livePortfolio.version < 0) return;
    if (seenPortfolioVersion.current >= 0 && livePortfolio.version > seenPortfolioVersion.current)
      setTradeNonce((n) => n + 1);
    seenPortfolioVersion.current = livePortfolio.version;
  }, [address, livePortfolio.version]);
  const realtimeOpen = useRealtimeStatus();

  // This wallet's portfolio from the mirror rows (/api/portfolio, spec 0016):
  // positions, trade history, settlements and the LP position, refetched after
  // every trade (tradeNonce) because the submit path wrote the rows already.
  const [portfolio, setPortfolio] = useState<PortfolioView>({
    positions: [],
    trades: [],
    settlements: [],
  });
  useEffect(() => {
    if (!address) {
      setPortfolio({ positions: [], trades: [], settlements: [] });
      return;
    }
    let ok = true;
    backgroundFetch(`/api/portfolio?wallet=${address}`, { cache: "no-store" })
      .then(async (r) => {
        if (!r.ok) throw new Error(`portfolio request failed (${r.status})`);
        return (await r.json()) as PortfolioDto;
      })
      .then((dto) => {
        if (ok) setPortfolio(portfolioFromDto(dto));
      })
      .catch(
        (e: unknown) =>
          ok &&
          setNotice({
            msg: `Portfolio could not refresh: ${e instanceof Error ? e.message : String(e)}`,
          }),
      );
    return () => {
      ok = false;
    };
  }, [address, tradeNonce]);

  const withNotice = useCallback(
    async (label: string, fn: () => Promise<string | void>) => {
      if (!authenticated) {
        login();
        return;
      }
      setNotice({ msg: `${label}…` });
      try {
        const sig = await fn();
        if (sig) {
          setNotice({ msg: `${label} sent`, sig: String(sig) });
          setTradeNonce((n) => n + 1); // refetch markets so positions/odds update
        } else {
          setNotice({ msg: `${label} done` });
        }
      } catch (e) {
        setNotice({ msg: `${label} failed: ${e instanceof Error ? e.message : String(e)}` });
      }
    },
    [authenticated, login],
  );

  // A trade: the notice shows progress and the outcome; a chain quote below the
  // accepted minimum goes back to the ticket, which shows the new price to confirm.
  const onTrade = async (i: TradeIntent): Promise<void> => {
    if (!authenticated) {
      void login();
      return;
    }
    const label = `${i.side === "buy" ? "Buy" : "Sell"} ${markets.find((m) => m.marketId === i.marketId)?.outcomeLabels[i.outcome] ?? `outcome #${i.outcome + 1}`}`;
    setNotice({ msg: `${label}…` });
    try {
      const sig = await runTx(
        {
          kind: i.side,
          marketId: i.marketId,
          outcome: i.outcome,
          amountE6: i.side === "buy" ? i.amount.toString() : undefined,
          sharesE6: i.side === "sell" ? i.amount.toString() : undefined,
          minOutE6: i.minOut.toString(),
        },
        // An active session signs locally (no popup); otherwise the wallet asks.
        session.usable && session.local ? { session: session.local } : {},
      );
      setNotice({ msg: `${label} confirmed`, sig });
      setTradeNonce((n) => n + 1);
    } catch (e) {
      if (e instanceof QuoteChangedError) {
        setNotice(null);
        throw e;
      }
      setNotice({ msg: `${label} failed: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      void session.refresh();
    }
  };
  // Exit orders (spec 0019 AC-32): signed like a trade, by the session key when there is one.
  const sessionOpts = session.usable && session.local ? { session: session.local } : {};
  const exitControls: ExitControls | null =
    authenticated && address
      ? {
          wallet: address,
          nonce: tradeNonce,
          place: (marketId, outcome, triggerBps, shares) =>
            withNotice("Exit order", () =>
              runTx(
                {
                  kind: "place_exit",
                  marketId,
                  outcome,
                  triggerBps,
                  sharesE6: shares.toString(),
                },
                sessionOpts,
              ),
            ),
          cancel: (marketId, outcome, direction) =>
            withNotice("Cancel exit order", () =>
              runTx({ kind: "cancel_exit", marketId, outcome, direction }, sessionOpts),
            ),
        }
      : null;
  const onStartSession = (ttlS: number) =>
    withNotice("Start trading session", () => session.start(ttlS));
  const onEndSession = () => withNotice("End trading session", () => session.end());
  const onClaim = (id: string) => withNotice("Claim", () => runTx({ kind: "claim", marketId: id }));
  // A dispute is signed by the main wallet, never the session key (spec 0017 AC-14).
  const onDispute = (id: string, reason: string) =>
    withNotice("Dispute", () => runTx({ kind: "dispute", marketId: id, reason }));
  // Test money only for a verified login (spec 0019 AC-16): signed out, the button signs in.
  const onFaucet = () =>
    authenticated
      ? withNotice("Faucet 1,000 tUSDC", async () => void (await faucet()))
      : void login();
  // Create a market (spec 0009): the server validates and stores the draft, the
  // engine probes the data source and opens it on chain; poll until it is live, then
  // open it. A rejection shows its reason.
  const onCreateMarket = (s: MarketDraftSubmission) =>
    createMarket({
      template: s.template ?? s.draft.sourceLayerId,
      name: s.draft.sourceEventName,
      latitude: s.draft.latitude,
      longitude: s.draft.longitude,
      threshold:
        s.paramValues.threshold ?? s.draft.params.find((p) => p.key === "threshold")?.value ?? 0,
      boundaries: s.boundaries,
      horizonSecs: s.horizonSecs,
    });
  // The server validates the template (a map layer that no source resolves is refused there).
  const createMarket = async (
    body: Omit<EventCreateBody, "template"> & { template: string; boundaries?: number[] },
  ) => {
    if (!authenticated) {
      void login();
      return;
    }
    setNotice({ msg: "Creating the market…" });
    try {
      const res = await authedFetch("/api/markets/create", body);
      const created = (await res.json().catch(() => ({}))) as {
        draftId?: string;
        marketId?: string;
        status?: string;
        error?: string;
        question?: string;
        reused?: boolean;
      };
      if (!res.ok || !created.draftId) {
        setNotice({
          msg:
            limitNotice(res) ??
            `Create market failed: ${created.error ?? `request failed (${res.status})`}`,
        });
        return;
      }
      // A market that already exists is opened to trade (spec 0009 AC-7), not created twice.
      setNotice({
        msg: created.reused
          ? `This market already exists: ${created.question ?? ""}`
          : `Opening on chain: ${created.question ?? "your market"}`,
      });
      for (let i = 0; i < 60; i++) {
        const st = (await (
          await authedFetch(`/api/drafts/${created.draftId}`)
        )
          .json()
          .catch(() => ({}))) as {
          status?: string;
          marketId?: string;
          error?: string | null;
          note?: string | null;
        };
        if (st.status === "published" && st.marketId) {
          setTradeNonce((n) => n + 1);
          setNotice({
            msg: `${created.reused ? "Market" : "Market created"}: ${created.question ?? ""}`,
          });
          openMarket(st.marketId);
          return;
        }
        if (st.status === "rejected") {
          setNotice({ msg: `Market not created: ${st.error ?? "rejected"}` });
          return;
        }
        if (st.status === "reviewing")
          setNotice({ msg: st.note ?? `The AI reviews your market: ${created.question ?? ""}` });
        if (st.status === "publishing")
          setNotice({ msg: `Approved, opening on chain: ${created.question ?? ""}` });
        await new Promise((r) => setTimeout(r, 2_000));
      }
      setNotice({ msg: "The market is still opening; it will appear under Markets shortly." });
    } catch (e) {
      setNotice({ msg: `Create market failed: ${e instanceof Error ? e.message : String(e)}` });
    }
  };

  const openMarket = (id: string) => {
    setSelected(id);
    setMenuOpen(false);
  };
  const closeMarket = useCallback(() => setSelected(null), []);
  const onCountry = (c: CountryHit) => {
    setCountry(c);
    setSelected(null);
    setRadioAt(null);
    setSection(null);
  };
  const onRadio = (lat: number, lon: number, label: string) => {
    setRadioAt({ lat, lon, label });
    setSection(null);
  };
  const onNav = (id: Nav) => {
    if (id === "markets" || id === "layers") {
      setLeft((cur) => (cur === id ? null : id));
      return;
    }
    setSection((cur) => (cur === id ? null : id));
    setMenuOpen(false);
  };
  // An OSINT event: the map flies to it with the OSINT layer on (spec 0021 AC-11).
  const showOsint = (e: Pick<OsintEvent, "id" | "lat" | "lon">) => {
    setOsintShown(e.id);
    setActive((prev) => (prev.has("osint") ? prev : new Set(prev).add("osint")));
    if (e.lat !== null && e.lon !== null) setFocus({ lat: e.lat, lon: e.lon, key: Date.now() });
  };
  // An alert's link (`?osint=<id>`): the OSINT tab with the event shown.
  function openOsint(id: string) {
    setSection("news");
    setNewsTab("osint");
    backgroundFetch(`/api/osint/events/${id}`, { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<OsintEvent>) : null))
      .then((e) => e && showOsint(e))
      .catch(() => {});
  }
  const toggle = (id: LayerId) =>
    setActive((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  // The wallet chip: the only control at the top right (spec 0016 UI direction).
  const authButton = (
    <button
      onClick={() => void (authenticated ? logout() : login())}
      disabled={!ready}
      className={`rounded-control border px-2.5 py-1 font-data text-[12px] transition-colors ease-station disabled:opacity-50 ${
        authenticated
          ? "border-hairline bg-surface-raised text-content hover:text-no"
          : "border-primary bg-primary text-primary-fg hover:brightness-110"
      }`}
      title={authenticated ? t("status.signOut") : t("status.signInTitle")}
    >
      {authenticated ? (
        <>
          <span className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full bg-signal align-middle" />
          {address ? `${address.slice(0, 4)}…${address.slice(-4)}` : "wallet…"}
        </>
      ) : ready ? (
        t("status.signIn")
      ) : (
        t("status.opening")
      )}
    </button>
  );
  const feedSummary = useMemo<FreshnessSummary>(() => {
    let live = 0;
    let stale = 0;
    for (const id of active) {
      const f = freshness[id];
      if (!f) continue;
      if (f.stale) stale += 1;
      else live += 1;
    }
    return { live, stale };
  }, [active, freshness]);

  // The one status line of the page: a toast above the ticker, with the Solscan
  // link of a submitted transaction.
  const noticeNode = notice && (
    <div
      role="status"
      className="pointer-events-auto flex max-w-[92vw] items-center gap-3 rounded-panel border border-hairline bg-surface-raised px-3 py-2 font-data text-[12px] text-content shadow-[0_8px_24px_rgba(0,0,0,0.45)]"
    >
      <span className="min-w-0 truncate">
        {notice.msg}
        {notice.sig ? ` · ${notice.sig.slice(0, 8)}…` : ""}
      </span>
      {notice.sig && (
        <a
          href={`https://solscan.io/tx/${notice.sig}?cluster=devnet`}
          target="_blank"
          rel="noopener noreferrer"
          className="shrink-0 text-signal hover:underline"
        >
          Solscan ↗
        </a>
      )}
      <button
        type="button"
        onClick={() => setNotice(null)}
        aria-label="Dismiss"
        className="shrink-0 text-content-faint hover:text-content"
      >
        ×
      </button>
    </div>
  );

  const panel = (() => {
    const close = () => setSection(null);
    if (section === "portfolio")
      return {
        title: t("nav.portfolio"),
        body: (
          <PortfolioPanel portfolio={portfolio} fees={fees} onClaim={onClaim} wallet={address} />
        ),
        close,
      };
    if (section === "inbox")
      return {
        title: t("nav.inbox"),
        body: (
          <InboxPanel
            items={inbox.items}
            unread={inbox.unread}
            onMarkAllRead={() => void inbox.markAllRead()}
            onOpen={(url) => {
              const u = readUrlState(url.startsWith("/") ? url.slice(1) : url);
              if (u.market) openMarket(u.market);
              else if (u.osint) openOsint(u.osint);
              else if (u.country) setCountry({ iso: u.country, name: u.country });
              else close();
            }}
          />
        ),
        close,
      };
    if (section === "analysis")
      return {
        title: t("nav.analysis"),
        body: (
          <AnalysisPanel
            onFly={(lat, lon) => setFocus({ lat, lon, key: Date.now() })}
            onCountry={(iso) => setCountry({ iso, name: iso })}
          />
        ),
        close,
      };
    if (section === "news")
      return {
        title: t("nav.news"),
        body: (
          <NewsPanel
            tab={newsTab}
            onTab={setNewsTab}
            onSelectEvent={showOsint}
            highlight={osintShown}
          />
        ),
        close,
      };
    if (section === "leaderboard")
      return { title: t("nav.leaderboard"), body: <LeaderboardPanel wallet={address} />, close };
    if (section === "prices")
      return {
        title: t("panel.prices"),
        body: <PricesPanel onOpenMarket={openMarket} onCreateMarket={onCreateMarket} />,
        close,
      };
    if (section === "chat")
      return {
        title: t("nav.chat"),
        body: (
          <ChatPanel
            connected={authenticated}
            onConnect={login}
            currentUserId={viewerId}
            onSelectMarket={openMarket}
          />
        ),
        close,
      };
    if (section === "account")
      return {
        title: t("nav.account"),
        body: (
          <AccountPanel
            address={address}
            authenticated={authenticated}
            onFaucet={onFaucet}
            onSignIn={login}
            onSignOut={logout}
            onNavigate={(to) => setSection(to)}
            session={session}
            onStartSession={onStartSession}
            onEndSession={onEndSession}
          />
        ),
        close,
      };
    if (section === "admin" && isAdmin)
      return { title: t("panel.admin"), body: <AdminConsole />, close };
    if (radioAt)
      return {
        title: t("panel.radio", { place: radioAt.label }),
        body: <RadioPanel lat={radioAt.lat} lon={radioAt.lon} />,
        close: () => setRadioAt(null),
      };
    if (country)
      return {
        title: t("panel.country"),
        wide: briefWide,
        body: (
          <CountryPanel
            iso={country.iso}
            wide={briefWide}
            onToggleWide={() => setBriefWide((w) => !w)}
            onOpenMarket={openMarket}
            onCreateMarket={onCreateMarket}
          />
        ),
        close: () => setCountry(null),
      };
    return null;
  })();

  // The palette's actions (spec 0019 AC-31): every section, creating a market, the
  // map toggles, playback, watching the view and the language.
  const paletteActions: PaletteAction[] = [
    {
      id: "create",
      label: t("markets.create"),
      run: () => (authenticated ? setEventOpen(true) : void login()),
    },
    ...(
      [
        "markets",
        "layers",
        "prices",
        "portfolio",
        "leaderboard",
        "analysis",
        "news",
        ...(authenticated ? (["inbox"] as const) : []),
        "chat",
        "account",
        ...(isAdmin ? (["admin"] as const) : []),
      ] as Nav[]
    ).map((nav) => ({
      id: `nav:${nav}`,
      label: t("action.open", { section: t(navKey(nav)) }),
      run: () => (nav === "markets" || nav === "layers" ? setLeft(nav) : setSection(nav)),
    })),
    {
      id: "mode",
      label: mode === "3d" ? t("nav.toFlat") : t("nav.toGlobe"),
      run: () => setMode((m) => (m === "3d" ? "2d" : "3d")),
    },
    { id: "daynight", label: t("action.dayNight"), run: () => toggleDayNight(!dayNight) },
    {
      id: "replay",
      label: t("legend.replay"),
      run: () => setPlayhead(Math.floor(Date.now() / 1000) - PLAYBACK_SECS),
    },
    {
      id: "watch",
      label: t("action.watchView"),
      run: () => {
        const b = view.current?.bounds;
        if (!authenticated) return void login();
        if (b) setAreaShape({ kind: "rect", bbox: [b[0], b[1], b[2], b[3]] });
      },
    },
    { id: "faucet", label: t("markets.faucetTitle"), run: onFaucet },
    { id: "lang", label: t("action.language"), run: () => setLang(lang === "de" ? "en" : "de") },
  ];

  const activeNav = useMemo(() => {
    const on = new Set<Nav>();
    if (left) on.add(left);
    if (section) on.add(section);
    return on;
  }, [left, section]);
  const leftInset = RAIL_PX + (left ? COLUMN_PX : 0);

  useEffect(() => {
    // An OAuth return stays in the URL until the lazily mounted Privy root has
    // redeemed the code (useAuth strips it after); rewriting it first loses the login.
    if (isOAuthReturn(window.location.search)) return;
    const q = writeUrlState({
      market: selected ?? undefined,
      country: country?.iso,
      nav: section ?? undefined,
      left: left === "layers" ? "layers" : undefined,
      layers: [...active],
      view: view.current ?? undefined,
    });
    if (q !== window.location.search) window.history.replaceState(null, "", `/${q}`);
  }, [selected, country, section, left, active, viewTick]);

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-ground">
      {/* The globe fills the viewport (spec 0016 AC-18); the HUD is laid over it. */}
      <div className="absolute inset-0">
        <MapShell
          mode={mode}
          active={active}
          onSelect={setSelected}
          onCountry={onCountry}
          markets={linkableMarkets}
          onFreshness={setFreshness}
          onCounts={setCounts}
          onOpenMarket={openMarket}
          onCreateMarket={onCreateMarket}
          onRadio={onRadio}
          onWatchArea={(shape) => (authenticated ? setAreaShape(shape) : void login())}
          onCreateEvent={(p) => {
            if (!authenticated) return void login();
            setEventPreset(p);
            setEventOpen(true);
          }}
          focus={focus}
          leftInset={leftInset}
          initialView={initialView}
          onView={onView}
          dayNight={dayNight}
          timeWindow={timeWindow}
          playhead={playhead}
          corner={
            <div className="hidden md:block">
              <Legend
                active={active}
                counts={counts}
                dayNight={dayNight}
                onDayNight={toggleDayNight}
                timeWindow={timeWindow}
                onTimeWindow={setTimeWindow}
                onPlayback={() => setPlayhead(Math.floor(Date.now() / 1000) - PLAYBACK_SECS)}
              />
            </div>
          }
        />
      </div>

      {/* Top status bar with the wallet chip. */}
      <div className="pointer-events-none absolute inset-x-0 top-0 z-20">
        <StatusBar
          connected={realtimeOpen ?? true}
          freshness={feedSummary}
          rank={myRank}
          inbox={authenticated ? { unread: inbox.unread, onOpen: () => setSection("inbox") } : null}
          onPalette={() => setPaletteOpen(true)}
          session={
            session.usable && session.expiresTs
              ? { expiresTs: session.expiresTs, spentE6: session.spentE6 }
              : null
          }
          right={
            <span className="pointer-events-auto flex items-center gap-2">
              <button
                onClick={() => setMenuOpen((o) => !o)}
                className="rounded-control border border-hairline px-2 py-1 text-[11px] text-content-muted md:hidden"
                aria-expanded={menuOpen}
              >
                {t("status.menu")}
              </button>
              {authButton}
            </span>
          }
        />
      </div>

      {/* Left HUD: the icon rail and the markets or layers column. */}
      <div
        className={`pointer-events-none absolute bottom-8 left-0 top-10 z-20 ${menuOpen ? "flex" : "hidden"} md:flex`}
      >
        <NavRail
          active={activeNav}
          onNav={onNav}
          isAdmin={isAdmin}
          mode={mode}
          onModeToggle={() => setMode((m) => (m === "3d" ? "2d" : "3d"))}
        />
        {left && (
          <div
            className="pointer-events-auto h-full border-r border-hairline bg-surface"
            style={{ width: COLUMN_PX, maxWidth: "calc(100vw - 56px)" }}
          >
            {left === "markets" ? (
              <MarketsColumn
                viewers={viewers}
                bounds={view.current?.bounds ?? null}
                markets={markets}
                selectedId={selected}
                onOpen={openMarket}
                onCreate={() => (authenticated ? setEventOpen(true) : void login())}
                onFaucet={onFaucet}
              />
            ) : (
              <LayerRail
                active={active}
                onToggle={toggle}
                onPreset={(layers) => setActive(new Set(layers))}
                freshness={freshness}
                counts={counts}
              />
            )}
          </div>
        )}
      </div>

      {/* Right context panel: 420 px on wide screens, a sheet on phone. */}
      {panel && (
        <div className="pointer-events-none absolute bottom-10 left-2 right-2 top-[38vh] z-20 flex justify-end md:left-auto md:top-12">
          <PanelHost
            title={panel.title}
            onClose={panel.close}
            wide={"wide" in panel && !!panel.wide}
          >
            {panel.body}
          </PanelHost>
        </div>
      )}

      {/* The market popup over everything but the notice. */}
      {market && (
        <MarketModal
          key={market.marketId}
          market={market}
          fees={fees}
          connected={authenticated}
          onConnect={login}
          currentUserId={viewerId}
          onTrade={onTrade}
          onClaim={onClaim}
          onDispute={onDispute}
          session={{
            until: session.usable ? session.expiresTs : null,
            fallbackReason: session.fallbackReason,
          }}
          onClose={closeMarket}
          myTrades={portfolio.trades
            .filter((t) => t.marketId === market.marketId)
            .map((t) => ({
              t: t.timestamp,
              kind: t.kind,
              outcome: t.outcome,
              label: `You ${t.kind === "buy" ? "bought" : "sold"} ${t.outcomeLabel}`,
            }))}
          exit={exitControls}
          onShowOnMap={(lat, lon) => {
            setSelected(null);
            setFocus({ lat, lon, key: Date.now() });
          }}
        />
      )}

      <WatchAreaDialog shape={areaShape} onClose={() => setAreaShape(null)} />
      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        actions={paletteActions}
        markets={markets}
        active={active}
        onMarket={openMarket}
        onCountry={(iso, name) => onCountry({ iso, name })}
        onLayer={(id) => {
          toggle(id);
          setLeft("layers");
        }}
      />
      <EventMarketFlow
        open={eventOpen}
        preset={eventPreset}
        onOpenChange={(o) => {
          setEventOpen(o);
          if (!o) setEventPreset(null);
        }}
        onSubmit={(b) => {
          setEventOpen(false);
          void createMarket(b);
        }}
        requireSignIn={() => {
          if (authenticated) return true;
          void login();
          return false;
        }}
        onPublished={(id) => {
          setEventOpen(false);
          setTradeNonce((n) => n + 1);
          setNotice({ msg: "Market created from your question." });
          openMarket(id);
        }}
      />

      {noticeNode && (
        <div className="pointer-events-none absolute inset-x-0 bottom-10 z-50 flex justify-center px-2">
          {noticeNode}
        </div>
      )}

      {playhead !== null && (
        <div className="pointer-events-none absolute inset-x-0 bottom-9 z-30 flex justify-center">
          <Timebar
            playhead={playhead}
            onPlayhead={setPlayhead}
            onClose={() => setPlayhead(null)}
            marketId={selected}
            marketTitle={market?.title ?? null}
          />
        </div>
      )}
      <div className="absolute inset-x-0 bottom-0 z-20">
        <NewsTicker />
      </div>
    </div>
  );
}
