// SAMII — adaptateur navigateur pour tiny-voca-fr (Apache-2.0).
// Chargement différé : aucun modèle n'est téléchargé tant que la voix n'est pas activée.
let worker = null;
let readyPromise = null;
let sequence = 0;
let audioContext = null;
let activeSource = null;
const pending = new Map();
let rejectLoading = null;

function ensureWorker() {
  if (worker) return worker;
  if (typeof Worker === "undefined") throw new Error("Web Workers indisponibles");
  worker = new Worker("/js/vendor/tiny-voca-fr/worker.js", { type: "module" });
  worker.onmessage = ({ data }) => {
    if (!data || !data.id) return;
    const task = pending.get(data.id);
    if (!task) return;
    if (data.type === "done") {
      pending.delete(data.id);
      task.resolve(data);
    } else if (data.type === "error") {
      pending.delete(data.id);
      task.reject(new Error(data.message || "Échec de synthèse"));
    }
  };
  worker.onerror = (event) => {
    const error = new Error(event.message || "Le moteur français ne démarre pas");
    if (rejectLoading) { const reject = rejectLoading; rejectLoading = null; reject(error); }
    for (const task of pending.values()) task.reject(error);
    pending.clear();
    worker?.terminate();
    worker = null;
    readyPromise = null;
  };
  return worker;
}

export function charger() {
  if (readyPromise) return readyPromise;
  readyPromise = new Promise((resolve, reject) => {
    const instance = ensureWorker();
    const cleanup = () => {
      clearTimeout(timeout);
      instance.removeEventListener("message", onMessage);
      rejectLoading = null;
    };
    const timeout = setTimeout(() => {
      cleanup();
      readyPromise = null;
      reject(new Error("Délai dépassé au chargement du moteur français"));
    }, 90000);
    const onMessage = ({ data }) => {
      if (data?.type === "ready") {
        cleanup();
        resolve(true);
      } else if (data?.type === "error" && data.id == null) {
        cleanup();
        readyPromise = null;
        reject(new Error(data.message || "Chargement du moteur impossible"));
      }
    };
    rejectLoading = (error) => {
      cleanup();
      readyPromise = null;
      reject(error);
    };
    instance.addEventListener("message", onMessage);
    instance.postMessage({ type: "load" });
  });
  return readyPromise;
}

export async function parler(texte) {
  await charger();
  if (!audioContext) {
    const Context = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!Context) throw new Error("AudioContext indisponible");
    audioContext = new Context();
  }
  if (audioContext.state === "suspended") await audioContext.resume();
  const id = ++sequence;
  const audio = await new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    ensureWorker().postMessage({
      type: "speak",
      id,
      text: String(texte || "").slice(0, 4000),
      voice: 1,
      speed: 0.96
    });
  });
  const samples = audio.audio instanceof Float32Array ? audio.audio : new Float32Array(audio.audio);
  const buffer = audioContext.createBuffer(1, samples.length, audio.sampleRate);
  buffer.copyToChannel(samples, 0);
  if (activeSource) {
    try { activeSource.stop(); } catch {}
  }
  const source = audioContext.createBufferSource();
  source.buffer = buffer;
  source.connect(audioContext.destination);
  activeSource = source;
  await new Promise((resolve, reject) => {
    source.onended = () => {
      if (activeSource === source) activeSource = null;
      resolve(true);
    };
    try { source.start(); } catch (error) { reject(error); }
  });
  return true;
}

export function stop() {
  if (activeSource) {
    try { activeSource.stop(); } catch {}
    activeSource = null;
  }
}
