// ==========================================================================
// SAMII — DÉCOUVERTE A2A SÛRE
// Récupère une Agent Card sans laisser un endpoint contrôler le réseau SAMII.
// ==========================================================================
const dns = require("dns").promises;
const https = require("https");
const net = require("net");
const { BlockList } = require("net");

const BLOQUES_V4 = new BlockList();
const BLOQUES_V6 = new BlockList();
for (const [range, prefix] of [
    ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
    ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24],
    ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16],
    ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24],
    ["224.0.0.0", 4], ["240.0.0.0", 4],
]) BLOQUES_V4.addSubnet(range, prefix, "ipv4");
for (const [range, prefix] of [
    ["::", 128], ["::1", 128], ["::ffff:0:0", 96], ["64:ff9b:1::", 48],
    ["100::", 64], ["2001:db8::", 32], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8],
]) BLOQUES_V6.addSubnet(range, prefix, "ipv6");

function adressePublique(adresse) {
    const famille = net.isIP(adresse);
    if (!famille) return false;
    return !(famille === 4 ? BLOQUES_V4 : BLOQUES_V6).check(adresse, famille === 4 ? "ipv4" : "ipv6");
}

async function resoudrePublic(hostname) {
    const resultats = await dns.lookup(hostname, { all: true, verbatim: true });
    if (!resultats.length || resultats.some(x => !adressePublique(x.address))) {
        throw new Error("Hôte refusé : adresse IP privée, locale ou réservée.");
    }
    return resultats;
}

function lireCarte(url, adresses) {
    return new Promise((resolve, reject) => {
        const hote = url.hostname;
        const options = {
            protocol: "https:",
            hostname: hote,
            port: url.port || 443,
            path: url.pathname + url.search,
            method: "GET",
            headers: { Accept: "application/json", "User-Agent": "SAMII-Agent-Discovery/1.0" },
            timeout: 5000,
            maxHeaderSize: 16 * 1024,
            lookup: (_hostname, opts, callback) => {
                if (opts && opts.all) return callback(null, adresses.map(x => ({ address: x.address, family: x.family })));
                const choisi = adresses[0];
                return callback(null, choisi.address, choisi.family);
            },
        };
        const req = https.request(options, res => {
            if (res.statusCode !== 200) {
                res.resume();
                return reject(new Error("La carte A2A n'est pas accessible (HTTP " + res.statusCode + ")."));
            }
            const type = String(res.headers["content-type"] || "").toLowerCase();
            if (!type.includes("application/json")) {
                res.resume();
                return reject(new Error("La ressource distante ne renvoie pas du JSON."));
            }
            let corps = "";
            let taille = 0;
            res.setEncoding("utf8");
            res.on("data", morceau => {
                taille += Buffer.byteLength(morceau);
                if (taille > 256 * 1024) {
                    req.destroy(new Error("Carte A2A trop volumineuse (limite 256 Ko)."));
                    return;
                }
                corps += morceau;
            });
            res.on("end", () => {
                try { resolve(JSON.parse(corps)); }
                catch { reject(new Error("La carte A2A contient un JSON invalide.")); }
            });
        });
        req.on("timeout", () => req.destroy(new Error("Délai de découverte dépassé (5 secondes).")));
        req.on("error", reject);
        req.end();
    });
}

/**
 * Accepte une URL HTTPS publique de carte, ou un domaine auquel on ajoute
 * le chemin A2A standard. Pas de redirection, pas d'IP privée, pas de proxy.
 */
async function decouvrirCarte(valeur) {
    let url;
    try { url = new URL(String(valeur || "").trim()); }
    catch { throw new Error("URL de découverte invalide."); }
    if (url.protocol !== "https:" || !url.hostname || url.username || url.password ||
        url.hash || url.search) {
        throw new Error("La découverte exige une URL HTTPS publique sans identifiants, requête ou fragment.");
    }
    if (url.pathname === "/" || url.pathname === "") url.pathname = "/.well-known/agent-card.json";
    if (url.pathname.length > 500 || url.pathname.includes("..")) throw new Error("Chemin de carte invalide.");

    const adresses = await resoudrePublic(url.hostname);
    const carte = await lireCarte(url, adresses);

    // L'endpoint d'exécution déclaré dans la carte est contrôlé maintenant,
    // puis devra être revalidé au moment de chaque future connexion.
    const face = Array.isArray(carte?.supportedInterfaces) ? carte.supportedInterfaces[0] : null;
    if (!face?.url) throw new Error("La carte ne déclare aucun endpoint A2A.");
    let endpoint;
    try { endpoint = new URL(face.url); }
    catch { throw new Error("Endpoint A2A invalide."); }
    if (endpoint.protocol !== "https:" || !endpoint.hostname || endpoint.username || endpoint.password) {
        throw new Error("L'endpoint A2A doit être en HTTPS public.");
    }
    await resoudrePublic(endpoint.hostname);
    return carte;
}

module.exports = { adressePublique, resoudrePublic, decouvrirCarte };
