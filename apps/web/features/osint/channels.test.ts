import { describe, expect, it } from "vitest";
import {
  approvedFields,
  learnedTrust,
  parseChannelPatch,
  parseDecision,
  parseFilter,
  parseNewChannel,
  patchAction,
  readPreview,
} from "./channels";

const channel = {
  handle: "@WatcherGuru",
  category: "finance",
  camp: "neutral",
  bloc: "Neutral wire",
  language: "en",
  trustPrior: 0.6,
};

describe("the admin channel checks (spec 0021 AC-21)", () => {
  it("takes a valid handle without its @ and every field", () => {
    const c = parseNewChannel(channel);
    expect(c.ok && c.value).toEqual({
      handle: "WatcherGuru",
      category: "finance",
      camp: "neutral",
      bloc: "Neutral wire",
      language: "en",
      homeIso: null,
      trustPrior: 0.6,
      filter: null,
    });
  });

  it("refuses a handle before any fetch, and missing or bad fields", () => {
    for (const handle of ["abc", "1abc", "has space", "a".repeat(33), "evil/../x", ""])
      expect(parseNewChannel({ ...channel, handle }).ok, handle).toBe(false);
    expect(parseNewChannel({ ...channel, camp: undefined }).ok).toBe(false);
    expect(parseNewChannel({ ...channel, trustPrior: 1.5 }).ok).toBe(false);
    expect(parseNewChannel({ ...channel, language: "english" }).ok).toBe(false);
    expect(parseNewChannel({ ...channel, homeIso: "Ukraine" }).ok).toBe(false);
  });

  it("reads a filter and clears an empty one", () => {
    expect(parseFilter({ minMagnitude: "5", keywordsAny: [" Hormuz "], keywordsNone: [] })).toEqual(
      {
        minMagnitude: 5,
        keywordsAny: ["Hormuz"],
      },
    );
    expect(parseFilter({ keywordsAny: [] })).toBeNull();
    expect(parseFilter(null)).toBeNull();
    expect(parseFilter({ minMagnitude: 12 })).toBeInstanceOf(Error);
    expect(parseFilter({ keywordsAny: "Hormuz" })).toBeInstanceOf(Error);
  });

  it("patches some fields or the status, never nothing", () => {
    const p = parseChannelPatch({ trustPrior: "0.7", homeIso: "" });
    expect(p.ok && p.value).toEqual({ trustPrior: 0.7, homeIso: null });
    expect(parseChannelPatch({ status: "paused" }).ok).toBe(true);
    expect(parseChannelPatch({ status: "banned" }).ok).toBe(false);
    expect(parseChannelPatch({}).ok).toBe(false);
    expect(patchAction("paused")).toBe("osint_channel_pause");
    expect(patchAction("active")).toBe("osint_channel_resume");
    expect(patchAction("removed")).toBe("osint_channel_remove");
    expect(patchAction(undefined)).toBe("osint_channel_update");
  });

  it("approves with the assessment under the admin's changes", () => {
    const assessment = {
      category: "crypto",
      camp: "neutral",
      bloc: "Crypto wire",
      language: "en",
      homeIso: null,
      suggestedPrior: 0.4,
    };
    const f = approvedFields(assessment, { trustPrior: 0.55 });
    expect(f.ok && f.value).toMatchObject({ category: "crypto", trustPrior: 0.55, filter: null });
    expect(approvedFields({ ...assessment, camp: "martians" }, {}).ok).toBe(false);
    expect(approvedFields({ ...assessment, camp: "martians" }, { camp: "other" }).ok).toBe(true);
    expect(parseDecision({ decision: "maybe" }).ok).toBe(false);
    expect(parseDecision({ decision: "reject" }).ok).toBe(true);
  });

  it("learns trust from the prior and the record (AC-8)", () => {
    expect(learnedTrust(0.5, 0, 0)).toBe(0.5);
    expect(learnedTrust(0.5, 10, 0)).toBe(0.75);
    expect(learnedTrust(0.5, 0, 10)).toBe(0.25);
  });

  it("reads the preview's posts, title and badge like the engine", () => {
    const page = `<div class="tgme_channel_info_header_title"><span dir="auto">Watcher &amp; Guru</span></div><div class="tgme_channel_info_header_labels"><i class="verified-icon"> ✔</i></div>
      <div data-post="WatcherGuru/1"></div><div data-post="WatcherGuru/2"></div>`;
    expect(readPreview(page)).toEqual({ posts: 2, title: "Watcher & Guru", verified: true });
    expect(readPreview("<html></html>")).toEqual({ posts: 0, title: null, verified: false });
  });
});
