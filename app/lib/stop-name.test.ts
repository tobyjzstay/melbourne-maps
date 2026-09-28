import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { formatStopName, stationKey, stopDisplayName } from "./stop-name";

describe("formatStopName", () => {
  test("returns empty for null/undefined/blank", () => {
    assert.equal(formatStopName(null), "");
    assert.equal(formatStopName(undefined), "");
    assert.equal(formatStopName(""), "");
  });

  test("falls back to the original when cleaning would empty it", () => {
    assert.equal(formatStopName("#45"), "#45");
  });

  test("16724: strips a leading stop-sequence prefix", () => {
    assert.equal(
      formatStopName("23-Victoria St/Sydney Rd"),
      "Victoria St/Sydney Rd",
    );
  });

  test("19669: strips a leading letter-suffixed prefix ('53A-')", () => {
    assert.equal(
      formatStopName("53A-Matthews Ave/Keilor Rd"),
      "Matthews Ave/Keilor Rd",
    );
  });

  test("22308: keeps a leading number range (an address, not a stop prefix)", () => {
    assert.equal(formatStopName("166-180 Dohertys Rd"), "166-180 Dohertys Rd");
  });

  test("10311: strips a trailing tram stop number ('#45')", () => {
    assert.equal(
      formatStopName("Glenferrie Rd/Wattletree Rd #45"),
      "Glenferrie Rd/Wattletree Rd",
    );
  });

  test("43477: strips a letter-prefixed stop number ('#D14')", () => {
    assert.equal(
      formatStopName("Southern Cross Station/Collins St #D14"),
      "Southern Cross Station/Collins St",
    );
  });

  test("18108: strips a letter-suffixed stop number ('#7B') and keeps a mid-name range", () => {
    assert.equal(
      formatStopName("Rod Laver Arena/MCG Gates 1-3 #7B"),
      "Rod Laver Arena/MCG Gates 1-3",
    );
  });

  test("18040: strips a stop number after a double space", () => {
    assert.equal(
      formatStopName("Docklands Stadium/La Trobe St  #D1"),
      "Docklands Stadium/La Trobe St",
    );
  });

  test("17849: keeps the full cross-street name", () => {
    assert.equal(
      formatStopName("Spencer St/Bourke St #1"),
      "Spencer St/Bourke St",
    );
  });

  test("14614: keeps 'Station' in a cross-street name", () => {
    assert.equal(
      formatStopName("Prahran Station/High St #30"),
      "Prahran Station/High St",
    );
  });

  test("vic:rail:SAB: normalises 'Railway Station (Suburb)' to 'Station'", () => {
    assert.equal(
      formatStopName("St Albans Railway Station (St Albans)"),
      "St Albans Station",
    );
  });

  test("vic:rail:BAT-V: normalises a plain 'Railway Station' to 'Station'", () => {
    assert.equal(
      formatStopName("Ballarat Railway Station"),
      "Ballarat Station",
    );
  });

  test("17850: normalises a mid-name 'Railway Station' and strips '#1'", () => {
    assert.equal(
      formatStopName("Flinders Street Railway Station/Elizabeth St #1"),
      "Flinders Street Station/Elizabeth St",
    );
  });

  test("29307: keeps a mid-name parenthetical (not a station suburb)", () => {
    assert.equal(
      formatStopName("Greater Avalon Employment Precinct (GAEP)/Canberra Dr"),
      "Greater Avalon Employment Precinct (GAEP)/Canberra Dr",
    );
  });

  test("28993: keeps a non-ASCII apostrophe", () => {
    assert.equal(
      formatStopName("O’Shea Rd/Soldiers Rd"),
      "O’Shea Rd/Soldiers Rd",
    );
  });

  test("11212: leaves an already-clean name unchanged", () => {
    assert.equal(
      formatStopName("Flinders Street Station"),
      "Flinders Street Station",
    );
  });

  test("18030: keeps a truncated ('…') source name", () => {
    assert.equal(
      formatStopName(
        "Melbourne Central & State Library stations/La Trobe St (Melb... #6",
      ),
      "Melbourne Central & State Library stations/La Trobe St (Melb...",
    );
  });

  test("17867: keeps a truncated ('…') hospital/station name", () => {
    assert.equal(
      formatStopName(
        "Royal Melbourne Hospital-Parkville Station/Royal Pde (Melbo... #10",
      ),
      "Royal Melbourne Hospital-Parkville Station/Royal Pde (Melbo...",
    );
  });
});

describe("stationKey", () => {
  test("stationKey: capitalises the first letter of each word", () => {
    assert.equal(stationKey("Flagstaff station"), "Flagstaff Station");
    assert.equal(stationKey("south yarra station"), "South Yarra Station");
  });

  test("stationKey: leaves internal capitals alone", () => {
    assert.equal(stationKey("Jolimont-MCG"), "Jolimont-MCG");
    assert.equal(stationKey("McKinnon Station"), "McKinnon Station");
  });

  test("stationKey: collapses surrounding and repeated whitespace", () => {
    assert.equal(stationKey("  Flagstaff   station "), "Flagstaff Station");
  });

  test("stationKey: agrees case-insensitively across TramTracker's variants", () => {
    assert.equal(
      stationKey("Flagstaff station").toLowerCase(),
      stationKey("Flagstaff Station").toLowerCase(),
    );
  });
});

describe("stopDisplayName", () => {
  const melrose = {
    stop_name: "Melrose St/Flemington Rd #20",
    tt_name: "Melrose St & Flemington Rd",
  };

  test("prefers TramTracker's name", () => {
    assert.equal(stopDisplayName(melrose), "Melrose St & Flemington Rd");
  });

  test("takes the feed's name in debug mode", () => {
    assert.equal(stopDisplayName(melrose, true), "Melrose St/Flemington Rd");
  });

  test("falls back to the feed's name off the tram network", () => {
    const station = {
      stop_name: "Flinders Street Railway Station/Elizabeth St #1",
    };
    assert.equal(
      stopDisplayName(station),
      "Flinders Street Station/Elizabeth St",
    );
  });

  test("falls back to TramTracker's name where the feed has no stop", () => {
    assert.equal(
      stopDisplayName({ tt_name: "Melrose St & Flemington Rd" }, true),
      "Melrose St & Flemington Rd",
    );
  });

  test("returns empty for no stop", () => {
    assert.equal(stopDisplayName(null), "");
  });
});
