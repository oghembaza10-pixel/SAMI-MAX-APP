// ==========================================================================
// SAMII OS — REGISTRE UNIFIÉ (LECTURE SEULE)
// ==========================================================================
//
// Cette couche rassemble les catalogues qui existent déjà sans les remplacer.
//
// - config/agents.js             : spécialistes internes + missions
// - services/competencesAgents.js: compétences exposées aux agents externes
// - config/moteurs.js            : fournisseurs et modèles IA
//
// Ce fichier ne déclenche aucune exécution, ne donne aucun droit et ne
// transforme pas une compétence en agent. Les décisions restent dans
// brain/agents.js et les contrôles d'accès dans leurs services actuels.
//
// Les agents tiers sont persistés séparément et ne sont ajoutés au catalogue
// qu’à travers une lecture explicitement limitée au compte ET au workspace.
// ==========================================================================

const internes = require("../config/agents");
const competencesExternes = require("./competencesAgents");
const moteurs = require("../config/moteurs");
const agentsExternesStore = require("./agentsExternesStore");

const TYPES = Object.freeze({
    AGENT_INTERNE: "agent_interne",
    AGENT_EXTERNE: "agent_externe",
    MISSION: "mission",
    COMPETENCE: "competence",
    MODELE: "modele",
});

function identifiant(valeur) {
    return String(valeur || "").trim().toLowerCase();
}

function copierTableau(valeur) {
    return Array.isArray(valeur) ? [...valeur] : [];
}

function decrireAgentInterne(agent) {
    if (!agent) return null;
    return {
        id: String(agent.id || ""),
        type: TYPES.AGENT_INTERNE,
        libelle: String(agent.libelle || agent.id || ""),
        famille: agent.famille || null,
        interne: true,
        visible: false,
        effet: agent.effet || "lecture",
        outils: copierTableau(agent.outils),
    };
}

function listeAgentsInternes() {
    return Object.values(internes.AGENTS)
        .map(decrireAgentInterne)
        .filter((agent) => agent && agent.id);
}

function agentInterne(id) {
    const trouve = internes.agent(identifiant(id));
    return decrireAgentInterne(trouve);
}

function decrireMission(mission) {
    if (!mission) return null;
    return {
        id: String(mission.id || ""),
        type: TYPES.MISSION,
        libelle: String(mission.libelle || mission.id || ""),
        domaines: copierTableau(mission.domaines),
        agents: copierTableau(mission.agents),
        effet: mission.effet || "lecture",
        niveauMin: mission.niveauMin || null,
        long: mission.long === true,
        outil: mission.outil || null,
    };
}

function listeMissions() {
    return Object.values(internes.MISSIONS)
        .map(decrireMission)
        .filter((mission) => mission && mission.id);
}

function mission(id) {
    return decrireMission(internes.mission(identifiant(id)));
}

function decrireCompetence(competence) {
    if (!competence) return null;
    return {
        id: String(competence.id || ""),
        type: TYPES.COMPETENCE,
        nom: String(competence.nom || competence.id || ""),
        description: String(competence.description || ""),
        tags: copierTableau(competence.tags),
        examples: copierTableau(competence.examples),
        acces: competence.acces || "cle",
        portee: competence.portee || null,
        plafondParJour: competence.plafondParJour || null,
        executable: typeof competence.executer === "function",
    };
}

function listeCompetencesExternes() {
    return competencesExternes.liste()
        .map(decrireCompetence)
        .filter((competence) => competence && competence.id);
}

function competenceExterne(id) {
    return decrireCompetence(competencesExternes.get(identifiant(id)));
}

function decrireModele(modele) {
    if (!modele) return null;
    return {
        id: String(modele.id || ""),
        type: TYPES.MODELE,
        libelle: String(modele.libelle || modele.id || ""),
        fournisseur: modele.fournisseur || null,
        modele: modele.modele || null,
        disponible: modele.disponible === true,
        indisponibilite: modele.indisponibilite || null,
        capacites: modele.capacites && typeof modele.capacites === "object"
            ? { ...modele.capacites }
            : {},
        donneesGoogle: modele.donneesGoogle === true,
        outilsFiables: copierTableau(modele.outilsFiables),
        rang: Number.isFinite(modele.rang) ? modele.rang : null,
        cout: Number.isFinite(modele.cout) ? modele.cout : null,
    };
}

function listeModeles() {
    return Object.values(moteurs.MOTEURS)
        .map(decrireModele)
        .filter((modele) => modele && modele.id);
}

function modele(id) {
    const cle = identifiant(id);
    return decrireModele(moteurs.MOTEURS[cle] || null);
}

/**
 * Catalogue descriptif global. Les tableaux retournés sont des copies :
 * un consommateur ne peut pas modifier les registres sources par accident.
 */
