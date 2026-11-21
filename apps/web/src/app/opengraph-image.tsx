import { ImageResponse } from "next/og";
import { OG_IMAGE_ALT, OG_IMAGE_SIZE, SITE_NAME, SITE_TAGLINE } from "@/lib/site-metadata";

export const alt = OG_IMAGE_ALT;
export const size = { width: OG_IMAGE_SIZE.width, height: OG_IMAGE_SIZE.height };
export const contentType = "image/png";

/** Silhouette de relief stylisée (courbes de niveau) dessinée en SVG pur. */
const RIDGE_PATHS = [
  "M0 470 L160 380 L300 430 L470 300 L640 400 L820 280 L1000 380 L1200 320 L1200 630 L0 630 Z",
  "M0 530 L200 450 L380 500 L560 410 L760 480 L940 400 L1200 470 L1200 630 L0 630 Z",
];

/** Image de partage Open Graph / Twitter, générée au moment du build. */
export default function OpenGraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "64px 72px",
          background: "linear-gradient(135deg, #0b0f14 0%, #101720 55%, #0f2a22 100%)",
          color: "#e6edf3",
          position: "relative",
        }}
      >
        <svg
          width="1200"
          height="630"
          viewBox="0 0 1200 630"
          style={{ position: "absolute", left: 0, top: 0 }}
        >
          <path d={RIDGE_PATHS[0]} fill="rgba(16,185,129,0.16)" />
          <path d={RIDGE_PATHS[1]} fill="rgba(56,189,248,0.12)" />
        </svg>
        <div style={{ display: "flex", alignItems: "center", gap: 20 }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              width: 72,
              height: 72,
              borderRadius: 16,
              border: "2px solid rgba(16,185,129,0.6)",
              background: "rgba(16,185,129,0.18)",
              color: "#6ee7b7",
              fontSize: 30,
              fontWeight: 700,
            }}
          >
            TL
          </div>
          <div style={{ display: "flex", fontSize: 44, fontWeight: 700 }}>{SITE_NAME}</div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 18, maxWidth: 940 }}>
          <div style={{ display: "flex", fontSize: 60, fontWeight: 700, lineHeight: 1.1 }}>
            {SITE_TAGLINE}
          </div>
          <div style={{ display: "flex", fontSize: 28, color: "#94a3b8" }}>
            Solveur déterministe dans le navigateur · Export Godot, Unity, Unreal
          </div>
        </div>
      </div>
    ),
    size,
  );
}
