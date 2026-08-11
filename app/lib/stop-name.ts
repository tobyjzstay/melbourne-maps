// Rail-replacement bus stops are dedicated stops (served only by the "-R" routes), named
// "… Rail Replacement Bus Stop". They carry a bogus platform_code ("Replacement bus"), so callers
// must exclude them from platform labelling and otherwise treat them as ordinary stops.
export const isRailReplacementStop = (name: string | undefined): boolean =>
  /rail replacement bus stop/i.test(name ?? "");

// The single display cleaner for stop names — everything that renders a stop name goes through here.
// PTV GTFS stop names bake in a stop number, e.g. "Glenferrie Rd/Wattletree Rd #45",
// "Bourke St/Collins St #D18" (Docklands), "23-Victoria St/Sydney Rd", or "53A-Matthews Ave/Keilor Rd".
// For display we strip just the number — a leading "<n>-"/"<n><letter>-" stop-sequence prefix and a
// trailing " #<token>" tram stop number (digits, optionally with a letter like the Docklands "D" or a
// suffix "A") — keeping the full "A/B" cross-street name. The leading strip requires a non-digit to
// follow so it doesn't eat an address range like "166-180 Dohertys Rd". Rail PARENT-station names
// arrive as "… Railway Station (Suburb)"
// (the served platforms are already "… Station"); normalise those to the "… Station" form so a
// station reads the same however it's sourced. Detection helpers (e.g. isRailReplacementStop) must
// keep using the raw name, not this.
export function formatStopName(name: string | undefined | null): string {
  if (!name) return "";
  const cleaned = name
    .replace(/^\d+[A-Za-z]?-(?=\D)/, "") // leading "23-" / "53A-" stop-sequence prefix (not "166-180" address range)
    .replace(/\s*#[A-Za-z0-9]+\s*$/, "") // trailing "#45" / "#D18" / "#7B" stop number
    .replace(/\s+Railway Station\b\s*(?:\([^)]*\))?\s*$/i, " Station") // "X Railway Station (Suburb)" → "X Station"
    .trim();
  return cleaned || name;
}
