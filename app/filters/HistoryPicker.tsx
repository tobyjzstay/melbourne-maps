import React from "react";
import { DateTimePicker } from "../components/DateTimePicker";
import { HistoryContext } from "../hooks/useHistory";

// The map's instant picker: DateTimePicker wired to the app-wide clock, so it moves the markers,
// status dots, boards and timelines together. The debug pages use the same control on their own local
// state.
export function HistoryPicker() {
  const { at, setAt, coverage } = React.useContext(HistoryContext);
  return (
    <DateTimePicker
      at={at}
      coverage={coverage}
      label="Show the map at a past instant"
      setAt={setAt}
    />
  );
}
