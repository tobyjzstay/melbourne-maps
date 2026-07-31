import { promisify } from "util";
import zlib from "zlib";
import { getTramTracks } from "../osmtracks";

const gzip = promisify(zlib.gzip);

// The complete physical tram network as drawable geometry: one coordinate list
// per OSM way (flagged one-way vs bidirectional), plus switch (point) locations.
export async function GET() {
  const tracks = await getTramTracks();

  const ways = tracks.ways
    .map((way) => {
      const coords: [number, number][] = [];
      for (const id of way.nodes) {
        const node = tracks.nodes.get(id);
        if (node) coords.push([node.point.latitude, node.point.longitude]);
      }
      return {
        oneway: !(way.forward && way.backward),
        service: way.service ?? null,
        coords,
      };
    })
    .filter((way) => way.coords.length >= 2);

  const switches: [number, number][] = [];
  tracks.nodes.forEach((node) => {
    if (node.isSwitch) switches.push([node.point.latitude, node.point.longitude]);
  });

  const body = await gzip(JSON.stringify({ ways, switches }));
  return new Response(body, {
    headers: {
      "Content-Type": "application/json",
      "Content-Encoding": "gzip",
    },
  });
}
