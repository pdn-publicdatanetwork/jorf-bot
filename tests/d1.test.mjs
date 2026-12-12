// Tests du traducteur SQL du client D1 (node --test tests/).
// Aucun réseau : les fonctions traduites sont pures ; les appels HTTP sont
// couverts par le diagnostique (node bin/jorf-bot.js diagnostique).

import test from "node:test";
import assert from "node:assert/strict";
import {
  verifierEnv, traduireOr, traduireWhere, sqlLecture,
  lotsEcriture, sqlMiseAJour, sqlSuppression,
} from "../src/d1.js";

test("traduireOr : rapprochement croisé nom/prénom (chercherParlementaire)", () => {
  const or = "(and(nom.ilike.DUPONT,prenom.ilike.Jean),and(nom.ilike.Jean,prenom.ilike.DUPONT))";
  const r = traduireOr(or);
  assert.equal(
    r.where,
    "(nom LIKE ? ESCAPE '\\' AND prenom LIKE ? ESCAPE '\\') OR (nom LIKE ? ESCAPE '\\' AND prenom LIKE ? ESCAPE '\\')",
  );
  assert.deepEqual(r.valeurs, ["DUPONT", "Jean", "Jean", "DUPONT"]);
});

test("traduireOr : variantes de casse des lettres accentuées (équivalent ILIKE)", () => {
  const r = traduireOr("(and(nom.ilike.PRÉVOT,prenom.ilike.Éric))");
  assert.equal(
    r.where,
    "((nom LIKE ? ESCAPE '\\' OR nom LIKE ? ESCAPE '\\') AND (prenom LIKE ? ESCAPE '\\' OR prenom LIKE ? ESCAPE '\\'))",
  );
  // Variante basculée : seules les lettres accentuées changent de casse
  // (LIKE ignore déjà la casse de l'ASCII), et dédupliquée.
  assert.deepEqual(r.valeurs, ["PRÉVOT", "PRéVOT", "Éric", "éric"]);
});

test("traduireOr : jokers % et _ échappés, pas de variante superflue sans accent", () => {
  const r = traduireOr("(and(nom.ilike.DUP%ON_T))");
  assert.equal(r.where, "(nom LIKE ? ESCAPE '\\')");
  assert.deepEqual(r.valeurs, ["DUP\\%ON\\_T"]);
});

test("traduireWhere : filtres eq, is.null, in.", () => {
  let f = traduireWhere(new URLSearchParams({ collab_cle: "eq.DUPONT-JEAN", fin: "is.null" }));
  assert.equal(f.where, "collab_cle = ? AND fin IS NULL");
  assert.deepEqual(f.valeurs, ["DUPONT-JEAN"]);

  f = traduireWhere(new URLSearchParams({ collab_cle: 'in.("A-B","C-D")' }));
  assert.equal(f.where, "collab_cle IN (?, ?)");
  assert.deepEqual(f.valeurs, ["A-B", "C-D"]);
});

test("traduireWhere : filtre inconnu refusé explicitement", () => {
  assert.throws(() => traduireWhere(new URLSearchParams({ age: "lt.5" })), /Filtre non supporté/);
});

test("sqlLecture : select explicite, sans filtre", () => {
  const { sql, valeurs } = sqlLecture("ministres", new URLSearchParams({
    select: "id,prenom,nom,portefeuille,debut,fin", limit: "2000",
  }));
  assert.equal(sql, "SELECT id, prenom, nom, portefeuille, debut, fin FROM ministres LIMIT 2000");
  assert.deepEqual(valeurs, []);
});

test("sqlLecture : ordre ascendant implicite, pagination", () => {
  const { sql } = sqlLecture("jorf_releves", new URLSearchParams({
    select: "date_jorf", order: "date_jorf.asc", limit: "1000", offset: "2000",
  }));
  assert.equal(sql, "SELECT date_jorf FROM jorf_releves ORDER BY date_jorf ASC LIMIT 1000 OFFSET 2000");
});

test("sqlLecture : order sans direction (sonde du diagnostique)", () => {
  const { sql } = sqlLecture("jorf_releves", new URLSearchParams({
    select: "date_jorf", order: "date_jorf", limit: "5",
  }));
  assert.equal(sql, "SELECT date_jorf FROM jorf_releves ORDER BY date_jorf ASC LIMIT 5");
});

