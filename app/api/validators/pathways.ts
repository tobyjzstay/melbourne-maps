import { Pathway } from "@/types/gtfs";
import { PathwayDirection, PathwayMode } from "@/types/gtfs/pathway";
import { assertEnum, assertPositiveInteger, assertText, assertUniqueId } from "../validator";

export function validatePathways(data: Pathway[]): void {
  assertUniqueId(data, "pathway_id");
  assertText(data, "from_stop_id");
  assertText(data, "to_stop_id");
  assertEnum(data, "pathway_mode", PathwayMode);
  assertEnum(data, "is_bidirectional", PathwayDirection);
  assertPositiveInteger(data, "traversal_time", true);
}
