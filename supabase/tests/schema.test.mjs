// Test d'intégration de supabase/schema.sql sur PGlite (Postgres embarqué, 0 € et hors ligne).
//   npm run verify:db
// Émule le strict nécessaire de Supabase (rôles anon/authenticated, auth.users, auth.uid()).
// Non couvert ici : la concurrence réelle entre connexions (SKIP LOCKED), le bucket de
// stockage et pg_cron, qui n'existent que sur un vrai projet Supabase.
// FICHIER GELÉ (ARCHITECTURE.md §9).
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";

const schema = readFileSync(process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), "..", "schema.sql"), "utf8");
const db = new PGlite({ extensions: { pg_trgm } });

let passed = 0, failed = 0;
const ok = (cond, label, extra = "") => {
  if (cond) { passed++; console.log("  ✔", label); }
  else { failed++; console.log("  ✖", label, extra); }
};
const q = async (sql, params) => (await db.query(sql, params)).rows;
const one = async (sql, params) => (await q(sql, params))[0];
const as = async (uid) => db.exec(`select set_config('request.jwt.claim.sub', '${uid ?? ""}', false)`);
const fails = async (fn) => { try { await fn(); return null; } catch (e) { return String(e.message); } };

// ---------- émulation minimale de Supabase ----------
await db.exec(`
  create role anon nologin; create role authenticated nologin; create role service_role nologin;
  create schema auth;
  create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}');
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant usage on schema auth to anon, authenticated;
`);

console.log("1. Exécution du schéma");
await db.exec(schema);
ok(true, "schema.sql s'exécute sans erreur");
await db.exec(schema);
ok(true, "schema.sql est rejouable (idempotent)");
const seedCount = (await one(`select count(*)::int n from tasks`)).n;
ok(seedCount === 8, "8 tâches d'amorçage, pas de doublon après rejeu", `(${seedCount})`);
ok((await one(`select count(*)::int n from task_types`)).n === 11, "11 types de tâches");

const U = ["a", "b", "c", "d", "e"].map((c, i) => `${c.repeat(8)}-0000-4000-8000-00000000000${i + 1}`);
const [A, B, Cc, D, E] = U;
for (const [i, id] of U.entries())
  await db.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)`, [id, `user${i}@example.test`, i === 0 ? { user_name: "Mira Voxel" } : {}]);
const profiles = await q(`select handle from profiles order by handle`);
ok(profiles.length === 5 && profiles.some((p) => p.handle === "mira-voxel"), "profils créés automatiquement à l'inscription", JSON.stringify(profiles));

console.log("2. Attribution et verrouillage");
await as(null);
ok(/authentification/.test(await fails(() => q(`select * from claim_task('{llm}')`))), "claim_task refuse un anonyme");
await as(A);
const t1 = await one(`select * from claim_task('{llm}')`);
ok(t1 && t1.type_id === "material.define" && t1.status === "leased" && t1.lease_owner === A, "A reçoit la tâche la plus prioritaire compatible avec ses capacités", t1?.type_id);
ok(/trop de tâches/.test(await fails(() => q(`select * from claim_task('{llm}')`))), "niveau 0 : un seul bail à la fois");
await as(B);
const t1b = await one(`select * from claim_task('{llm}')`);
ok(t1b && t1b.id !== t1.id, "B reçoit une AUTRE tâche (pas de doublon)");
await q(`select release_task($1)`, [t1b.id]);
const t1c = await one(`select * from claim_task('{llm}', null, $1)`, [[t1b.id]]);
ok(t1c && t1c.id !== t1b.id && t1c.id !== t1.id, "claim_task écarte la tâche exclue (p_exclude_task_ids)");
await q(`select release_task($1)`, [t1c.id]);
ok((await one(`select * from claim_task('{llm}', null, '{}')`))?.id === t1b.id, "liste d'exclusion vide : sans effet");
await q(`select release_task($1)`, [t1b.id]);
ok(/100 au plus/.test(await fails(() => q(`select * from claim_task('{llm}', null, $1)`, [Array.from({ length: 101 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`)]))), "plus de 100 exclusions refusées");
ok((await q(`select 1 from pg_proc where proname = 'claim_task'`)).length === 1, "une seule signature de claim_task (pas de surcharge ambiguë)");
ok((await one(`select status, attempts from tasks where id = $1`, [t1b.id])).status === "queued", "release_task remet la tâche en file");
ok(/aucun bail/.test(await fails(() => q(`select submit_task($1, '{}'::jsonb)`, [t1.id]))), "B ne peut pas soumettre la tâche de A");

