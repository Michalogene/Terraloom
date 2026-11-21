import type { Metadata } from "next";
import { StudioShell } from "@/features/studio/StudioShell";
import { getDataSource } from "@/lib/data";
import { buildPageMetadata } from "@/lib/site-metadata";

export const metadata: Metadata = buildPageMetadata({
  title: "Studio de génération 3D",
  description:
    "Transformez un prompt en MapBlueprint sans coordonnées puis résolvez un monde 3D jouable dans un Web Worker déterministe.",
  path: "/studio",
});

export default async function StudioPage() {
  const dataSource = getDataSource();
  const [{ blueprint, world }, catalog] = await Promise.all([
    dataSource.getDemoWorld(),
    dataSource.getCatalogSnapshot(),
  ]);

  return (
    <StudioShell
      initialBlueprint={blueprint}
      initialWorld={world}
      initialCatalog={catalog}
    />
  );
}
