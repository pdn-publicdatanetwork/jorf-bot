// Client D1 — base dataparl-data (Cloudflare) via l'API HTTP : fetch natif,
// zéro dépendance. Il remplace le client PostgREST Supabase : le projet DATA
// répond HTTP 402 depuis le 11/12/2026 (quota d'egress de l'organisation),
// ce qui silencie la veille JORF. L'interface publique est conservée à
// l'identique (verifierEnv, lire, ecrire, maj, lirePrive, supprimer) : la
// logique métier de import.js et bin/jorf-bot.js ne change pas.
//
// Les paramètres restent au format URLSearchParams « façon PostgREST » déjà
// utilisé par le code (select, col=eq.V, col=in.("A","B"), col=is.null,
// or=(and(a.ilike.X,b.ilike.Y),…), order=col.asc|col.desc, limit, offset) ;
// ils sont traduits en SQL paramétré. Toute forme non employée par le bot
// lève une erreur explicite : pas de traduction silencieuse approximative.
//
// Équivalence ilike : Postgres ILIKE ignorait la casse pour toutes les
// lettres (Unicode). SQLite LIKE ne l'ignore que pour l'ASCII : pour les noms
// accentués, la requête essaie aussi les variantes de casse des lettres
// accentuées (« PRÉVOT » acceptera « prévot »). Les différences d'accents
// (« Eric » vs « Éric ») restaient de toute façon hors champ d'ILIKE.
//
// Limite D1 : au plus 100 paramètres liés par requête ; les INSERT sont donc
// découpés en lots dont la taille s'adapte au nombre de colonnes.

const DEFAUT_BASE = "cc0131d5-69c5-4fb1-aeee-78c76a38632a"; // base dataparl-data
const LIMITE_DEFAUT = 1000; // même garde-fou que PostgREST sans limit explicite
const MAX_PARAMETRES = 90; // marge sous la limite D1 (100 paramètres liés par requête)

const NOM = /^[A-Za-z_][A-Za-z0-9_]*$/;
const NON_ASCII = /[^\x00-\x7F]/;

function assertNom(x, role) {
  if (!NOM.test(x)) throw new Error(`Identifiant ${role} invalide : « ${x} »`);
  return x;
}

function echapperComme(v) {
  return String(v).replace(/[\\%_]/g, (c) => "\\" + c);
}

// Variantes de casse des lettres accentuées : SQLite LIKE ignore la casse
// de l'ASCII uniquement, ILIKE l'ignorait partout.
function variantesCasse(v) {
  const sortir = new Set([echapperComme(v)]);
  if (NON_ASCII.test(v)) {
    sortir.add(echapperComme([...v].map((c) => (NON_ASCII.test(c) ? c.toUpperCase() : c)).join("")));
    sortir.add(echapperComme([...v].map((c) => (NON_ASCII.test(c) ? c.toLowerCase() : c)).join("")));
  }
  return [...sortir];
}

export function verifierEnv() {
  const manquants = ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_D1_TOKEN"].filter((k) => !process.env[k]);
  if (manquants.length) throw new Error(`Environnement incomplet : ${manquants.join(", ")} absent(s).`);
}

// or=(and(a.ilike.X,b.ilike.Y),and(a.ilike.X2,b.ilike.Y2)) : groupes reliés
// par OR, conditions d'un groupe reliées par AND.
export function traduireOr(valeur) {
  const groupes = [...valeur.matchAll(/\(([^()]+)\)/g)].map((m) => m[1]);
  if (!groupes.length) throw new Error(`Paramètre or= non supporté : « ${valeur} »`);
  const morceaux = [];
  const valeurs = [];
  for (const groupe of groupes) {
    const conds = [];
    for (const brut of groupe.split(",")) {
      const m = /^([A-Za-z_][A-Za-z0-9_]*)\.(ilike|eq)\.([\s\S]*)$/.exec(brut.trim());
      if (!m) throw new Error(`Condition « or » non supportée : « ${brut.trim()} »`);
      const [, col, op, val] = m;
      if (op === "eq") {
        conds.push(`${col} = ?`);
        valeurs.push(val);
      } else {
        const variantes = variantesCasse(val);
        conds.push(variantes.length === 1
          ? `${col} LIKE ? ESCAPE '\\'`
          : `(${variantes.map(() => `${col} LIKE ? ESCAPE '\\'`).join(" OR ")})`);
        valeurs.push(...variantes);
      }
    }
    morceaux.push(`(${conds.join(" AND ")})`);
  }
  return { where: morceaux.join(" OR "), valeurs };
}

// Filtres simples (+ or=) : tout est relié par AND, le groupe or parenthésé.
export function traduireWhere(params) {
  const clauses = [];
  const valeurs = [];
  for (const [cle, val] of params.entries()) {
    if (["select", "order", "limit", "offset", "or"].includes(cle)) continue;
    assertNom(cle, "de colonne");
    if (val === "is.null") clauses.push(`${cle} IS NULL`);
    else if (val === "is.not.null") clauses.push(`${cle} IS NOT NULL`);
    else if (val.startsWith("eq.")) {
      clauses.push(`${cle} = ?`);
      valeurs.push(val.slice(3));
    } else if (val.startsWith("in.(") && val.endsWith(")")) {
      const items = [...val.slice(3).matchAll(/"([^"]*)"/g)].map((x) => x[1]);
      if (!items.length) throw new Error(`Filtre ${cle}= non supporté : « ${val} »`);
      clauses.push(`${cle} IN (${items.map(() => "?").join(", ")})`);
      valeurs.push(...items);
    } else throw new Error(`Filtre non supporté : ${cle}=${val}`);
  }
  const or = params.get("or");
  if (or) {
    const o = traduireOr(or);
    clauses.push(`(${o.where})`);
    valeurs.push(...o.valeurs);
  }
  return { where: clauses.join(" AND "), valeurs };
}