console.log("3. Porte G0 et revue par les pairs (quorum 1)");
await as(A);
ok(/result\.item/.test(await fails(() => q(`select submit_task($1, $2::jsonb)`, [t1.id, JSON.stringify({ foo: 1 })]))), "soumission sans item rejetée");
const matItem = { id: "ground.grass.meadow", title: "Herbe de prairie", pbrClass: "ground.grass", tags: [] };
const sub1 = (await one(`select submit_task($1, $2::jsonb) id`, [t1.id, JSON.stringify({ item: matItem })])).id;
const s1 = await one(`select status, quorum from submissions where id = $1`, [sub1]);
ok(s1.status === "in_review" && s1.quorum === 1, "soumission en revue, quorum 1");
const rev1 = await one(`select * from tasks where target_submission_id = $1`, [sub1]);
ok(rev1?.type_id === "logic.review" && rev1.payload.item.id === "ground.grass.meadow" && rev1.payload.rubric.length === 4, "tâche de revue créée avec l'item et la grille");
const aNext = await one(`select * from claim_task('{llm}', '{logic.review}')`);
ok(!aNext, "A ne peut pas relire sa propre soumission");
await as(B);
const bRev = await one(`select * from claim_task('{llm}', '{logic.review}')`);
ok(bRev?.id === rev1.id, "B obtient la revue");
ok(/verdict/.test(await fails(() => q(`select submit_task($1, '{"verdict":"maybe"}'::jsonb)`, [bRev.id]))), "verdict invalide rejeté");
await q(`select submit_task($1, $2::jsonb)`, [bRev.id, JSON.stringify({ verdict: "accept", scores: { plausibility: 4 }, notes: "ok" })]);
ok((await one(`select status from submissions where id = $1`, [sub1])).status === "accepted", "soumission acceptée au quorum");
const cat1 = await one(`select * from catalog_items where slug = 'ground.grass.meadow'`);
ok(cat1?.status === "candidate" && cat1.published_at === null && cat1.kind === "material" && cat1.category === "ground.grass" && cat1.author_id === A, "entrée candidate au catalogue (auto_publish = false)");
const pa = await one(`select accepted_count, reputation from profiles where id = $1`, [A]);
const pb = await one(`select review_count, reputation from profiles where id = $1`, [B]);
ok(pa.accepted_count === 1 && pa.reputation === 6 && pb.review_count === 1 && pb.reputation === 1, "réputation mise à jour (auteur +6, relecteur aligné +1)", JSON.stringify({ pa, pb }));

