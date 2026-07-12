import "maplibre-gl/dist/maplibre-gl.css";
import type { Metadata } from "next";
import { Montserrat } from "next/font/google";
import "./globals.css";

const montserrat = Montserrat({
  variable: "--font-montserrat",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Melbourne Trams",
  description: "Live Melbourne tram map",
  icons: [
    { url: "/icons/icon-16.png", sizes: "16x16", type: "image/png" },
    { url: "/icons/icon-24.png", sizes: "24x24", type: "image/png" },
    { url: "/icons/icon-32.png", sizes: "32x32", type: "image/png" },
    { url: "/icons/icon-64.png", sizes: "64x64", type: "image/png" },
    { url: "/icons/icon-128.png", sizes: "128x128", type: "image/png" },
    { url: "/icons/icon-256.png", sizes: "256x256", type: "image/png" },
    { url: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
  ],
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={`${montserrat.variable} h-full antialiased`}>
      <body className="h-full">{children}</body>
    </html>
  );
}
