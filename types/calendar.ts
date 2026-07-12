import { DateString, UniqueId } from "@/types/common";

export type Calendar = {
  service_id: UniqueId;
  monday: Availability;
  tuesday: Availability;
  wednesday: Availability;
  thursday: Availability;
  friday: Availability;
  saturday: Availability;
  sunday: Availability;
  start_date: DateString;
  end_date: DateString;
};

export enum Availability {
  NotAvailable = 0,
  Available = 1,
}
