import { describe, expect, it } from "vitest";
import { isOAuthReturn, withoutOAuthParams } from "./redirect";

const RETURN = "?privy_oauth_code=c1&privy_oauth_state=s1&privy_oauth_provider=google";

describe("OAuth return", () => {
  it("is recognized only with both the code and the state", () => {
    expect(isOAuthReturn(RETURN)).toBe(true);
    expect(isOAuthReturn("?privy_oauth_code=c1")).toBe(false);
    expect(isOAuthReturn("?layers=quakes&view=20.00,25.00,2.0")).toBe(false);
  });

  it("strips the OAuth parameters and keeps the rest of the URL", () => {
    expect(withoutOAuthParams(`https://gev.example/${RETURN}&market=7#x`)).toBe("/?market=7#x");
    expect(isOAuthReturn(withoutOAuthParams(`https://gev.example/${RETURN}`))).toBe(false);
  });
});
