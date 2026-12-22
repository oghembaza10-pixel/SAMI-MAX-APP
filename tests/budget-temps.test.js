// ==========================================================================
// SAMII OS — LE MARCHAND N'ATTEND PAS CINQ MINUTES
// ==========================================================================
//
// ── LE DÉFAUT, MESURÉ AVANT D'ÉCRIRE UNE LIGNE ───────────────────────────
//
// L'intention était déjà écrite TROIS fois dans geminiService.js, au-dessus
// du délai de chacun des trois relais :
//
//     « un relais muet ne doit pas suspendre la requête du marchand — il
//       doit échouer vite pour laisser sa chance au relais suivant »
//
// 60 s n'est pas « échouer vite », et quatre 60 s à la file encore moins.
//
// Mesuré en instrumentant la VRAIE chaîne — chaque appel remplacé par un
// refus qui note le délai qu'il aurait consommé :
//
//     chat()      →  4 appels  →  240 s  (4,0 min)
//     chatFlux()  →  5 appels  →  300 s  (5,0 min)
//
// chatFlux en fait cinq parce que son repli rappelle chat(), qui refait
// toute la chaîne — et chatFlux est le chemin du chat du QG. C'est donc
// 300 s que voyait le marchand.
//
// Et AUCUNE borne globale n'existait : ni Promise.race, ni échéance, ni
// budget. Mesuré : zéro occurrence dans geminiService.js, brain/planner.js
// et routes/api.js.
//
// ── CE QUE CETTE SUITE GARDE ─────────────────────────────────────────────
//
// Elle APPELLE le service et regarde ce qui part sur le réseau. Elle ne lit
// pas la source : AGENTS.md dit pourquoi — « un test qui lit la source crie
// à tort, puis se tait quand ça compte ». Une garde écrite `if (false && …)`
// passerait un test de source et ne garderait rien.
//
// Elle porte ses CONTRE-EXEMPLES, et ils viennent en PREMIER, exprès :
//
//   1. un tour normal ne doit pas être coupé ;
//   2. quand les échecs sont instantanés, la cascade doit encore essayer
//      TOUT LE MONDE — le budget ne borne que le TEMPS, pas les essais.
//
// Sans eux, « ne jamais rien appeler » satisferait toutes les assertions de
// borne, et on aurait remplacé une attente de cinq minutes par un service
// qui ne demande plus rien à personne.
// ==========================================================================
const path = require("path");
const RACINE = path.join(__dirname, "..");

// Les quatre fournisseurs doivent être CONFIGURÉS, sinon la cascade les
// écarte avant la boucle (« aucune clé configurée ») et cette suite
// mesurerait une chaîne vide au lieu d'une chaîne qui ne répond pas. Posées
// avant tout `require` : config.js lit l'environnement à son chargement.
process.env.GEMINI_API_KEY = "AQ.essai-budget";
process.env.GROQ_API_KEY = "gsk_essai-budget";
process.env.OPENROUTER_API_KEY = "sk-or-essai-budget";
process.env.DEEPSEEK_API_KEY = "sk-ds-essai-budget";

let verifs = 0;
const echecs = [];
function verifier(condition, message) {
    verifs++;
    if (!condition) echecs.push(message);
}

// Un budget court pour la suite : éprouver la borne au vrai budget coûterait
// 10 s d'attente RÉELLE par cas, et un test lent finit par ne plus être
// lancé. 2 s laisse le plancher de 1 s de `delaiDeLAppel` hors du chemin —
// sinon c'est lui qu'on mesurerait, pas le budget.
const BUDGET_ESSAI = 2000;

const axios = require(path.join(RACINE, "node_modules", "axios"));
const vraiPost = axios.post.bind(axios);
const vraiGet = axios.get.bind(axios);

