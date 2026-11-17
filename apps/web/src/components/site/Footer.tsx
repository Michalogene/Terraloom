import Link from "next/link";
import { CONTRACTS_VERSION } from "@terraloom/contracts";
import { Badge } from "@/components/ui";

const FOOTER_LINKS = [
  { href: "/", label: "Accueil" },
  { href: "/studio", label: "Studio" },
  { href: "/catalog", label: "Catalogue" },
  { href: "/contribute", label: "Contribuer" },
  { href: "/maps", label: "Maps" },
  { href: "/leaderboard", label: "Classement" },
] as const;

/** Pied de page global rappelant les garanties d'architecture et la navigation. */
export function Footer() {
  return (
    <footer className="border-t border-[#223042] bg-[#0b0f14]">
      <div className="mx-auto flex max-w-7xl flex-col gap-8 px-4 py-10 sm:px-6 lg:px-8">
        <div className="grid gap-8 md:grid-cols-2 lg:grid-cols-3">
          <div className="space-y-3">
            <div className="flex items-center gap-2.5">
              <span className="font-mono text-sm font-bold text-emerald-300">TERRALOOM</span>
              <Badge variant="outline">contrats v{CONTRACTS_VERSION}</Badge>
            </div>
            <p className="text-sm leading-relaxed text-slate-400">
              Plateforme ouverte de mondes 3D jouables : un catalogue d&apos;assets standardisés enrichi par la
              communauté et un solveur spatial déterministe dans le navigateur.
            </p>
          </div>

          <div className="space-y-2.5">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">Garanties techniques</h3>
            <ul className="space-y-1.5 text-sm text-slate-400">
              <li>0 € de serveur de calcul — solveur 100 % côté navigateur (Web Worker)</li>
              <li>Zéro clé API stockée côté serveur — clés locales ou copier-coller</li>
              <li>Export universel World Package (.tlw) : Godot 4, Unity 6, Unreal 5</li>
            </ul>
          </div>

          <div className="space-y-2.5">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">Navigation</h3>
            <ul className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
              {FOOTER_LINKS.map((link) => (
                <li key={link.href}>
                  <Link
                    href={link.href}
                    className="text-slate-400 transition-colors hover:text-emerald-300 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400"
                  >
                    {link.label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        </div>

        <div className="flex flex-col items-start justify-between gap-2 border-t border-[#223042] pt-6 text-xs text-slate-500 sm:flex-row sm:items-center">
          <p>Espace canonique : main droite, +Y haut, mètres, Nord = −Z.</p>
          <p>Données de démonstration servies depuis les contrats scellés.</p>
        </div>
      </div>
    </footer>
  );
}
