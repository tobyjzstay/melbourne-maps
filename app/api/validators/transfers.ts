import { Transfer, TransferType } from "@/types/gtfs";
import { assertEnum, assertNonNegativeInteger, assertText } from "../validator";

export function validateTransfers(data: Transfer[]): void {
  assertText(data, "from_stop_id", true);
  assertText(data, "to_stop_id", true);
  assertText(data, "from_route_id", true);
  assertText(data, "to_route_id", true);
  assertText(data, "from_trip_id", true);
  assertText(data, "to_trip_id", true);
  assertEnum(data, "transfer_type", TransferType);
  assertNonNegativeInteger(data, "min_transfer_time", true);
}
