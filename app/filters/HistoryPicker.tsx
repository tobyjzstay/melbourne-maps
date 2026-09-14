import React from "react";
import { DateTimePicker } from "../components/DateTimePicker";
import { HistoryContext } from "../hooks/useHistory";

// The map's own instant picker: the shared control (see InstantPicker) wired to the app-wide clock, so
// changing it moves the markers, the status dots, the boards and every timeline together. The debug
// pages use the same control against their own local state — they are separate documents and share
// nothing with this.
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
