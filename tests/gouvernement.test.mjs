// Filtre « mesure Gouvernement » du balayage JORF (aucun réseau).
//
// Le journal jorf_mesures_ministres recevait TOUTE nomination nominative d'un
// texte citant un ministre (ordres nationaux, magistrature, enseignement
// supérieur, préfectures, conseils d'administration…) : incident du
// 12/12/2026, 385 mesures sur 7 jours sans un seul membre du Gouvernement.
// Ces tests verrouillent le portage du filtre de la réconciliation (PR #746)
// côté collecteur : mêmes cas que collaborateurs/tests/test_gouvernement_reco.py.
import test from "node:test";
import assert from "node:assert/strict";
import {
  analyserTexteSimple, analyserArticleFreemium,
  estMesureGouvernement, normaliserGouvernement,
} from "../src/jorf.js";

// ---------------------------------------------------------------------------
// 1. Le filtre lui-même (portage des tests Python).
// ---------------------------------------------------------------------------
test("normalisation : accents, casse, ponctuation", () => {
  assert.equal(normaliserGouvernement("Secrétaire d'État, chargée…"),
    "secretaire d etat chargee");
});

test("filtre : nomination de ministre", () => {
  assert.ok(estMesureGouvernement(
    "Décret du 12 décembre 2026 portant nomination de membres du Gouvernement",
    "M. Jean DUPONT est nommé ministre de l'Intérieur."));
});

test("filtre : nomination de secrétaire d'État", () => {
  assert.ok(estMesureGouvernement(
    "Décret du 12 décembre 2026 portant nomination",
    "Mme Marie MARTIN est nommée secrétaire d'État chargée de la Jeunesse."));
});

test("filtre : porte-parole du Gouvernement", () => {
  assert.ok(estMesureGouvernement(
    "Décret du 12 décembre 2026 portant nomination",
    "Mme Camille DURAND est nommée porte-parole du Gouvernement."));
});

test("filtre : cessation d'un membre du Gouvernement", () => {
  assert.ok(estMesureGouvernement(
    "Décret du 12 décembre 2026 portant cessation de fonctions de membre du Gouvernement",
    "Il est mis fin aux fonctions de ministre de la Culture exercées par M. Paul DUBOIS."));
});

test("filtre : cessation du ministre", () => {
  assert.ok(estMesureGouvernement(
    "Décret du 12 décembre 2026 portant cessation de fonctions du ministre de l'Europe et des Affaires étrangères",
    "M. X, ministre de l'Europe et des Affaires étrangères."));
});

test("filtre : magistrature ignorée", () => {
  assert.ok(!estMesureGouvernement(
    "Décret du 9 décembre 2026 portant nomination (magistrature)",
    "Mme X est nommée conseillère à la cour d'appel de Paris."));
});

test("filtre : enseignement supérieur ignoré", () => {
  assert.ok(!estMesureGouvernement(
    "Décret du 4 décembre 2026 portant nomination et affectation (enseignement supérieur)",
    "Mme Nada AFIOUNI, université de Rouen."));
});

test("filtre : sous-préfète ignorée", () => {
  assert.ok(!estMesureGouvernement(
    "Décret du 9 décembre 2026 portant nomination de la secrétaire générale de la préfecture de la Charente-Maritime, sous-préfète de La Rochelle",
    "Mme Catherine FOURCHEROT, administratrice de l'Etat hors classe, est nommée secrétaire générale de la préfecture de la Charente-Maritime."));
});

test("filtre : arrêté du ministre ignoré (intergouvernementale)", () => {
  assert.ok(!estMesureGouvernement(
    "Arrêté du 24 novembre 2026 portant nomination à la commission intergouvernementale franco-italienne",
    "Par arrêté du ministre des transports, Mme Louise DEVRIES, adjointe au sous-directeur, est nommée suppléante du chef de la délégation française."));
});

test("filtre : cessation de sous-préfet ignorée", () => {
  assert.ok(!estMesureGouvernement(
    "Décret du 9 décembre 2026 portant cessation de fonctions du sous-préfet de Bergerac",
    "Il est mis fin aux fonctions de sous-préfet de Bergerac, exercées par M. Frédéric CARRE."));
});

// ---------------------------------------------------------------------------
// 2. Bout en bout sur analyserTexteSimple (le chemin de la veille
// quotidienne, format DILA tar.gz) : le texte intégral d'un décret.
// ---------------------------------------------------------------------------
const texteSimple = ({ nature = "DECRET", titre, corps, id = "JORFTEXT000055000001", datePubli = "2026-12-09" }) =>
  `<?xml version="1.0"?><TEXTE><ID>${id}</ID><NATURE>${nature}</NATURE>`
  + `<TITRE>${titre}</TITRE><TITREFULL>${titre}</TITREFULL>`
  + `<DATE_PUBLI>${datePubli}</DATE_PUBLI><SM/>`
  + `<BLOC_TEXTUEL><CONTENU>${corps}</CONTENU></BLOC_TEXTUEL></TEXTE>`;

