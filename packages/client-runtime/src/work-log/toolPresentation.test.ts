import { describe, expect, it } from "@effect/vitest";

import { extractToolActivityPresentation } from "./toolPresentation.ts";

describe("extractToolActivityPresentation", () => {
  it("does not load a Google favicon supplied by a provider", () => {
    const logoUrl = "https://www.google.com/s2/favicons?domain=example.com&sz=64";
    expect(extractToolActivityPresentation({ toolIcon: { _tag: "themed-logo", logoUrl } })).toEqual(
      {},
    );
  });
});
