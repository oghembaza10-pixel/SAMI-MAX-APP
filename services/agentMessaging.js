// ==========================================================================
// SAMII — CANAL A2A SORTANT, SUR APPROBATION EXPLICITE
// ==========================================================================
// L'agent doit avoir été activé par le propriétaire dans son workspace.
// Chaque requête revalide le DNS et épingle l'adresse résolue pendant TLS.
// Aucun redirect, proxy, fichier, URL distante ou secret n'est transmis.
const https = require("https");
const crypto = require("crypto");
const { resoudrePublic } = require("./agentDiscovery");

const VERSION_A2A = "1.0";
const TAILLE_MAX_REPONSE = 256 * 1024;

function texteValide(valeur) {
    if (typeof valeur !== "string") throw new Error("Le message doit être du texte.");
    const texte = valeur.trim();
    if (!texte) throw new Error("Le message ne peut pas être vide.");
    if (Buffer.byteLength(texte, "utf8") > 8000) throw new Error("Le message dépasse la limite de 8 Ko.");
    return texte;
}

function appeler({ endpoint, texte, timeoutMs = 8000 }) {
    return new Promise(async (resolve, reject) => {
        let url;
        try { url = new URL(String(endpoint || "")); }
        catch { return reject(new Error("Endpoint A2A invalide.")); }
        if (url.protocol !== "https:" || !url.hostname || url.username || url.password ||
            url.hash || url.search) {
            return reject(new Error("Endpoint A2A HTTPS invalide."));
        }

        let adresses;
        try { adresses = await resoudrePublic(url.hostname); }
        catch (err) { return reject(err); }

        const id = crypto.randomUUID();
        const corps = JSON.stringify({
            jsonrpc: "2.0",
            id,
            method: "SendMessage",
            params: {
                message: {
                    messageId: crypto.randomUUID(),
                    role: "ROLE_USER",
                    parts: [{ text: texte }],
                },
            },
        });

        const req = https.request({
            protocol: "https:",
            hostname: url.hostname,
            port: url.port || 443,
            path: url.pathname,
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Accept: "application/a2a+json, application/json",
                "Content-Length": Buffer.byteLength(corps),
                "A2A-Version": VERSION_A2A,
                "User-Agent": "SAMII-A2A/1.0",
            },
            timeout: timeoutMs,
            maxHeaderSize: 16 * 1024,
            lookup: (_hostname, opts, callback) => {
                if (opts && opts.all) return callback(null, adresses.map(x => ({ address: x.address, family: x.family })));
                const choisi = adresses[0];
                return callback(null, choisi.address, choisi.family);
            },
        }, res => {
            if (res.statusCode < 200 || res.statusCode >= 300) {
                res.resume();
                return reject(new Error("L'agent distant a répondu HTTP " + res.statusCode + "."));
            }
            let corpsReponse = "";
            let taille = 0;
            res.setEncoding("utf8");
            res.on("data", morceau => {
                taille += Buffer.byteLength(morceau);
                if (taille > TAILLE_MAX_REPONSE) {
                    req.destroy(new Error("Réponse A2A trop volumineuse."));
                    return;
                }
                corpsReponse += morceau;
            });
            res.on("end", () => {
                let json;
                try { json = JSON.parse(corpsReponse); }
                catch { return reject(new Error("Réponse A2A JSON invalide.")); }
                if (json?.jsonrpc !== "2.0" || json?.id !== id) {
                    return reject(new Error("Réponse A2A incohérente."));
                }
                if (json.error) return reject(new Error("L'agent distant a refusé le message."));
                const message = json.result?.message || json.result?.task?.status?.message || null;
                const parts = Array.isArray(message?.parts) ? message.parts : [];
                const reponseTexte = parts.filter(p => typeof p?.text === "string").map(p => p.text).join("\n").slice(0, 8000);
                resolve({ success: true, message: reponseTexte || null, requestId: id, httpStatus: res.statusCode });
            });
        });
        req.on("timeout", () => req.destroy(new Error("Délai de réponse A2A dépassé.")));
        req.on("error", reject);
        req.end(corps);
    });
}

async function envoyer({ agent, texte }) {
    if (!agent || agent.statut !== "active") {
        throw new Error("Agent non autorisé : active-le explicitement dans ton workspace avant tout échange.");
    }
    const contenu = texteValide(texte);
    return appeler({ endpoint: agent.endpoint_url, texte: contenu });
}

module.exports = { VERSION_A2A, texteValide, appeler, envoyer };
