import type { Float, Text, UniqueId } from "@/types/gtfs/common";

export type Level = {
  level_id: UniqueId;
  level_index?: Float;
  level_name?: Text;
};
