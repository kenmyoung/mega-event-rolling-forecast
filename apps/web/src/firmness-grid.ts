// Certainty grid colouring: a cell's firmness is the average of how firm its
// quantity tier and its rate status are, mapped onto the blue scale.

const RAMP = ['#EEF2FC', '#B7C9F2', '#6F93E8', '#2F5BD3', '#1D3A8A'];

/** 0 = softest, 1 = firmest. */
export function cellFirmness(tierIndex: number, tiers: number, statusIndex: number, statuses: number): number {
  const a = tiers > 1 ? tierIndex / (tiers - 1) : 1;
  const b = statuses > 1 ? statusIndex / (statuses - 1) : 1;
  return (a + b) / 2;
}

export function cellColors(firmness: number): { bg: string; ink: string } {
  const i = Math.round(Math.min(1, Math.max(0, firmness)) * (RAMP.length - 1));
  return { bg: RAMP[i]!, ink: i >= 3 ? '#FFFFFF' : '#15171C' };
}