function catalogue() {
    return {
        version: 1,
        agentsInternes: listeAgentsInternes(),
        agentsExternes: [],
        missions: listeMissions(),
        competencesExternes: listeCompetencesExternes(),
        modeles: listeModeles(),
    };
}


/**
 * Catalogue destiné à un compte connecté : ajoute uniquement les agents
 * tiers enregistrés par CE compte dans CE workspace. Le workspace est
 * obligatoire : aucune lecture transversale entre espaces n’est permise.
 */
async function cataloguePourCompte({ userId, workspaceId } = {}) {
    if (!userId) throw new Error("Compte SAMII requis pour consulter les agents externes.");
    if (!workspaceId) throw new Error("Espace SAMII requis pour consulter les agents externes.");
    const resultat = catalogue();
    const lignes = await agentsExternesStore.lister({ userId, workspaceId });
    resultat.agentsExternes = lignes.map((agent) => ({
        id: String(agent.id),
        type: TYPES.AGENT_EXTERNE,
        nom: String(agent.nom || ""),
        description: String(agent.description || ""),
        endpoint: String(agent.endpoint_url || ""),
        protocol: String(agent.protocol || "a2a"),
        protocolVersion: agent.protocol_version || null,
        version: agent.agent_version || null,
        skills: Array.isArray(agent.skills) ? agent.skills.map(skill => ({ ...skill })) : [],
        capabilities: agent.capabilities && typeof agent.capabilities === "object" ? { ...agent.capabilities } : {},
        statut: agent.statut,
        confiance: agent.confiance,
        derniereVerification: agent.derniere_verification || null,
    }));
    return resultat;
}

async function obtenirAgentExterne({ userId, workspaceId, id }) {
    const agent = await agentsExternesStore.obtenir({ userId, workspaceId, id });
    if (!agent) return null;
    return {
        id: String(agent.id), type: TYPES.AGENT_EXTERNE,
        nom: String(agent.nom || ""), description: String(agent.description || ""),
        endpoint: String(agent.endpoint_url || ""), protocol: agent.protocol,
        protocolVersion: agent.protocol_version || null, version: agent.agent_version || null,
        skills: Array.isArray(agent.skills) ? agent.skills.map(skill => ({ ...skill })) : [],
        capabilities: agent.capabilities && typeof agent.capabilities === "object" ? { ...agent.capabilities } : {},
        statut: agent.statut, confiance: agent.confiance,
    };
}

/**
 * Vérifie les liens entre les registres existants sans exécuter de mission.
 * Les anomalies sont descriptives : aucune réparation automatique.
 */
function diagnostiquer() {
    const anomalies = [];
    const idsAgents = new Set();

    for (const agent of listeAgentsInternes()) {
        if (idsAgents.has(agent.id)) anomalies.push(`agent_interne_duplique:${agent.id}`);
        idsAgents.add(agent.id);
        if (agent.interne !== true) anomalies.push(`agent_non_interne:${agent.id}`);
    }

    for (const m of listeMissions()) {
        for (const idAgent of m.agents) {
            if (!idsAgents.has(idAgent)) {
                anomalies.push(`mission_${m.id}_agent_absent:${idAgent}`);
            }
        }
    }

    const idsCompetences = new Set();
    for (const competence of listeCompetencesExternes()) {
        if (idsCompetences.has(competence.id)) {
            anomalies.push(`competence_dupliquee:${competence.id}`);
        }
        idsCompetences.add(competence.id);
        if (!competence.executable) {
            anomalies.push(`competence_sans_execution:${competence.id}`);
        }
    }

    const idsModeles = new Set();
    for (const modeleIA of listeModeles()) {
        if (idsModeles.has(modeleIA.id)) anomalies.push(`modele_duplique:${modeleIA.id}`);
        idsModeles.add(modeleIA.id);
        if (!modeleIA.fournisseur) anomalies.push(`modele_sans_fournisseur:${modeleIA.id}`);
    }

    return { ok: anomalies.length === 0, anomalies };
}

function obtenir(type, id) {
    const cle = identifiant(id);
    if (!cle) return null;
    switch (type) {
        case TYPES.AGENT_INTERNE: return agentInterne(cle);
        case TYPES.MISSION: return mission(cle);
        case TYPES.COMPETENCE: return competenceExterne(cle);
        case TYPES.MODELE: return modele(cle);
        // Les agents externes n'ont pas encore de registre persistant.
        case TYPES.AGENT_EXTERNE: return null;
        default: return null;
    }
}

module.exports = {
    TYPES,
    catalogue,
    cataloguePourCompte,
    obtenirAgentExterne,
    obtenir,
    listeAgentsInternes,
    agentInterne,
    listeMissions,
    mission,
    listeCompetencesExternes,
    competenceExterne,
    listeModeles,
    modele,
    diagnostiquer,
};
