"use strict";

// Jeton du Desktop Bridge chiffré par DPAPI Windows, lié au compte Windows
// courant. Aucun secret n'est passé dans les arguments de PowerShell.
const { spawn } = require("node:child_process");

const SCRIPT_SAVE = String.raw`
$ErrorActionPreference = 'Stop'
$root = Join-Path $env:LOCALAPPDATA 'OGTechnology\SAMII'
New-Item -ItemType Directory -Path $root -Force | Out-Null
$token = [Console]::In.ReadToEnd()
if ([string]::IsNullOrWhiteSpace($token)) { throw 'Jeton vide.' }
$secure = ConvertTo-SecureString -String $token -AsPlainText -Force
$encrypted = ConvertFrom-SecureString -SecureString $secure
Set-Content -LiteralPath (Join-Path $root 'device-token.dpapi') -Value $encrypted -NoNewline -Encoding ascii
`;

const SCRIPT_LOAD = String.raw`
$ErrorActionPreference = 'Stop'
$path = Join-Path (Join-Path $env:LOCALAPPDATA 'OGTechnology\SAMII') 'device-token.dpapi'
if (-not (Test-Path -LiteralPath $path)) { exit 3 }
$encrypted = Get-Content -Raw -LiteralPath $path
$secure = ConvertTo-SecureString -String $encrypted
$ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try { [Console]::Out.Write([Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)) }
finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
`;

const SCRIPT_CLEAR = String.raw`
$ErrorActionPreference = 'Stop'
$path = Join-Path (Join-Path $env:LOCALAPPDATA 'OGTechnology\SAMII') 'device-token.dpapi'
if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Force }
`;

function creerStockageJeton({ platform = process.platform, spawnImpl = spawn } = {}) {
    function powershell(script, input = "") {
        if (platform !== "win32") return Promise.reject(new Error("Le stockage DPAPI exige Windows."));
        return new Promise((resolve, reject) => {
            const child = spawnImpl("powershell.exe",
                ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
                { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
            let stdout = "";
            let stderr = "";
            child.stdout.setEncoding("utf8");
            child.stderr.setEncoding("utf8");
            child.stdout.on("data", (chunk) => { stdout = (stdout + chunk).slice(-4096); });
            child.stderr.on("data", (chunk) => { stderr = (stderr + chunk).slice(-4096); });
            child.once("error", reject);
            child.once("close", (code) => {
                if (code === 0) return resolve(stdout.trim());
                if (script === SCRIPT_LOAD && code === 3) return resolve("");
                reject(new Error((stderr || "Échec DPAPI.").trim()));
            });
            child.stdin.end(input);
        });
    }

    return {
        async save(token) {
            if (typeof token !== "string" || !/^[A-Za-z0-9_-]{40,100}$/.test(token)) {
                throw new Error("Format de jeton appareil invalide.");
            }
            await powershell(SCRIPT_SAVE, token);
            return true;
        },
        async load() {
            const token = await powershell(SCRIPT_LOAD);
            return /^[A-Za-z0-9_-]{40,100}$/.test(token) ? token : null;
        },
        async clear() {
            await powershell(SCRIPT_CLEAR);
            return true;
        },
    };
}

module.exports = { creerStockageJeton, SCRIPT_SAVE, SCRIPT_LOAD, SCRIPT_CLEAR };
