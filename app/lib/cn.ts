// Join class names, dropping falsy entries: cn("base", cond && "extra", className)
export function cn(...classes: (string | false | null | undefined)[]): string {
  return classes.filter(Boolean).join(" ");
}
