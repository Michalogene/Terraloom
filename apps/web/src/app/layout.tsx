import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { Footer } from "@/components/site/Footer";
import { Header } from "@/components/site/Header";
import { SimulatedDataBanner } from "@/components/site/SimulatedDataBanner";
import { MAIN_CONTENT_ID, SITE_VIEWPORT, buildRootMetadata } from "@/lib/site-metadata";
import "./globals.css";

export const metadata: Metadata = buildRootMetadata();

export const viewport: Viewport = SITE_VIEWPORT;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="fr">
      <body className="flex min-h-screen flex-col bg-[#0b0f14] text-[#e6edf3] antialiased">
        <a href={`#${MAIN_CONTENT_ID}`} className="tl-skip-link">
          Aller au contenu principal
        </a>
        <Header />
        <SimulatedDataBanner />
        <main id={MAIN_CONTENT_ID} tabIndex={-1} className="flex-1 focus:outline-none">
          {children}
        </main>
        <Footer />
      </body>
    </html>
  );
}
