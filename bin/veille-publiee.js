#!/usr/bin/env node
// Veille JORF sous registre des publications (P0 n° 7 du programme V5).
//
//   node bin/veille-publiee.js veille
//   node bin/veille-publiee.js balayer 2026-12-04
//
// Même logique de collecte que bin/jorf-bot.js (balayer, joursBalayes) :
// ce fichier ne fait qu'envelopper la collecte dans le registre — ouvrir
// « en_cours » avant, clôturer « publiee » (contrôles consignés, bump de
// meta.version_donnees) ou « annulee » si la moindre étape échoue. La
// collecte elle-même reste idempotente et inchangée (src/import.js).

import { balayer, joursBalayes } from "../src/import.js";
import { ouvrirPublication, clorePublication, publierVersionMeta } from "../src/publication.js";
import { verifierEnv } from "../src/d1.js";

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const aujourdhui = (offset = 0) => new Date(Date.now() - offset * 86_400_000).toISOString().slice(0, 10);
const FENETRE_VEILLE = 5;

const [commande, ...args] = process.argv.slice(2);

async function collecter() {
  if (commande === "veille") {
    const hier = aujourdhui(1);
    const r = await balayer(aujourdhui(FENETRE_VEILLE), hier);
    console.log(`${r.jours.length} jour(s) traité(s), ${r.enErreur ?? 0} en erreur.`);
    // Même contrat que bin/jorf-bot.js veille : run « incomplet » (code 1)
    // si hier n'est pas balayé — dump DILA pas encore publié — sans que
    // cela annule la publication de ce qui a été importé.
    const vus = await joursBalayes().catch(() => null);
    if (!vus || !vus.has(hier)) {
      console.error(`Veille incomplète : ${hier} reste à balayer (dump DILA pas encore publié ?)`);
      process.exitCode = 1;
    }
    return `${r.jours.length} jour(s), ${r.enErreur ?? 0} en erreur, fenêtre ${aujourdhui(FENETRE_VEILLE)}→${hier}`;
  }
  if (commande === "balayer") {
    const dates = args.filter((a) => ISO.test(a));
    const debut = dates[0];
    const fin = dates[1] ?? aujourdhui(1);
    if (!ISO.test(debut ?? "")) {
      throw new Error("Usage : node bin/veille-publiee.js balayer <debut> [fin]");
    }
    const r = await balayer(debut, fin);
    console.log(`${r.jours.length} jour(s) traité(s), ${r.enErreur ?? 0} en erreur.`);
    return `${r.jours.length} jour(s), ${r.enErreur ?? 0} en erreur, balayage ${debut}→${fin}`;
  }
  throw new Error(`Commande non supportée : « ${commande} » (veille ou balayer).`);
}

async function main() {
  verifierEnv();
  const runId = `jorf-${commande}-${aujourdhui()}`;
  const version = await ouvrirPublication(runId, "jorf");
  console.log(`publications_donnees : version ${version} ouverte (en_cours, run ${runId}).`);
  try {
    const controles = await collecter();
    await clorePublication(version, "publiee", { controles });
    await publierVersionMeta(version);
    console.log(`publications_donnees : version ${version} PUBLIÉE (${controles}).`);
  } catch (e) {
    try {
      await clorePublication(version, "annulee", { note: String(e?.message ?? e).slice(0, 280) });
    } catch (e2) {
      console.error(`publications_donnees : version ${version} restée « en_cours » (${e2?.message ?? e2}).`);
    }
    console.error(`publications_donnees : version ${version} ANNULÉE (${e?.message ?? e}).`);
    throw e;
  }
}

main().catch((e) => { console.error(e?.message ?? e); process.exitCode = 1; });