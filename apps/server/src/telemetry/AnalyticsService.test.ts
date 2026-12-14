import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import * as AnalyticsService from "./AnalyticsService.ts";

it.effect("the fork runs analytics calls without an HTTP client or provider credentials", () =>
  Effect.gen(function* () {
    const analytics = yield* AnalyticsService.AnalyticsService;
    const queued = yield* analytics.record("server.boot.heartbeat");
    assert.isFalse(queued);
    yield* analytics.recordOwners([{ source: "device", ownerId: "test" }], "client");
    yield* analytics.flush;
  }).pipe(Effect.provide(AnalyticsService.layer)),
);

it("reports a WSL distro by its family, never by a name its user chose", () => {
  assert.equal(AnalyticsService.wslDistroFamily("Ubuntu-24.04"), "Ubuntu");
  assert.equal(AnalyticsService.wslDistroFamily("openSUSE-Tumbleweed"), "openSUSE");
  assert.equal(AnalyticsService.wslDistroFamily("Acme-Client-Secret-Ubuntu"), "other");
  assert.equal(AnalyticsService.wslDistroFamily("  "), undefined);
});
