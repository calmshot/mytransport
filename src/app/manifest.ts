import type { MetadataRoute } from "next";

// Web app manifest (served at /manifest.webmanifest, auto-linked by Next).
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "MY Transport Live",
    short_name: "Transport Live",
    description:
      "Track Malaysia's buses and trains in real time — live positions, arrivals and routes.",
    start_url: "/",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: "#2563eb",
    icons: [
      {
        src: "/icon-192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icon-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icon-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}
