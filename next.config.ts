import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // deploy/update.sh builds beside the live build and swaps it in at restart: next start loads chunks on
  // demand, so building over the directory it serves from breaks pages mid-build.
  distDir: process.env.NEXT_DIST_DIR ?? ".next",
  // Hosts the dev server will serve its own assets to. Next blocks cross-origin requests to dev-only
  // resources by default, so reaching the dev server from anything other than localhost — a phone on the
  // LAN, or over the VPN — fails on /_next/* until the host is listed here.
  //
  // Patterns are matched segment by segment from the right, so a `*` covers one octet of an address the
  // same way it covers one label of a hostname. Ranges rather than fixed addresses because two of the
  // three move: WSL takes a new IP from its NAT on every restart, and DHCP reassigns on the LAN.
  //
  // Development only — this has no effect on a built app.
  allowedDevOrigins: [
    "192.168.0.*", // the LAN
    "10.1.2.*", // WireGuard peers
    "10.1.1.*", // the Pi VPN, which is how a phone on mobile data gets here
    "172.27.*.*", // WSL's own address, which changes whenever WSL restarts
  ],
};

export default nextConfig;
