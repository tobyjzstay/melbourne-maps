import { getTramTracks } from "../osmtracks";

export async function GET() {
  const tracks = await getTramTracks();
  let switches = 0;
  tracks.nodes.forEach((node) => {
    if (node.isSwitch) switches++;
  });
  return Response.json({
    nodes: tracks.nodes.size,
    ways: tracks.ways.length,
    switches,
  });
}
