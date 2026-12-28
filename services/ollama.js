// ==========================================================================
// OLLAMA — MOTEUR LOCAL (OPTIONNEL)
// ==========================================================================
// SAMII Cloud peut fonctionner sans Ollama. Ce service ne fait aucun appel
// réseau au chargement : il contacte l'instance uniquement lorsqu'une
// compétence l'appelle. Sur Render, OLLAMA_BASE_URL doit pointer vers une
// instance accessible de façon privée/sécurisée ; localhost désigne Render,
// pas le PC du fondateur.

const DEFAULT_BASE_URL = "http://127.0.0.1:11434";
const DEFAULT_MODEL = "qwen3:4b";
const SYSTEM_FRANCAIS = "Réponds toujours en français, avec un langage naturel, clair et précis. Si une autre langue est explicitement demandée, utilise cette langue.";

class OllamaService {
    constructor() {
        this.timeoutMs = 120000;
    }

    configuration() {
        return {
            baseUrl: String(process.env.OLLAMA_BASE_URL || DEFAULT_BASE_URL).replace(/\\/+$/, ""),
            model: String(process.env.OLLAMA_MODEL || DEFAULT_MODEL).trim(),
        };
    }

    etat() {
        const { baseUrl, model } = this.configuration();
        return {
            provider: "Ollama",
            configured: Boolean(baseUrl && model),
            baseUrl,
            model,
            localOnlyByDefault: !process.env.OLLAMA_BASE_URL,
            note: "Le modèle doit être téléchargé dans Ollama et le serveur doit être accessible depuis SAMII.",
        };
    }

    async generate(prompt, options = {}) {
        if (typeof prompt !== "string" || !prompt.trim()) {
            return { success: false, provider: "Ollama", response: null, error: "Le prompt doit être un texte non vide." };
        }

        const { baseUrl, model: defaultModel } = this.configuration();
        const model = typeof options.model === "string" && options.model.trim()
            ? options.model.trim()
            : defaultModel;
        const timeoutMs = Number.isFinite(options.timeoutMs)
            ? Math.max(1000, Math.min(options.timeoutMs, 300000))
            : this.timeoutMs;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);

        try {
            const response = await fetch(baseUrl + "/api/generate", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    model,
                    prompt,
                    stream: false,
                    system: options.system
                        ? String(options.system) + "\\n\\n" + SYSTEM_FRANCAIS
                        : SYSTEM_FRANCAIS,
                    ...(options.format ? { format: options.format } : {}),
                    options: options.options && typeof options.options === "object" ? options.options : {},
                }),
                signal: controller.signal,
            });

            if (!response.ok) {
                const detail = (await response.text()).slice(0, 500);
                return {
                    success: false,
                    provider: "Ollama",
                    response: null,
                    error: "Ollama HTTP " + response.status + (detail ? ": " + detail : ""),
                    model,
                };
            }

            const data = await response.json();
            if (typeof data.response !== "string") {
                return { success: false, provider: "Ollama", response: null, error: "Réponse Ollama invalide.", model };
            }

            return {
                success: true,
                provider: "Ollama",
                model: data.model || model,
                response: data.response,
                done: data.done === true,
                totalDuration: data.total_duration ?? null,
                promptEvalCount: data.prompt_eval_count ?? null,
                evalCount: data.eval_count ?? null,
            };
        } catch (error) {
            const timeout = error && error.name === "AbortError";
            return {
                success: false,
                provider: "Ollama",
                response: null,
                model,
                error: timeout
                    ? "Délai dépassé lors de l'appel à Ollama."
                    : "Ollama inaccessible : " + (error.message || "erreur réseau"),
            };
        } finally {
            clearTimeout(timer);
        }
    }

    async verifierConnexion() {
        const { baseUrl, model } = this.configuration();
        try {
            const response = await fetch(baseUrl + "/api/tags", { signal: AbortSignal.timeout(5000) });
            if (!response.ok) return { disponible: false, model, raison: "Ollama répond HTTP " + response.status };
            const data = await response.json();
            const modeles = Array.isArray(data.models) ? data.models.map((m) => m.name).filter(Boolean) : [];
            return {
                disponible: true,
                model,
                modeleInstalle: modeles.includes(model),
                modeles,
            };
        } catch (error) {
            return { disponible: false, model, raison: "Ollama inaccessible : " + (error.message || "erreur réseau") };
        }
    }
}

module.exports = new OllamaService();
