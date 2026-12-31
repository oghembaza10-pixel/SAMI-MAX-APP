const assert = require("assert");
const discovery = require("../services/agentDiscovery");

const refuses = [
    "0.1.2.3", "10.0.0.1", "100.64.0.1", "127.0.0.1",
    "169.254.10.20", "172.16.0.1", "192.168.1.1", "198.18.0.1",
    "203.0.113.10", "224.0.0.1", "::", "::1", "::ffff:127.0.0.1",
    "fc00::1", "fe80::1", "ff02::1", "2001:db8::1",
];
for (const ip of refuses) {
    assert.strictEqual(discovery.adressePublique(ip), false, ip + " doit être refusée");
}
for (const ip of ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"]) {
    assert.strictEqual(discovery.adressePublique(ip), true, ip + " doit être publique");
}
assert.strictEqual(discovery.adressePublique("not-an-ip"), false);
console.log("✅ Découverte A2A : blocage des IP privées, locales, réservées et validation IP publiques.");
