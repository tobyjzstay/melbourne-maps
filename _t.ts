import { matchVariantByTramRun } from "./app/api/util";
const t = () => process.hrtime.bigint();
const ms = (a: bigint) => Number(process.hrtime.bigint() - a) / 1e6;
// Fake a run's stops — enough to trigger the index build; the match result doesn't matter here.
const stops = ["19497", "19498", "19499", "19500", "46881"].map((stopId) => ({
  stopId,
  estimated: "",
}));
let a = t();
matchVariantByTramRun("aus:vic:vic-03-6:", true, stops);
console.log(
  `matchVariantByTramRun, COLD (builds tramVariantIndex): ${ms(a).toFixed(0)} ms`,
);
a = t();
matchVariantByTramRun("aus:vic:vic-03-96:", false, stops);
console.log(
  `  again, index cached:                                 ${ms(a).toFixed(0)} ms`,
);
a = t();
for (let i = 0; i < 20; i++)
  matchVariantByTramRun("aus:vic:vic-03-1:", true, stops);
console.log(
  `  x20:                                                 ${ms(a).toFixed(0)} ms`,
);
