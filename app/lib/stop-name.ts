// Rail-replacement bus stops are dedicated stops (served only by the "-R" routes), named
// "… Rail Replacement Bus Stop". They carry a bogus platform_code ("Replacement bus"), so callers
// must exclude them from platform labelling and otherwise treat them as ordinary stops.
export const isRailReplacementStop = (name: string | undefined): boolean =>
  /rail replacement bus stop/i.test(name ?? "");

// PTV GTFS stop names bake in a stop number, e.g. "Glenferrie Rd/Wattletree Rd #45",
// "Bourke St/Collins St #D18" (Docklands), or "23-Victoria St/Sydney Rd". For display we strip just
// the number — a leading "<n>-" stop-sequence prefix and a trailing " #<token>" tram stop number
// (digits, optionally with a letter like the Docklands "D" or a suffix "A") — keeping the full "A/B"
// cross-street name. The leading strip requires a non-digit to follow so it doesn't eat an address
// range like "166-180 Dohertys Rd". Detection helpers (e.g. isRailReplacementStop) must keep using
// the raw name, not this.
export function formatStopName(name: string | undefined | null): string {
  if (!name) return "";
  const cleaned = name
    .replace(/^\d+-(?=\D)/, "") // leading "23-" stop-sequence prefix (not "166-180" address range)
    .replace(/\s*#[A-Za-z0-9]+\s*$/, "") // trailing "#45" / "#D18" / "#7B" stop number
    .trim();
  return cleaned || name;
}