test("sqlLecture : rapprochement complet (or + limit 1)", () => {
  const or = "(and(nom.ilike.DUPONT,prenom.ilike.Jean),and(nom.ilike.Jean,prenom.ilike.DUPONT))";
  const { sql, valeurs } = sqlLecture("parlementaires", new URLSearchParams({ select: "personne_id", or, limit: "1" }));
  assert.equal(
    sql,
    "SELECT personne_id FROM parlementaires WHERE ((nom LIKE ? ESCAPE '\\' AND prenom LIKE ? ESCAPE '\\')"
      + " OR (nom LIKE ? ESCAPE '\\' AND prenom LIKE ? ESCAPE '\\')) LIMIT 1",
  );
  assert.deepEqual(valeurs, ["DUPONT", "Jean", "Jean", "DUPONT"]);
});

test("lotsEcriture : upsert sur la clé primaire, valeurs dans l'ordre", () => {
  const lignes = [
    { id: "CAB-1", ministre_id: "MIN-1", collab_cle: "DUPONT-JEAN", fin: null },
    { id: "CAB-2", ministre_id: "MIN-1", collab_cle: "DUPONT-MARC", fin: null },
  ];
  const lots = lotsEcriture("cabinets_ministeriels", lignes, ["id"]);
  assert.equal(lots.length, 1);
  assert.equal(
    lots[0].sql,
    "INSERT INTO cabinets_ministeriels (id, ministre_id, collab_cle, fin) VALUES (?, ?, ?, ?), (?, ?, ?, ?)"
      + " ON CONFLICT(id) DO UPDATE SET ministre_id = excluded.ministre_id, collab_cle = excluded.collab_cle, fin = excluded.fin",
  );
  assert.deepEqual(lots[0].valeurs, ["CAB-1", "MIN-1", "DUPONT-JEAN", null, "CAB-2", "MIN-1", "DUPONT-MARC", null]);
});

test("lotsEcriture : découpage sous la limite de paramètres liés (D1)", () => {
  const lignes = [1, 2, 3, 4, 5].map((i) => ({
    date_jorf: `2026-12-1${i}`, nb_mesures: i, nb_ministres: i, nb_cabinets: i, erreurs: null, synced_at: "t",
  }));
  const lots = lotsEcriture("jorf_releves", lignes, ["date_jorf"], 12);
  assert.equal(lots.length, 3); // 6 colonnes, 12 paramètres max : 2 lignes par lot
  assert.equal(lots[0].valeurs.length, 12);
  assert.equal(lots[1].valeurs.length, 12);
  assert.equal(lots[2].valeurs.length, 6);
  assert.ok(lots.every((l) => l.sql.includes("ON CONFLICT(date_jorf) DO UPDATE SET")));
  assert.ok(lots.every((l) => l.sql.startsWith("INSERT INTO jorf_releves (date_jorf, nb_mesures")));
  assert.deepEqual(lotsEcriture("jorf_releves", [], ["date_jorf"]), []);
});

test("sqlMiseAJour : cessation de cabinet (mise à jour filtrée)", () => {
  const { sql, valeurs } = sqlMiseAJour(
    "cabinets_ministeriels",
    { fin: "2026-12-01", synced_at: "t" },
    new URLSearchParams({ collab_cle: "eq.DUPONT-JEAN", fin: "is.null" }),
  );
  assert.equal(sql, "UPDATE cabinets_ministeriels SET fin = ?, synced_at = ? WHERE collab_cle = ? AND fin IS NULL");
  assert.deepEqual(valeurs, ["2026-12-01", "t", "DUPONT-JEAN"]);
});

test("sqlSuppression : sonde du diagnostique, et garde anti-table-entière", () => {
  const { sql, valeurs } = sqlSuppression("jorf_releves", new URLSearchParams({ date_jorf: "eq.1970-01-01" }));
  assert.equal(sql, "DELETE FROM jorf_releves WHERE date_jorf = ?");
  assert.deepEqual(valeurs, ["1970-01-01"]);
  assert.throws(() => sqlSuppression("jorf_releves", new URLSearchParams()), /aucun filtre/);
  assert.throws(() => sqlMiseAJour("jorf_releves", { erreurs: "x" }, new URLSearchParams()), /aucun filtre/);
});

test("verifierEnv : message clair si le compte ou le jeton est absent", () => {
  const sauve = { a: process.env.CLOUDFLARE_ACCOUNT_ID, t: process.env.CLOUDFLARE_D1_TOKEN };
  delete process.env.CLOUDFLARE_ACCOUNT_ID;
  delete process.env.CLOUDFLARE_D1_TOKEN;
  assert.throws(() => verifierEnv(), /Environnement incomplet/);
  process.env.CLOUDFLARE_ACCOUNT_ID = "compte-de-test";
  assert.throws(() => verifierEnv(), /CLOUDFLARE_D1_TOKEN/);
  process.env.CLOUDFLARE_ACCOUNT_ID = sauve.a;
  process.env.CLOUDFLARE_D1_TOKEN = sauve.t;
});