// Chaque scénario repart d'un service NEUF : `KEYS` est lu au chargement, et
// la carte des clés au repos (`saturees`) survit d'un appel à l'autre.
// node_modules est épargné — sinon axios se recharge et perd l'interception.
function serviceNeuf() {
    for (const cle of Object.keys(require.cache)) {
        if (cle.startsWith(RACINE) && !cle.includes("node_modules")) delete require.cache[cle];
    }
    const service = require(path.join(RACINE, "services", "geminiService"));
    service.__test_reglerBudget(BUDGET_ESSAI);
    return service;
}

const EST_FOURNISSEUR = /googleapis|groq|openrouter|deepseek/i;

// `reponse` décide ce que fait chaque appel sortant. On note au passage le
// délai demandé et le temps réellement attendu : c'est la mesure.
function intercepter(reponse) {
    const appels = [];
    for (const verbe of ["post", "get"]) {
        const vrai = verbe === "post" ? vraiPost : vraiGet;
        axios[verbe] = async (url, a, b) => {
            const opts = (verbe === "post" ? b : a) || {};
            if (typeof url === "string" && EST_FOURNISSEUR.test(url)) {
                const trace = { url, delaiDemande: opts.timeout };
                appels.push(trace);
                const depart = Date.now();
                try {
                    return await reponse(trace);
                } finally {
                    trace.attendu = Date.now() - depart;
                }
            }
            return vrai(url, a, b);
        };
    }
    return appels;
}

function rendre() {
    axios.post = vraiPost;
    axios.get = vraiGet;
}

// Une connexion acceptée qui ne répond JAMAIS : axios abandonne au délai.
async function pendre(trace) {
    await new Promise((r) => setTimeout(r, trace.delaiDemande || 60000));
    const e = new Error(`timeout of ${trace.delaiDemande}ms exceeded`);
    e.code = "ECONNABORTED";
    throw e;
}

const TOUR = { message: "salut", context: {}, useTools: false, history: [] };