console.log("4. Asset : rejeu déterministe + revue visuelle + départage (quorum 2)");
await as(A);
const ta = await one(`select * from claim_task('{llm,blender}', '{asset.create}')`);
ok(ta?.type_id === "asset.create", "A réclame une tâche asset.create");
const assetResult = { item: { id: "prop.crate.wood_b", title: "Caisse B", category: "prop", tags: ["crate"], biomes: [] }, recipe: { recipeVersion: 1, generatorId: "core.shape_program", generatorVersion: 1, seed: 1, params: {} }, report: { passed: true, metricsHash: "ab".repeat(32) } };
ok(/glb/.test(await fails(() => q(`select submit_task($1, $2::jsonb)`, [ta.id, JSON.stringify(assetResult)]))), "asset sans artefacts rejeté");
const arts = [{ role: "glb", path: "x/lod0.glb", sha256: "a".repeat(64), bytes: 10 }, { role: "thumbnail", path: "x/front.png", sha256: "b".repeat(64), bytes: 10 }];
const sub2 = (await one(`select submit_task($1, $2::jsonb, $3::jsonb) id`, [ta.id, JSON.stringify(assetResult), JSON.stringify(arts)])).id;
const revs = await q(`select type_id, payload from tasks where target_submission_id = $1 order by type_id`, [sub2]);
ok(revs.length === 2 && revs[0].type_id === "asset.review.visual" && revs[1].type_id === "asset.verify.replay", "2 revues : une visuelle + un rejeu", revs.map((r) => r.type_id).join(","));
ok(revs[0].payload.thumbnailPaths[0] === "x/front.png" && revs[1].payload.expectedMetricsHash === "ab".repeat(32), "charges utiles des revues correctes");
await as(B);
const bv = await one(`select * from claim_task('{blender,vision}')`);
ok(bv?.target_submission_id === sub2, "B prend une revue de l'asset");
const bv2 = await one(`select * from claim_task('{blender,vision}')`).catch(() => null);
await q(`select submit_task($1, $2::jsonb)`, [bv.id, JSON.stringify({ verdict: "accept", scores: {}, notes: "" })]);
const bAgain = await one(`select * from claim_task('{blender,vision}')`);
ok(!bAgain || bAgain.target_submission_id !== sub2, "B ne peut pas voter deux fois sur la même soumission");
if (bAgain) await q(`select release_task($1)`, [bAgain.id]);
await as(Cc);
const cv = await one(`select * from claim_task('{blender,vision}')`);
await q(`select submit_task($1, $2::jsonb)`, [cv.id, JSON.stringify({ verdict: "reject", scores: {}, notes: "silhouette" })]);
ok((await one(`select status, accept_votes, reject_votes from submissions where id = $1`, [sub2])).status === "in_review", "1 pour / 1 contre : toujours en revue");
const tie = await q(`select id from tasks where target_submission_id = $1 and status = 'queued'`, [sub2]);
ok(tie.length === 1, "un relecteur de départage a été ajouté");
await as(D);
const dv = await one(`select * from claim_task('{blender,vision}')`);
await q(`select submit_task($1, $2::jsonb)`, [dv.id, JSON.stringify({ verdict: "accept", scores: {}, notes: "" })]);
ok((await one(`select status from submissions where id = $1`, [sub2])).status === "accepted", "accepté 2 contre 1");
const cat2 = await one(`select * from catalog_items where slug = 'prop.crate.wood_b'`);
ok(cat2?.kind === "asset" && cat2.content_hash === "ab".repeat(32) && cat2.tags[0] === "crate" && cat2.data.version === 1, "asset au catalogue avec son empreinte");
ok((await one(`select reputation from profiles where id = $1`, [Cc])).reputation === -2, "le relecteur minoritaire perd de la réputation");

console.log("5. Rejet : la tâche retourne en file pour quelqu'un d'autre");
await as(E);
const te = await one(`select * from claim_task('{llm}', '{lighting.author}')`);
const sub3 = (await one(`select submit_task($1, $2::jsonb) id`, [te.id, JSON.stringify({ item: { id: "golden_hour", title: "Heure dorée" } })])).id;
await as(B);
const br = await one(`select * from claim_task('{llm}', '{logic.review}')`);
await q(`select submit_task($1, '{"verdict":"reject","notes":"incohérent"}'::jsonb)`, [br.id]);
ok((await one(`select status from submissions where id = $1`, [sub3])).status === "rejected", "soumission rejetée");
ok((await one(`select status from tasks where id = $1`, [te.id])).status === "queued", "la tâche est de nouveau disponible");
await as(E);
const eAgain = await one(`select * from claim_task('{llm}', '{lighting.author}')`);
ok(eAgain && eAgain.id !== te.id, "l'auteur rejeté ne peut pas reprendre la même tâche");
await q(`select release_task($1)`, [eAgain.id]);