test("veille : nomination de ministre journalisée", () => {
  const mesures = analyserTexteSimple(texteSimple({
    titre: "Décret du 8 décembre 2026 portant nomination d'un membre du Gouvernement",
    corps: "M. Jean DUPONT est nommé ministre de l'Intérieur.",
  }), "2026-12-09");
  assert.equal(mesures.length, 1);
  assert.equal(mesures[0].role, "ministre");
  assert.equal(mesures[0].type, "nomination");
  assert.equal(mesures[0].nom, "DUPONT");
});

test("veille : secrétaire d'État journalisé", () => {
  const mesures = analyserTexteSimple(texteSimple({
    titre: "Décret du 8 décembre 2026 portant nomination d'un membre du Gouvernement",
    corps: "Mme Marie MARTIN est nommée secrétaire d'État chargée de la Mer.",
  }), "2026-12-09");
  assert.equal(mesures.length, 1);
  assert.equal(mesures[0].role, "ministre");
});

test("veille : ordre national du Mérite ignoré", () => {
  const mesures = analyserTexteSimple(texteSimple({
    titre: "Décret du 5 décembre 2026 portant promotion et nomination dans l'ordre national du Mérite",
    corps: "Au grade de chevalier : Mme Boussac LOAREC, née Boussac (Sophie), secrétaire générale d'une direction d'une préfecture ; 25 ans de services. M. Boutaty (Abdellatif), président d'une association cultuelle.",
  }), "2026-12-09");
  assert.equal(mesures.length, 0);
});

test("veille : enseignement supérieur ignoré", () => {
  const mesures = analyserTexteSimple(texteSimple({
    titre: "Décret du 4 décembre 2026 portant nomination et affectation (enseignement supérieur)",
    corps: "69e section : Mme Émilie DUBOIS, université de Rouen. Mme Fanny GEORGES, université Lyon-II. Les personnes dont les noms suivent sont nommées en qualité de professeure des universiersités.",
  }), "2026-12-09");
  assert.equal(mesures.length, 0);
});

test("veille : magistrature signée du garde des sceaux ignorée", () => {
  const mesures = analyserTexteSimple(texteSimple({
    titre: "Décret du 8 décembre 2026 portant nomination dans l'ordre judiciaire",
    corps: "Est nommée juge d'application des peunes au tribunal judiciaire de Paris : Mme Claire FONTAINE. Le garde des sceaux, ministre de la justice, Fait à Paris, le 8 décembre 2026.",
  }), "2026-12-09");
  assert.equal(mesures.length, 0);
});

test("veille : sous-préfète nommée par arrêté du ministre ignorée", () => {
  const mesures = analyserTexteSimple(texteSimple({
    nature: "ARRETE",
    titre: "Arrêté du 7 décembre 2026 portant nomination (préfecture)",
    corps: "Par arrêté du ministre de l'intérieur : Mme Sarah LEBLANC, administratrice civile hors classe, est nommée secrétaire générale de la préfecture de la Haute-Garonne.",
  }), "2026-12-09");
  assert.equal(mesures.length, 0);
});

test("veille : collaborateur de cabinet toujours journalisé", () => {
  const mesures = analyserTexteSimple(texteSimple({
    nature: "ARRETE",
    titre: "Arrêté du 7 décembre 2026 portant nomination au cabinet du ministre de l'économie, des finances et de l'industrie",
    corps: "M. Alain BON est nommé conseiller au cabinet du ministre de l'économie, des finances et de l'industrie.",
  }), "2026-12-09");
  assert.equal(mesures.length, 1);
  assert.equal(mesures[0].role, "cabinet");
});

// ---------------------------------------------------------------------------
// 3. analyserArticleFreemium (corpus historique) : même garde.
// ---------------------------------------------------------------------------
const freemium = ({ titre, corps, cid = "JORFARTI000055000001", date = "2026-12-05" }) =>
  `<?xml version="1.0"?><ARTICLE><CONTEXTE><TEXTE cid="${cid}" date_publi="${date}" nature="DECRET">`
  + `<TITRE_TXT>${titre}</TITRE_TXT></TEXTE></CONTEXTE>`
  + `<SM>${corps.includes("PERSONNE") ? "" : ""}</SM>`
  + `<BLOC_TEXTUEL>${corps}</BLOC_TEXTUEL></ARTICLE>`;

test("freemium : ordre du Mérite ignoré", () => {
  const mesures = analyserArticleFreemium(freemium({
    titre: "Décret du 5 décembre 2026 portant promotion et nomination dans l'ordre national du Mérite",
    corps: "Au grade de chevalier : Mme Sophie GIRARD, cheffe de division dans une école de police ; 33 ans de services.",
  }));
  assert.equal(mesures.length, 0);
});
