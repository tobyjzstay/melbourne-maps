import { DateString, UniqueId } from "@/types/gtfs/common";

export type Calendar = {
  end_date: DateString;
  friday: Availability;
  monday: Availability;
  saturday: Availability;
  service_id: UniqueId;
  start_date: DateString;
  sunday: Availability;
  thursday: Availability;
  tuesday: Availability;
  wednesday: Availability;
};

export enum Availability {
  NotAvailable = 0,
  Available = 1,
}