console.log("6. Bail expiré");
await as(Cc);
const tc = await one(`select * from claim_task('{llm}', '{material.define}')`);
await db.exec(`update tasks set lease_expires_at = now() - interval '1 minute' where id = '${tc.id}'`);
await as(D);
const td = await one(`select * from claim_task('{llm}', '{material.define}')`);
const tcNow = await one(`select status, lease_owner from tasks where id = $1`, [tc.id]);
ok(tcNow.status !== "leased" || tcNow.lease_owner === D, "le bail expiré de C est récupéré");
await as(Cc);
ok(/aucun bail/.test(await fails(() => q(`select heartbeat_task($1)`, [tc.id])) ?? "") || tcNow.lease_owner !== Cc, "C ne peut plus prolonger son bail perdu");
await as(D);
ok((await one(`select heartbeat_task($1) t`, [td.id])).t instanceof Date, "heartbeat_task prolonge le bail de D");
await q(`select release_task($1)`, [td.id]);

console.log("7. Croissance infinie : méta-tâche -> nouvelles tâches");
await db.exec(`update app_config set value = '1000' where key = 'queue_low_watermark'`);
await as(D);
ok(!(await one(`select * from claim_task('{}')`)), "aucune tâche pour un contributeur sans capacité");
const meta = await one(`select * from tasks where type_id = 'meta.gap_analysis'`);
ok(meta?.status === "queued" && Array.isArray(meta.payload.coverage) && meta.payload.allowedTypeIds.includes("asset.create") && !meta.payload.allowedTypeIds.includes("generator.author") && meta.payload.taxonomy.biome.length >= 8, "la file vide a créé une méta-tâche avec couverture + taxonomie");
ok((await q(`select 1 from tasks where type_id = 'meta.taxonomy_expand'`)).length === 1, "méta-tâche d'extension de taxonomie créée");
await as(E);
ok(!(await one(`select * from claim_task('{llm}', '{meta.gap_analysis}')`)), "niveau de confiance 0 : pas de méta-tâche");
await db.exec(`update profiles set trust_level = 1 where id = '${B}'; update profiles set trust_level = 2 where id = '${A}'`);
await as(B);
const mt = await one(`select * from claim_task('{llm}', '{meta.gap_analysis}')`);
ok(mt?.id === meta.id, "B (niveau 1) réclame la méta-tâche");
const before = (await one(`select count(*)::int n from tasks where origin = 'meta'`)).n;
const proposals = [
  { typeId: "biome.author", title: "Biome : lande atlantique", payload: { biomeId: "atlantic_heath", description: "x", availableAssetTags: [], availableMaterialIds: [] }, rationale: "manque", priority: 120 },
  { typeId: "asset.create", title: "Banc de village en bois", payload: { brief: {} }, rationale: "manque", priority: 9999 },
  { typeId: "material.define", title: "Matériau : herbe de prairie", payload: { pbrClass: "ground.grass" }, rationale: "doublon exact d'une tâche existante", priority: 100 },
  { typeId: "meta.gap_analysis", title: "Encore une analyse des manques", payload: {}, rationale: "emballement", priority: 100 },
  { typeId: "logic.review", title: "Je valide mon propre travail", payload: {}, rationale: "triche", priority: 100 },
  { typeId: "generator.author", title: "Générateur non autorisé", payload: {}, rationale: "hors liste", priority: 100 },
  { typeId: "asset.create", title: "x", payload: {}, rationale: "titre trop court", priority: 100 },
  { typeId: "asset.create", title: "Charge utile invalide", payload: "pas un objet", rationale: "", priority: 100 },
  { typeId: "biome.author", title: "Biome : Lande Atlantique", payload: { biomeId: "atlantic_heath2" }, rationale: "quasi-doublon de la 1re", priority: 100 },
];
const sub4 = (await one(`select submit_task($1, $2::jsonb) id`, [mt.id, JSON.stringify({ proposals })])).id;
await as(Cc);
const mr = await one(`select * from claim_task('{llm}', '{logic.review}')`);
ok(mr?.target_submission_id === sub4, "C relit la méta-tâche");
await q(`select submit_task($1, '{"verdict":"accept","notes":""}'::jsonb)`, [mr.id]);
const created = await q(`select type_id, title, priority, depth, parent_task_id, dedupe_key, created_by from tasks where origin = 'meta' order by title`);
ok(created.length - before === 2, "seules les 2 propositions valides deviennent des tâches (7 filtrées)", created.map((c) => c.title).join(" | "));
const bench = created.find((c) => c.title.startsWith("Banc"));
ok(bench?.priority === 200 && bench.depth === 1 && bench.parent_task_id === meta.id && bench.created_by === B, "priorité plafonnée, profondeur et filiation correctes");

