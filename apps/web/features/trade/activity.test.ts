import { describe, expect, it } from "vitest";
import { keywords, rankRelated, relevance, type NewsItem } from "./activity";

const item = (id: string, headline: string, at: number): NewsItem => ({
  id,
  headline,
  source: "Reuters",
  url: `https://x/${id}`,
  at,
  threat: null,
});

describe("related news", () => {
  it("keeps the question's content words, not its filler, months or years", () => {
    expect(
      keywords("Will Russia strike Kyiv's power grid again before September 30, 2026?"),
    ).toEqual(["russia", "strike", "kyiv", "power", "grid"]);
  });

  it("matches a word on its stem", () => {
    expect(relevance(["strikes"], "Russian strike hits Kyiv")).toBe(1);
    expect(relevance(["russia"], "Russian missiles")).toBe(1);
  });

  it("ranks by matched words, then by age, and drops headlines that match nothing", () => {
    const ranked = rankRelated("Will Russia strike Kyiv's power grid?", [
      item("a", "Kyiv hosts a book fair", 30),
      item("b", "Russian missile strike hits Kyiv power grid", 10),
      item("c", "Bundestag debates the budget", 40),
      item("d", "Strike on Kyiv substations", 20),
    ]);
    expect(ranked.map((n) => n.id)).toEqual(["b", "d", "a"]);
  });
});