(async () => {

// ══════════════════════════════════════════════════════════════════════════
// CONTRE-EXEMPLE 1 — UN TOUR NORMAL N'EST PAS COUPÉ
// ══════════════════════════════════════════════════════════════════════════
//
// C'est le contrôle qui empêche cette suite de se satisfaire d'un service
// muet. Gemini répond vite ; rien ne doit être coupé, rien écarté, et le
// drapeau de panne doit rester absent.
console.log("── CONTRE-EXEMPLE : un tour normal ──");
{
    const appels = intercepter(async () => {
        await new Promise((r) => setTimeout(r, 100));
        return { data: {
            candidates: [{ content: { parts: [{ text: "Bonjour, je suis SAMII." }] } }],
            usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 },
            modelVersion: "gemini-essai",
        } };
    });
    const gemini = serviceNeuf();
    const r = await gemini.chat(TOUR);
    rendre();

    verifier(r?.type === "text", `un tour normal rend « ${r?.type} » au lieu d'un texte`);
    verifier(r?.text === "Bonjour, je suis SAMII.",
        "le texte de Gemini n'est pas rendu tel quel : le budget coupe une vraie réponse");
    verifier(r?.degrade !== true,
        "un tour qui a RÉPONDU est marqué en panne : le marchand ne serait plus facturé pour un travail fait");
    verifier(appels.length === 1,
        `${appels.length} appels pour un tour qui a réussi du premier coup — la cascade part pour rien`);
}

// ══════════════════════════════════════════════════════════════════════════
// CONTRE-EXEMPLE 2 — LE BUDGET BORNE LE TEMPS, PAS LES ESSAIS
// ══════════════════════════════════════════════════════════════════════════
//
// Quand chaque fournisseur refuse INSTANTANÉMENT — clé morte, 401, 404 — le
// temps ne s'écoule pas, et la cascade doit encore les essayer tous les
// quatre. C'est elle qui fait qu'un marchand reçoit une réponse quand Gemini
// est en panne ; la borner par erreur serait une panne de plus, pas un
// correctif.
console.log("── CONTRE-EXEMPLE : échecs instantanés, la cascade essaie tout le monde ──");
{
    const appels = intercepter(async () => {
        const e = new Error("Request failed with status code 401");
        e.response = { status: 401, data: { error: { code: 401, message: "API key not valid" } }, headers: {} };
        throw e;
    });
    const gemini = serviceNeuf();
    const r = await gemini.chat(TOUR);
    rendre();

    verifier(appels.length === 4,
        `${appels.length} fournisseurs essayés au lieu de 4 : le budget a coupé une cascade qui ne coûtait pas de temps`);
    const vus = appels.map((a) => a.url).join(" ");
    for (const qui of ["googleapis", "groq", "openrouter", "deepseek"]) {
        verifier(vus.includes(qui), `${qui} n'a pas été essayé alors que rien n'avait consommé de temps`);
    }
    verifier(r?.degrade === true,
        "quatre refus et pourtant aucun drapeau de panne : le tour serait facturé");
}

// ══════════════════════════════════════════════════════════════════════════
// AUCUN APPEL SORTANT NE PART SANS DÉLAI FINI
// ══════════════════════════════════════════════════════════════════════════
//
// `axios.defaults.timeout` vaut 0 : sans délai explicite, une connexion
// acceptée qui se tait attend SANS FIN. C'est la garde que
// cle-gemini-transport.test.js tenait en lisant la source ; ici on la tient
// en regardant ce qui part vraiment.
console.log("── chaque appel part avec un délai fini ──");
{
    const appels = intercepter(async () => {
        const e = new Error("Request failed with status code 401");
        e.response = { status: 401, data: { error: { code: 401 } }, headers: {} };
        throw e;
    });
    const gemini = serviceNeuf();
    await gemini.chat(TOUR);
    rendre();

    verifier(axios.defaults.timeout === 0,
        "axios a maintenant un délai par défaut : cette garde peut être revue");
    for (const a of appels) {
        const qui = (a.url.match(/googleapis|groq|openrouter|deepseek/i) || ["?"])[0];
        verifier(Number.isFinite(a.delaiDemande) && a.delaiDemande > 0,
            `l'appel vers ${qui} part avec un délai « ${a.delaiDemande} » : il peut rester suspendu sans fin`);
        verifier(a.delaiDemande <= 60000,
            `l'appel vers ${qui} demande ${a.delaiDemande} ms — plus que les 60 s d'origine`);
    }
}

// ══════════════════════════════════════════════════════════════════════════
// TOUT PEND, CHEMIN EN BLOC — ON N'OUVRE PAS UN FOURNISSEUR DE PLUS
// ══════════════════════════════════════════════════════════════════════════
//
// C'est LA règle. Couper un appel EN COURS peut tuer une réponse qui
// arrivait ; en COMMENCER un nouveau alors que le marchand attend déjà
// depuis tout le budget ne sert personne — il paie l'attente et reçoit la
// même phrase.
console.log("── tout pend (bloc) : un seul fournisseur ouvert ──");
{
    const appels = intercepter(pendre);
    const gemini = serviceNeuf();
    const depart = Date.now();
    const r = await gemini.chat(TOUR);
    const ecoule = Date.now() - depart;
    rendre();

    verifier(appels.length === 1,
        `${appels.length} fournisseurs ouverts alors que le premier avait déjà consommé tout le budget`);
    // La marge couvre le temps du service lui-même (prompt, registres), pas
    // un second appel : un seul de plus coûterait au moins BUDGET_ESSAI.
    verifier(ecoule < BUDGET_ESSAI + 1200,
        `le marchand a attendu ${ecoule} ms pour un budget de ${BUDGET_ESSAI} ms`);
    verifier(r?.degrade === true, "rien n'a répondu et pourtant aucun drapeau de panne");
    verifier(/budget de temps/.test(String(r?.motif)),
        `le motif ne dit pas que le budget a mordu — « ${String(r?.motif).slice(0, 120)} »`);
    // Les relais écartés doivent être NOMMÉS : une liste qui s'arrête en
    // silence ferait croire qu'ils ont été essayés et ont refusé.
    for (const qui of ["groq", "openrouter", "deepseek"]) {
        verifier(String(r?.motif).includes(qui),
            `${qui} a été écarté sans être nommé dans le motif : le journal accusera le mauvais maillon`);
    }
}

// ══════════════════════════════════════════════════════════════════════════
// TOUT PEND, CHEMIN EN FLUX — LES DEUX ÉTAGES NE S'ADDITIONNENT PAS
// ══════════════════════════════════════════════════════════════════════════
//
// C'est le chemin du chat du QG, et celui qui faisait 300 s : son flux
// Gemini, puis son repli qui rappelle chat() et refait toute la chaîne.
// L'échéance est posée dans chatFlux et TRANSMISE à chat() — sans cette
// transmission, le repli repartirait avec un budget neuf.
console.log("── tout pend (flux) : le repli hérite du temps qui reste ──");
{
    const appels = intercepter(pendre);
    const gemini = serviceNeuf();
    const depart = Date.now();
    const r = await gemini.chatFlux(TOUR, () => {}, () => {});
    const ecoule = Date.now() - depart;
    rendre();

    verifier(appels.length === 1,
        `${appels.length} fournisseurs ouverts sur le chemin en flux : le repli est reparti avec un budget neuf`);
    verifier(ecoule < BUDGET_ESSAI + 1200,
        `le chat du QG a fait attendre ${ecoule} ms pour un budget de ${BUDGET_ESSAI} ms`);
    verifier(r?.degrade === true, "rien n'a répondu et pourtant aucun drapeau de panne");
}

// ══════════════════════════════════════════════════════════════════════════
// DORMIR SUR UN QUOTA NE DOIT PAS MANGER TOUT LE BUDGET
// ══════════════════════════════════════════════════════════════════════════
//
// Sur un vrai 429, ce chemin dormait 5 s AVANT d'avoir essayé autre chose —
// mesuré en rejouant la chaîne avec des 429 : 5,08 s de sommeil réel. Un
// sommeil plus long que le budget laisse le tour sans le temps d'un seul
// appel : on aurait attendu, puis rendu la phrase de panne, sans jamais rien
// demander à personne.
console.log("── un quota ne fait pas dormir plus longtemps que le budget ──");
{
    const appels = intercepter(async () => {
        const e = new Error("Request failed with status code 429");
        e.response = { status: 429, data: { error: { code: 429, status: "RESOURCE_EXHAUSTED" } }, headers: {} };
        throw e;
    });
    const gemini = serviceNeuf();
    const depart = Date.now();
    await gemini.chat(TOUR);
    const ecoule = Date.now() - depart;
    rendre();

    // Le sommeil du réessai vaut 5 s. Avec un budget de 2 s il ne doit pas
    // avoir lieu du tout.
    verifier(ecoule < 5000,
        `le tour a dormi ${ecoule} ms alors que son budget entier valait ${BUDGET_ESSAI} ms`);
    verifier(appels.length >= 1,
        "aucun fournisseur n'a été appelé : on a borné le temps au point de ne plus rien demander");
}

// ══════════════════════════════════════════════════════════════════════════
// LE RÉESSAI DE QUOTA NE REPART PAS AVEC UN BUDGET NEUF
// ══════════════════════════════════════════════════════════════════════════
//
// `chat()` se rappelle LUI-MÊME sur un quota, jusqu'à deux fois. Si
// l'échéance ne voyage pas dans cette récursion, chaque réessai repart avec
// un budget entier — et le budget vaut alors le triple sans que personne le
// voie.
//
// CE CAS EXISTE PARCE QU'UNE MUTATION EST PASSÉE. En retirant `fin` de
// l'appel récursif, la suite restait MUETTE : avec un budget de 2 s, le
// sommeil de 5 s n'a jamais lieu, donc la récursion n'était jamais jouée.
// C'était un trou du test, pas du code — et seul le fait de casser la garde
// à la main l'a montré.
//
// ET CE N'EST PAS PAR UN 429 QU'ON PEUT LE VOIR. Mesuré : sur un quota,
// `postWithRotation` met la clé AU REPOS (carte `saturees`). Le réessai
// suivant ne trouve donc plus aucune clé à essayer, fabrique un 429 marqué
// `__aucuneCleEssayee`, et ce marqueur interdit le sommeil. Il n'y a qu'UN
// seul sommeil — avec ou sans la mutation. Le cas écrit avec un 429 restait
// muet, et c'est en cassant la garde à la main qu'on l'a su.
//
// UNE SURCHARGE, ELLE, NE MET PAS LA CLÉ AU REPOS. `estSurcharge` lit
// `status: "UNAVAILABLE"` — Google dit lui-même que c'est passager — et ce
// n'est pas un quota, donc rien n'est parqué et chaque réessai redemande
// vraiment. Les sommeils valent alors 2 s puis 4 s.
//
// Avec un budget de 7 s :
//
//     échéance transmise      →  2 s, puis le second refusé   ≈ 2 s
//     échéance NON transmise  →  2 s + 4 s sur budget neuf     ≈ 6 s
console.log("── le réessai d'une surcharge hérite du temps qui reste ──");
{
    const appels = intercepter(async () => {
        const e = new Error("Request failed with status code 503");
        e.response = { status: 503, data: { error: { code: 503, status: "UNAVAILABLE" } }, headers: {} };
        throw e;
    });
    const gemini = serviceNeuf();
    gemini.__test_reglerBudget(7000);
    const depart = Date.now();
    await gemini.chat(TOUR);
    const ecoule = Date.now() - depart;
    rendre();

    verifier(ecoule >= 1800,
        `le tour n'a dormi que ${ecoule} ms : le réessai d'une surcharge ne se produit plus du tout`);
    verifier(ecoule < 5000,
        `le tour a dormi ${ecoule} ms — deux sommeils (2 s + 4 s) : la récursion est repartie avec un budget neuf`);
    verifier(appels.length >= 2,
        `${appels.length} appel(s) : le réessai n'a pas eu lieu, ce cas ne mesure rien`);
}

// ══════════════════════════════════════════════════════════════════════════
// LE BUDGET EST LU, PAS RECOPIÉ
// ══════════════════════════════════════════════════════════════════════════
//
// La valeur de production est lue depuis le service. Un test qui recopierait
// « 10000 » se tairait le jour où quelqu'un change la constante.
console.log("── le budget de production est une valeur, pas un oubli ──");
{
    for (const cle of Object.keys(require.cache)) {
        if (cle.startsWith(RACINE) && !cle.includes("node_modules")) delete require.cache[cle];
    }
    const gemini = require(path.join(RACINE, "services", "geminiService"));
    const budget = gemini.__test_budget();
    verifier(Number.isFinite(budget) && budget > 0,
        `le budget de production vaut « ${budget} » : sans valeur finie, la borne ne borne rien`);
    verifier(budget <= 60000,
        `le budget vaut ${budget} ms, soit plus que le délai d'UN seul appel — la borne ne sert à rien`);
}

if (echecs.length) {
    console.log(`\n❌ budget de temps : ${echecs.length} problème(s) sur ${verifs} vérifications\n`);
    echecs.forEach((e) => console.log(`   • ${e}`));
    process.exit(1);
}
console.log(`✅ budget de temps : ${verifs} vérifications passées`);
process.exit(0);

})().catch((err) => {
    rendre();
    console.error("❌ budget de temps : la suite n'a pas pu être jouée —", err.message);
    console.error(err.stack);
    process.exit(1);
});
