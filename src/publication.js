// Registre des publications (P0 n° 7 du programme V5) : mêmes conventions
// que collabs/d1_sync.py (dépôt collaborateurs). Le bot JORF ouvre une
// ligne « en_cours » dans publications_donnees avant la collecte et la
// clôt « publiee » (contrôles consignés) ou « annulee » (note). À chaque
// publication réussie, meta.version_donnees est bumpée
// (<version>|<horodatage UTC>) : la webapp peut dater la dernière
// publication saine et détecter une collecte interrompue.
//
// Requêtes HTTP dédiées (même protocole que src/d1.js, dont `requete` est
// privé) : fetch natif, zéro dépendance, aucune valeur en clair dans les
// logs.

const DEFAUT_BASE = "cc0131d5-69c5-4fb1-aeee-78c76a38632a"; // base dataparl-data

async function requete(sql, valeurs) {
  const manquants = ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_D1_TOKEN"].filter((k) => !process.env[k]);
  if (manquants.length) throw new Error(`Environnement incomplet : ${manquants.join(", ")} absent(s).`);
  const base = (process.env.D1_DATABASE_ID ?? "").trim() || DEFAUT_BASE;
  const reponse = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID}/d1/database/${base}/query`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.CLOUDFLARE_D1_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ sql, params: valeurs }),
    },
  );
  if (!reponse.ok) {
    let detail = "";
    try { detail = (await reponse.json())?.errors?.map((e) => e.message).join(" ; ") ?? ""; } catch {}
    throw new Error(`D1 : HTTP ${reponse.status}${detail ? ` : ${detail}` : ""}`);
  }
  const corps = await reponse.json();
  if (!corps.success) throw new Error(`D1 : ${corps.errors?.[0]?.message ?? "échec inconnu"}`);
  return corps.result?.[0] ?? { results: [], meta: { changes: 0 } };
}

// Ouvre la ligne du registre et retourne sa version (AUTOINCREMENT).
export async function ouvrirPublication(runId, perimetre) {
  await requete(
    "INSERT INTO publications_donnees (run_id, perimetre, statut) VALUES (?, ?, 'en_cours')",
    [runId, perimetre],
  );
  const r = await requete(
    "SELECT version FROM publications_donnees WHERE run_id = ? AND statut = 'en_cours' ORDER BY version DESC LIMIT 1",
    [runId],
  );
  const version = r.results?.[0]?.version;
  if (!version) throw new Error("publications_donnees : ligne « en_cours » introuvable après insertion.");
  return version;
}

// Clôture la ligne : « publiee » (date_publication posée) ou « annulee ».
export async function clorePublication(version, statut, { controles = "", note = "" } = {}) {
  const datePublication = statut === "publiee" ? new Date().toISOString() : null;
  const r = await requete(
    "UPDATE publications_donnees SET statut = ?, controles = ?, note = ?, date_publication = ? WHERE version = ?",
    [statut, controles, note, datePublication, version],
  );
  if ((r.meta?.changes ?? 0) !== 1) {
    throw new Error(`publications_donnees : version ${version} introuvable à la clôture (${statut}).`);
  }
}

// Signal d'invalidation lisible par la webapp : meta.version_donnees.
export async function publierVersionMeta(version) {
  const maintenant = new Date().toISOString();
  await requete(
    "INSERT INTO meta (cle, valeur) VALUES ('version_donnees', ?) ON CONFLICT(cle) DO UPDATE SET valeur = excluded.valeur",
    [`${version}|${maintenant}`],
  );
}