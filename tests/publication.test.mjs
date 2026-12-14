// Tests du registre des publications (src/publication.js) : aucune réseau,
// fetch est remplacé par un stub qui capture les ordres SQL et simule D1.
import test from "node:test";
import assert from "node:assert/strict";

process.env.CLOUDFLARE_ACCOUNT_ID = "compte-test";
process.env.CLOUDFLARE_D1_TOKEN = "jeton-test";
process.env.D1_DATABASE_ID = "base-test";

const { ouvrirPublication, clorePublication, publierVersionMeta } = await import("../src/publication.js");

function stubD1(reponses) {
  const appels = [];
  globalThis.fetch = async (_url, options) => {
    const corps = JSON.parse(options.body);
    appels.push(corps);
    const r = reponses.length ? reponses.shift() : { success: true, result: [{ results: [], meta: { changes: 1 } }] };
    return { ok: true, json: async () => r };
  };
  return appels;
}

test("ouvrirPublication : INSERT en_cours puis SELECT de la version", async () => {
  const appels = stubD1([
    { success: true, result: [{ results: [], meta: { changes: 1 } }] },
    { success: true, result: [{ results: [{ version: 7 }] }] },
  ]);
  const version = await ouvrirPublication("jorf-veille-2026-12-14", "jorf");
  assert.equal(version, 7);
  assert.equal(appels.length, 2);
  assert.match(appels[0].sql, /INSERT INTO publications_donnees/);
  assert.deepEqual(appels[0].params, ["jorf-veille-2026-12-14", "jorf"]);
  assert.match(appels[1].sql, /WHERE run_id = \? AND statut = 'en_cours' ORDER BY version DESC/);
  assert.deepEqual(appels[1].params, ["jorf-veille-2026-12-14"]);
});

test("clorePublication : UPDATE avec date_publication en cas de succès", async () => {
  const appels = stubD1([]);
  await clorePublication(7, "publiee", { controles: "3 jour(s)" });
  assert.equal(appels.length, 1);
  assert.match(appels[0].sql, /UPDATE publications_donnees SET statut = \?/);
  assert.equal(appels[0].params[0], "publiee");
  assert.equal(appels[0].params[1], "3 jour(s)");
  assert.ok(appels[0].params[3]);
  assert.equal(appels[0].params[4], 7);
});

test("clorePublication : annulée sans date_publication, introuvable => erreur", async () => {
  stubD1([]);
  await clorePublication(8, "annulee", { note: "HTTP 500" });
  // changes = 0 : la version n'existe pas, la clôture doit échouer explicitement.
  stubD1([{ success: true, result: [{ results: [], meta: { changes: 0 } }] }]);
  await assert.rejects(() => clorePublication(999, "publiee"), /introuvable à la clôture/);
});

test("publierVersionMeta : upsert meta.version_donnees", async () => {
  const appels = stubD1([]);
  await publierVersionMeta(9);
  assert.equal(appels.length, 1);
  assert.match(appels[0].sql, /INSERT INTO meta \(cle, valeur\)/);
  assert.match(appels[0].sql, /ON CONFLICT\(cle\) DO UPDATE SET valeur = excluded.valeur/);
  assert.match(appels[0].params[0], /^9\|/);
});