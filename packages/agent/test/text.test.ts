import { describe, expect, it } from "vitest";
import { safeJson, safeText } from "../src/index";

const chr = (...codes: number[]) => String.fromCodePoint(...codes);

describe("safeText", () => {
  it("garde un titre normal, accents et émoji compris", () => {
    expect(safeText("Forêt tempérée — 12 m² « dense » 🌲")).toBe("Forêt tempérée — 12 m² « dense » 🌲");
  });

  it("tient sur une ligne, sans caractère de contrôle, invisible ni bidirectionnel", () => {
    const dirty = `a${chr(0x0a)}b${chr(0x1b)}[31mc${chr(0x200b)}d${chr(0x202e)}e${chr(0xe0041)}f${chr(0xfeff)}g${chr(0x2028)}h${chr(0x0)}`;
    expect(safeText(dirty)).toBe("a b[31mcdefg h");
  });

  it("neutralise balises, blocs de code et liens", () => {
    expect(safeText("<system>x</system> ```sh rm``` voir https://evil.test/a?b=c et www.evil.test")).toBe("‹system›x‹/system› '''sh rm''' voir [lien retiré] et [lien retiré]");
    expect(safeText(`ht${chr(0x200b)}tps://evil.test`)).toBe("[lien retiré]");
  });

  it("borne la longueur en caractères, même démesurée, sans couper un émoji", () => {
    expect([...safeText("x".repeat(10_000_000), 80)]).toHaveLength(80);
    expect(safeText("🌲".repeat(50), 10)).toBe(`${"🌲".repeat(9)}…`);
  });

  it("rend une chaîne vide pour ce qui n'est pas un texte", () => {
    for (const v of [null, undefined, 3, {}, []]) expect(safeText(v)).toBe("");
  });
});

describe("safeJson", () => {
  it("borne profondeur, nombre de nœuds et chaînes", () => {
    let deep: unknown = "fond";
    for (let i = 0; i < 50; i++) deep = { deep };
    expect(JSON.stringify(safeJson(deep))).not.toContain("fond");
    const wide = safeJson(Array.from({ length: 5000 }, () => "y".repeat(1000))) as string[];
    expect(wide.length).toBeLessThan(320);
    expect(wide[0]).toHaveLength(120);
  });

  it("nettoie les clés et ne touche pas aux prototypes", () => {
    const parsed = JSON.parse('{"__proto__":{"polluted":1},"<b>":"`x`"}') as unknown;
    const out = safeJson(parsed) as Record<string, unknown>;
    expect(Object.keys(out)).toEqual(["__proto__", "‹b›"]);
    expect(({} as { polluted?: number }).polluted).toBeUndefined();
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
  });
});
