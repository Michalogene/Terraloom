/**
 * @terraloom/blender-sdk — COULOIR CLAUDE.
 *
 * Côté TypeScript (C10) : localiser Blender (ou Python pour le moteur pur), lancer le runtime avec
 * un délai maximal, relire et contrôler ses sorties contre les schémas des contrats, erreurs typées.
 * Côté Python (`python/terraloom_blender`, C8–C10) : interpréteur de recettes, générateurs,
 * normalisation, porte G1, LOD, vignettes et export GLB.
 */

/** Version du pont ; identique à la version du runtime Python (`SDK_VERSION`, vérifié par les tests). */
export const BLENDER_SDK_VERSION = "0.3.0";

/** Générateurs paramétriques fondateurs (niveau A d'ARCHITECTURE.md §2.1), en plus de `core.shape_program`. */
export const FOUNDING_GENERATOR_IDS = ["veg.tree_broadleaf", "geo.rock"] as const;

export * from "./errors";
export * from "./locate";
export * from "./run";
export * from "./calibration";
