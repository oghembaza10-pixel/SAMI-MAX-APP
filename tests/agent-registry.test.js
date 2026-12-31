// ==========================================================================
// REGISTRE UNIFIÉ — catalogue descriptif, sans duplication ni exécution
// ==========================================================================

const registry = require("../services/agentRegistry");
const sourceAgents = require("../config/agents");
const sourceCompetences = require("../services/competencesAgents");
const sourceModeles = require("../config/moteurs");

let verifs = 0;
const echecs = [];
function verifier(ok, message) {
    verifs++;
    if (!ok) echecs.push(message);
}

const catalogue = registry.catalogue();

verifier(catalogue.version === 1, "la version du catalogue doit être déclarée");
verifier(catalogue.agentsInternes.length === Object.keys(sourceAgents.AGENTS).length,
    "le catalogue doit reprendre tous les spécialistes internes");
verifier(catalogue.missions.length === Object.keys(sourceAgents.MISSIONS).length,
    "le catalogue doit reprendre toutes les missions");
verifier(catalogue.competencesExternes.length === sourceCompetences.liste().length,
    "le catalogue doit reprendre toutes les compétences externes");
verifier(catalogue.modeles.length === Object.keys(sourceModeles.MOTEURS).length,
    "le catalogue doit reprendre tous les moteurs déclarés");
verifier(Array.isArray(catalogue.agentsExternes) && catalogue.agentsExternes.length === 0,
    "aucun agent tiers ne doit être inventé avant la création de son registre");

for (const agent of catalogue.agentsInternes) {
    verifier(agent.type === registry.TYPES.AGENT_INTERNE, `type incorrect pour ${agent.id}`);
    verifier(agent.interne === true && agent.visible === false,
        `le spécialiste ${agent.id} doit rester interne et invisible`);
}
for (const m of catalogue.missions) {
    for (const id of m.agents) {
        verifier(Boolean(sourceAgents.agent(id)), `la mission ${m.id} référence un agent absent : ${id}`);
    }
}
for (const competence of catalogue.competencesExternes) {
    verifier(competence.executable === true,
        `la compétence ${competence.id} ne doit pas être annoncée sans exécution`);
    verifier(!Object.prototype.hasOwnProperty.call(competence, "executer"),
        `la fonction d'exécution de ${competence.id} ne doit pas être exposée dans le catalogue`);
}
for (const modele of catalogue.modeles) {
    verifier(Boolean(modele.fournisseur), `le modèle ${modele.id} doit identifier son fournisseur`);
    verifier(!JSON.stringify(modele).match(/api.?key|secret|token/i),
        `le descriptif du modèle ${modele.id} ne doit exposer aucun secret`);
}

const avant = registry.listeAgentsInternes().length;
catalogue.agentsInternes.pop();
verifier(registry.listeAgentsInternes().length === avant,
    "modifier une réponse du catalogue ne doit pas modifier le registre source");

verifier(registry.obtenir(registry.TYPES.AGENT_INTERNE, "inconnu") === null,
    "un agent inconnu doit rendre null");
verifier(registry.obtenir("type-inconnu", "x") === null,
    "un type inconnu doit rendre null");

const diagnostic = registry.diagnostiquer();
verifier(diagnostic.ok === true,
    `les registres existants doivent être cohérents : ${diagnostic.anomalies.join(", ")}`);

console.log(echecs.length
    ? `❌ Registre agents : ${echecs.length}/${verifs} échec(s)\n${echecs.join("\n")}`
    : `✅ Registre agents : ${verifs} vérifications.`);
process.exit(echecs.length ? 1 : 0);
