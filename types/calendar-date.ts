import { Calendar } from "@/types/calendar";
import { Date, Id } from "@/types/common";

export type CalendarDate = {
  service_id: Calendar["service_id"] | Id;
  date: Date;
  exception_type: ExceptionType;
};

export enum ExceptionType {
  Added = 1,
  Removed = 2,
}
