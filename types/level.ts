import type { Float, Text, UniqueId } from "@/types/common";

export type Level = {
  level_id: UniqueId;
  level_index?: Float;
  level_name?: Text;
};
