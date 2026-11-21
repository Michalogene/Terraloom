"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { buttonStyles } from "@/components/ui";
import { AuthButton } from "@/features/auth";

export interface NavItem {
  href: string;
  label: string;
}

export const PRIMARY_NAV_ITEMS: readonly NavItem[] = [
  { href: "/", label: "Accueil" },
  { href: "/studio", label: "Studio" },
  { href: "/catalog", label: "Catalogue" },
  { href: "/contribute", label: "Contribuer" },
  { href: "/maps", label: "Maps" },
];

export function isNavItemActive(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** Barre de navigation principale du site Terraloom. */
export function Header() {
  const pathname = usePathname() ?? "/";
  const [mobileOpen, setMobileOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);

  // Accessibilité : la touche Échap ferme le menu mobile et rend le focus au bouton.
  useEffect(() => {
    if (!mobileOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMobileOpen(false);
        menuButtonRef.current?.focus();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [mobileOpen]);

  return (
    <header className="sticky top-0 z-40 border-b border-[#223042] bg-[#0b0f14]/90 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
        <Link
          href="/"
          className="group flex items-center gap-3 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400"
        >
          <span
            aria-hidden="true"
            className="flex h-9 w-9 items-center justify-center rounded-lg border border-emerald-500/40 bg-emerald-500/15 font-mono text-sm font-bold text-emerald-300 transition-colors group-hover:border-emerald-400 group-hover:bg-emerald-500/25"
          >
            TL
          </span>
          <span className="flex flex-col">
            <span className="text-base font-semibold tracking-tight text-slate-50">Terraloom</span>
            <span className="hidden text-[11px] text-slate-400 sm:block">Mondes 3D déterministes</span>
          </span>
        </Link>

        <nav aria-label="Navigation principale" className="hidden items-center gap-1 md:flex">
          {PRIMARY_NAV_ITEMS.map((item) => {
            const active = isNavItemActive(pathname, item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={[
                  "rounded-lg px-3 py-2 text-sm font-medium transition-colors",
                  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400",
                  active
                    ? "bg-[#151f2b] text-emerald-300 ring-1 ring-inset ring-emerald-500/30"
                    : "text-slate-300 hover:bg-slate-800/60 hover:text-white",
                ].join(" ")}
              >
                {item.label}
              </Link>
            );
          })}
        </nav>

        <div className="flex items-center gap-2">
          <div className="hidden sm:block">
            <AuthButton compact />
          </div>
          <Link
            href="/studio"
            className={buttonStyles({ variant: "primary", size: "sm", className: "hidden sm:inline-flex" })}
          >
            Ouvrir le Studio
          </Link>
          <button
            ref={menuButtonRef}
            type="button"
            aria-expanded={mobileOpen}
            aria-controls="mobile-primary-nav"
            aria-label={mobileOpen ? "Fermer le menu" : "Ouvrir le menu"}
            onClick={() => setMobileOpen((open) => !open)}
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-[#223042] bg-[#101720] text-slate-200 hover:border-[#31445c] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400 md:hidden"
          >
            <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth={2}>
              {mobileOpen ? (
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 6l12 12M18 6L6 18" />
              ) : (
                <path strokeLinecap="round" strokeLinejoin="round" d="M4 7h16M4 12h16M4 17h16" />
              )}
            </svg>
          </button>
        </div>
      </div>

      {mobileOpen ? (
        <nav
          id="mobile-primary-nav"
          aria-label="Navigation mobile"
          className="border-t border-[#223042] bg-[#0b0f14] px-4 py-3 md:hidden"
        >
          <div className="flex flex-col gap-1">
            {PRIMARY_NAV_ITEMS.map((item) => {
              const active = isNavItemActive(pathname, item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  onClick={() => setMobileOpen(false)}
                  className={[
                    "rounded-lg px-3 py-2 text-sm font-medium transition-colors",
                    active
                      ? "bg-[#151f2b] text-emerald-300 ring-1 ring-inset ring-emerald-500/30"
                      : "text-slate-300 hover:bg-slate-800/60 hover:text-white",
                  ].join(" ")}
                >
                  {item.label}
                </Link>
              );
            })}
            <div className="pt-2 sm:hidden">
              <AuthButton compact />
            </div>
            <Link
              href="/studio"
              onClick={() => setMobileOpen(false)}
              className={buttonStyles({ variant: "primary", size: "sm", className: "mt-2 w-full" })}
            >
              Ouvrir le Studio
            </Link>
          </div>
        </nav>
      ) : null}
    </header>
  );
}
