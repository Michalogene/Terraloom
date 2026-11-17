import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Footer } from "@/components/site/Footer";
import { Header } from "@/components/site/Header";
import "./globals.css";

export const metadata: Metadata = {
  title: {
    default: "Terraloom — Mondes 3D jouables et catalogue communautaire",
    template: "%s | Terraloom",
  },
  description:
    "Assemblez des mondes 3D déterministes dans votre navigateur à partir d'un catalogue ouvert enrichi par la communauté, puis exportez vers Godot, Unity et Unreal.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="fr">
      <body className="flex min-h-screen flex-col bg-[#0b0f14] text-[#e6edf3] antialiased">
        <Header />
        <main className="flex-1">{children}</main>
        <Footer />
      </body>
    </html>
  );
}
