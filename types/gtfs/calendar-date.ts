import { Calendar } from "@/types/gtfs/calendar";
import { DateString, Id } from "@/types/gtfs/common";

export type CalendarDate = {
  date: DateString;
  exception_type: ExceptionType;
  service_id: Calendar["service_id"] | Id;
};

export enum ExceptionType {
  Added = 1,
  Removed = 2,
}
