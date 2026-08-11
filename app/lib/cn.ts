// Join class names, dropping falsy entries, so a base + conditional classes + a passed-in `className`
// compose without stray/empty segments. Keeps className merging consistent across components:
//   cn("base", cond && "extra", className)
export function cn(...classes: (string | false | null | undefined)[]): string {
  return classes.filter(Boolean).join(" ");
}
