import type { Metadata } from "next";
import { StudioShell } from "@/features/studio/StudioShell";
import { getDemoBlueprint } from "@/lib/demo-blueprint";
import { buildPageMetadata } from "@/lib/site-metadata";

export const metadata: Metadata = buildPageMetadata({
  title: "Studio de génération 3D",
  description:
    "Transformez un prompt en MapBlueprint sans coordonnées puis résolvez un monde 3D jouable dans un Web Worker déterministe.",
  path: "/studio",
});

/**
 * La page ne calcule ni ne transporte aucun monde : le catalogue est lu et le monde de démonstration
 * résolu dans le navigateur (Web Worker).
 */
export default function StudioPage() {
  return <StudioShell initialBlueprint={getDemoBlueprint()} />;
}