console.log("8. Contributeur de confiance : quorum réduit");
await as(A);
const tq = await one(`select * from claim_task('{llm}', '{biome.author}')`);
const sub5 = (await one(`select submit_task($1, $2::jsonb) id`, [tq.id, JSON.stringify({ item: { id: "atlantic_heath", title: "Lande atlantique", biomes: [] } })])).id;
ok((await one(`select quorum from submissions where id = $1`, [sub5])).quorum === 1, "niveau 2 : quorum 2 ramené à 1");

console.log("9. Vues");
const cov = await q(`select * from catalog_coverage order by kind`);
ok(cov.some((c) => c.kind === "asset" && c.category === "prop" && c.published === 0 && c.candidates === 1) && cov.some((c) => c.kind === "generator" && c.published === 1), "catalog_coverage", JSON.stringify(cov));
const lb = await q(`select handle, rank, points_30d from leaderboard order by rank`);
ok(lb.length === 5 && lb[0].rank === 1 && lb[0].handle === "mira-voxel", "leaderboard", JSON.stringify(lb.slice(0, 2)));
const qs = await one(`select * from queue_stats`);
ok(qs.catalog_published === 2 && qs.accepted_24h >= 3 && qs.active_contributors_24h >= 4 && typeof qs.queued === "number", "queue_stats", JSON.stringify(qs));

console.log("10. Sécurité RLS (rôle authenticated)");
await as(A);
await db.exec(`set role authenticated`);
ok(/permission denied/.test(await fails(() => q(`update profiles set reputation = 99999 where id = '${A}'`))), "impossible de modifier sa réputation");
ok(/permission denied/.test(await fails(() => q(`insert into tasks (type_id, title) values ('asset.create', 'tâche pirate')`))), "impossible d'insérer une tâche directement");
ok(/permission denied/.test(await fails(() => q(`update submissions set status = 'accepted'`))), "impossible de valider une soumission directement");
ok(/permission denied/.test(await fails(() => q(`insert into catalog_items (kind, slug, title, data) values ('asset','x.y','t','{}')`))), "impossible d'écrire dans le catalogue");
ok(/permission denied/.test(await fails(() => q(`select * from app_config`))), "app_config illisible");
ok(/permission denied/.test(await fails(() => q(`select app_private.decide_submission('${sub5}', true)`))), "fonctions internes inaccessibles");
ok((await q(`update profiles set handle = 'mira-v' where id = '${A}' returning handle`)).length === 1, "modifier son propre pseudo : autorisé");
ok((await q(`update profiles set handle = 'pirate' where id = '${B}' returning handle`)).length === 0, "modifier le pseudo d'un autre : sans effet");
const map = await one(`insert into maps (title, blueprint) values ('Ma map', '{"id":"m"}') returning id, owner_id, is_public`);
ok(map.owner_id === A && map.is_public === false, "création d'une map privée (owner_id automatique)");
ok(/permission denied/.test(await fails(() => q(`update maps set likes = 1000000 where id = '${map.id}'`))), "impossible de gonfler ses likes");
ok((await fails(() => q(`select * from claim_task('{}')`))) === null, "claim_task appelable par le rôle authenticated");
await as(B);
ok((await q(`select 1 from maps where id = '${map.id}'`)).length === 0, "la map privée de A est invisible pour B");
ok(/introuvable/.test(await fails(() => q(`select toggle_map_like('${map.id}')`))), "impossible d'aimer une map privée d'autrui");
ok((await q(`select 1 from reviews where submission_id = '${sub5}'`)).length === 0, "revues en cours invisibles");
ok((await q(`select 1 from reviews where submission_id = '${sub1}'`)).length === 1, "revues d'une soumission décidée visibles");
await as(A);
await q(`update maps set is_public = true where id = '${map.id}'`);
await as(B);
ok((await one(`select toggle_map_like('${map.id}') n`)).n === 1, "B aime la map devenue publique");
ok((await one(`select toggle_map_like('${map.id}') n`)).n === 0, "B retire son like");
await db.exec(`reset role; set role anon`);
await as(null);
ok((await q(`select 1 from catalog_items`)).length === 4 && (await q(`select 1 from tasks limit 1`)).length === 1, "lecture publique anonyme du catalogue et des tâches");
ok(/permission denied/.test(await fails(() => q(`select * from claim_task('{llm}')`))), "anon ne peut pas appeler claim_task");
ok(/permission denied/.test(await fails(() => q(`select run_maintenance()`))), "anon ne peut pas appeler run_maintenance");
await db.exec(`reset role; set role authenticated`);
ok(/permission denied/.test(await fails(() => q(`select run_maintenance()`))), "authenticated ne peut pas appeler run_maintenance");
await db.exec(`reset role`);

