import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import { useGT, useLocale } from "gt-react";

import { cn } from "~/lib/utils";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import type { ComposerControlSize } from "./ComposerControl";
import { contextUsageTone, type OutputSpeed } from "./composerUsageReadouts.logic";

/** Last turn's output speed and a context ring, shown beside the composer's model picker. */
export function ComposerUsageReadouts({
  contextWindow,
  outputSpeed,
  size,
}: {
  readonly contextWindow: ContextWindowSnapshot | null;
  readonly outputSpeed: OutputSpeed | null;
  readonly size: ComposerControlSize;
}) {
  const maxTokens = contextWindow?.maxTokens ?? null;
  const showsContext = contextWindow !== null && maxTokens !== null && maxTokens > 0;
  if (!showsContext && outputSpeed === null) return null;
  return (
    <div
      className={cn(
        "flex shrink-0 items-center text-muted-foreground tabular-nums",
        size === "xs" ? "text-xs" : "text-sm sm:text-xs",
      )}
    >
      {outputSpeed === null ? null : <OutputSpeedReadout speed={outputSpeed} />}
      {showsContext ? (
        <ContextRing usedTokens={contextWindow.usedTokens} maxTokens={maxTokens} />
      ) : null}
    </div>
  );
}

const READOUT_CLASS_NAME =
  "flex h-7 cursor-default items-center whitespace-nowrap rounded-(--control-radius) px-1.5 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

function OutputSpeedReadout({ speed }: { readonly speed: OutputSpeed }) {
  const gt = useGT();
  const locale = useLocale();
  const rate = speed.outputTokens / (speed.durationMs / 1000);
  const rateText = rate.toLocaleString(locale, { maximumFractionDigits: rate < 10 ? 1 : 0 });
  const tokens = speed.outputTokens.toLocaleString(locale);
  // Under 10 s, two decimals keep the shown time in step with the shown rate.
  const seconds = (speed.durationMs / 1000).toLocaleString(locale, {
    maximumFractionDigits: speed.durationMs < 10_000 ? 2 : 1,
  });
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            tabIndex={0}
            className={READOUT_CLASS_NAME}
            aria-label={gt("Last turn output speed: {rate} tokens per second", { rate: rateText })}
          />
        }
      >
        {gt("{rate} tok/s", { rate: rateText })}
      </TooltipTrigger>
      <TooltipPopup side="top">
        <div className="flex flex-col gap-0.5">
          <span className="text-foreground">
            {gt("Last turn: {tokens} output tokens in {seconds} s", { tokens, seconds })}
          </span>
          <span className="text-muted-foreground">
            {speed.waitsExcluded
              ? gt("Model time only. Tool runs and waits for you are left out.")
              : gt("Whole turn time. Tool runs and waits for you are included.")}
          </span>
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}

function ContextRing({
  usedTokens,
  maxTokens,
}: {
  readonly usedTokens: number;
  readonly maxTokens: number;
}) {
  const gt = useGT();
  const locale = useLocale();
  const fill = Math.max(0, Math.min(100, (usedTokens / maxTokens) * 100));
  const percent = Math.round(fill);
  const tone = contextUsageTone(percent);
  const label = gt("Context: {used} / {max} tokens ({percent}%)", {
    used: usedTokens.toLocaleString(locale),
    max: maxTokens.toLocaleString(locale),
    percent,
  });
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            tabIndex={0}
            role="meter"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            aria-label={label}
            className={cn(READOUT_CLASS_NAME, "gap-1")}
          />
        }
      >
        <svg viewBox="0 0 20 20" fill="none" strokeWidth={3} aria-hidden className="size-3.5">
          <circle cx={10} cy={10} r={7.5} className="stroke-muted-foreground/25" />
          {fill > 0 ? (
            <circle
              cx={10}
              cy={10}
              r={7.5}
              pathLength={100}
              strokeDasharray={`${fill} 100`}
              transform="rotate(-90 10 10)"
              className={
                tone === "error"
                  ? "stroke-error"
                  : tone === "warning"
                    ? "stroke-warning"
                    : "stroke-foreground/75"
              }
            />
          ) : null}
        </svg>
        {/* The number keeps the ring from reading as a loading spinner. */}
        <span aria-hidden>{gt("{percent}%", { percent })}</span>
      </TooltipTrigger>
      <TooltipPopup side="top">{label}</TooltipPopup>
    </Tooltip>
  );
}
