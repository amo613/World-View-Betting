import { describe, expect, it } from "vitest";
import {
  osintCamp,
  osintCandidateStatus,
  osintCategory,
  osintChannelStatus,
  osintEventStatus,
  osintStance,
} from "@gev/db";
import {
  CANDIDATE_STATUSES,
  CHANNEL_STATUSES,
  OSINT_CAMPS,
  OSINT_CATEGORIES,
  OSINT_STANCES,
  OSINT_STATUSES,
} from "./types";

describe("the OSINT enums (spec 0021)", () => {
  it("match the database enums", () => {
    expect(OSINT_CATEGORIES).toEqual(osintCategory.enumValues);
    expect(OSINT_CAMPS).toEqual(osintCamp.enumValues);
    expect(OSINT_STATUSES).toEqual(osintEventStatus.enumValues);
    expect(OSINT_STANCES).toEqual(osintStance.enumValues);
    expect(CHANNEL_STATUSES).toEqual(osintChannelStatus.enumValues);
    expect(CANDIDATE_STATUSES).toEqual(osintCandidateStatus.enumValues);
  });
});