console.log("11. Publisher (rôle service_role)");
await db.query(`insert into tasks (type_id, title, status, lease_owner, lease_expires_at) values ('lighting.author', 'Bail expiré', 'leased', $1, now() - interval '1 hour')`, [A]);
// Comme sur Supabase, service_role contourne la RLS ; les privilèges viennent du schéma seul.
await db.exec(`alter role service_role bypassrls; set role service_role`);
ok((await fails(() => q(`select run_maintenance()`))) === null, "service_role appelle run_maintenance");
ok((await q(`select 1 from submissions`)).length > 0, "service_role lit les tables");
ok((await q(`update catalog_items set status = 'published', published_at = now() where slug = 'ground.grass.meadow' returning 1 as ok`)).length === 1, "service_role publie une entrée candidate");
ok(/permission denied/.test(await fails(() => q(`update catalog_items set slug = 'x.y'`))), "service_role ne renomme pas une entrée");
ok(/permission denied/.test(await fails(() => q(`update profiles set reputation = 9`))), "service_role ne touche pas aux profils");
ok(/permission denied/.test(await fails(() => q(`insert into tasks (type_id, title) values ('asset.create', 'intrus')`))), "service_role n'insère aucune tâche");
await db.exec(`reset role`);
ok((await one(`select status from tasks where title = 'Bail expiré'`)).status === "queued", "run_maintenance a rendu le bail expiré à la file");

console.log("12. auto_publish = true (développement) publie aussitôt");
await q(`update app_config set value = 'true' where key = 'auto_publish'`);
await as(D);
const tp = await one(`select * from claim_task('{llm}', '{lighting.author}')`);
const sub6 = (await one(`select submit_task($1, $2::jsonb) id`, [tp.id, JSON.stringify({ item: { id: "test_dawn", title: "Aube d'essai" } })])).id;
await q(`select app_private.decide_submission($1, true)`, [sub6]);
ok((await one(`select status from catalog_items where slug = 'test_dawn'`)).status === "published", "publication immédiate quand auto_publish est vrai");

console.log(`\n${failed === 0 ? "RÉSULTAT : OK" : "RÉSULTAT : ÉCHEC"} — ${passed} réussis, ${failed} échoués`);
process.exit(failed === 0 ? 0 : 1);
