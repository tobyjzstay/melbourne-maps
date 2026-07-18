import { Level } from "@/types/gtfs";
import { assertFloat, assertText, assertUniqueId } from "../validator";

export function validateLevels(data: Level[]): void {
  assertUniqueId(data, "level_id");
  assertFloat(data, "level_index", true);
  assertText(data, "level_name", true);
}