function traduireOrder(brut) {
  if (!brut) return "";
  return brut.split(",").map((partie) => {
    const morceaux = partie.trim().split(".");
    const dir = ["asc", "desc"].includes(morceaux[morceaux.length - 1])
      ? morceaux.pop().toUpperCase()
      : "ASC";
    return `${assertNom(morceaux.join("."), "de tri")} ${dir}`;
  }).join(", ");
}

function nombreOuErreur(v, role) {
  if (!/^\d+$/.test(v)) throw new Error(`Paramètre ${role} invalide : « ${v} »`);
  return Number(v);
}

export function sqlLecture(table, params) {
  const colonnes = params.get("select")?.split(",").map((c) => assertNom(c.trim(), "de colonne")).join(", ") ?? "*";
  const f = traduireWhere(params);
  const order = traduireOrder(params.get("order"));
  const limit = params.get("limit") ? nombreOuErreur(params.get("limit"), "limit") : LIMITE_DEFAUT;
  const offset = params.get("offset") ? nombreOuErreur(params.get("offset"), "offset") : 0;
  const sql = `SELECT ${colonnes} FROM ${assertNom(table, "de table")}`
    + (f.where ? ` WHERE ${f.where}` : "")
    + (order ? ` ORDER BY ${order}` : "")
    + ` LIMIT ${limit}`
    + (offset ? ` OFFSET ${offset}` : "");
  return { sql, valeurs: f.valeurs };
}

export function lotsEcriture(table, lignes, pk, maxParametres = MAX_PARAMETRES) {
  assertNom(table, "de table");
  pk.forEach((c) => assertNom(c, "de clé primaire"));
  if (!lignes.length) return [];
  const colonnes = [...new Set(lignes.flatMap((l) => Object.keys(l)))].map((c) => assertNom(c, "de colonne"));
  const majCols = colonnes.filter((c) => !pk.includes(c));
  const conflit = majCols.length
    ? ` ON CONFLICT(${pk.join(", ")}) DO UPDATE SET ${majCols.map((c) => `${c} = excluded.${c}`).join(", ")}`
    : ` ON CONFLICT(${pk.join(", ")}) DO NOTHING`;
  const parLot = Math.max(1, Math.floor(maxParametres / colonnes.length));
  const lots = [];
  for (let i = 0; i < lignes.length; i += parLot) {
    const lot = lignes.slice(i, i + parLot);
    const valeurs = [];
    const tuples = lot.map((l) => `(${colonnes.map((c) => { valeurs.push(l[c] ?? null); return "?"; }).join(", ")})`);
    lots.push({
      sql: `INSERT INTO ${table} (${colonnes.join(", ")}) VALUES ${tuples.join(", ")}${conflit}`,
      valeurs,
    });
  }
  return lots;
}

export function sqlMiseAJour(table, valeurs, params) {
  const cles = Object.keys(valeurs).map((c) => assertNom(c, "de colonne"));
  if (!cles.length) throw new Error("maj : aucune colonne à mettre à jour.");
  const f = traduireWhere(params);
  if (!f.where) throw new Error("maj : refus de mettre à jour toute la table (aucun filtre).");
  const sql = `UPDATE ${assertNom(table, "de table")} SET ${cles.map((c) => `${c} = ?`).join(", ")} WHERE ${f.where}`;
  return { sql, valeurs: [...cles.map((c) => valeurs[c]), ...f.valeurs] };
}

export function sqlSuppression(table, params) {
  const f = traduireWhere(params);
  if (!f.where) throw new Error("supprimer : refus de vider toute la table (aucun filtre).");
  return { sql: `DELETE FROM ${assertNom(table, "de table")} WHERE ${f.where}`, valeurs: f.valeurs };
}

// ---------------------------------------------------------------------------
// Appels réseau (API HTTP D1). Le compte, la base et le jeton viennent de
// l'environnement ; aucune valeur ne doit apparaître en clair dans les logs.
// ---------------------------------------------------------------------------

async function requete(sql, valeurs) {
  verifierEnv();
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
  return corps.result?.[0] ?? { results: [] };
}

const cachePk = new Map();
async function clePrimaire(table) {
  if (cachePk.has(table)) return cachePk.get(table);
  const r = await requete(`PRAGMA table_info(${assertNom(table, "de table")})`, []);
  const pk = (r.results ?? []).filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => c.name);
  if (!pk.length) throw new Error(`Table ${table} : clé primaire introuvable, upsert impossible.`);
  cachePk.set(table, pk);
  return pk;
}

// ---------------------------------------------------------------------------
// Interface publique, identique à l'ancien client PostgREST.
// ---------------------------------------------------------------------------

// Plus de RLS côté D1 : les lectures « publique » et « service » passent par
// la même requête ; les deux exports restent pour ne pas toucher au code appelant.
export async function lire(table, params) {
  return lirePrive(table, params);
}

export async function lirePrive(table, params) {
  const { sql, valeurs } = sqlLecture(table, params);
  const r = await requete(sql, valeurs);
  return r.results ?? [];
}

export async function ecrire(table, lignes) {
  if (!lignes?.length) return;
  const pk = await clePrimaire(table);
  for (const lot of lotsEcriture(table, lignes, pk)) await requete(lot.sql, lot.valeurs);
}

export async function maj(table, valeurs, params) {
  const q = sqlMiseAJour(table, valeurs, params);
  await requete(q.sql, q.valeurs);
}

export async function supprimer(table, params) {
  const { sql, valeurs } = sqlSuppression(table, params);
  await requete(sql, valeurs);
}
