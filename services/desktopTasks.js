"use strict";

// File de missions du Desktop Bridge. L'identité et le périmètre viennent
// exclusivement de l'appareil vérifié côté serveur, jamais du payload PC.
function idValide(value) {
    return /^\d{1,18}$/.test(String(value || ""));
}

async function creerMission({ db, deviceId, userId, workspaceId = null, communaute, prompt }) {
    if (!idValide(deviceId) || !userId || typeof communaute !== "string"
        || !/^[a-z0-9-]{1,64}$/.test(communaute)
        || typeof prompt !== "string" || !prompt.trim() || prompt.length > 48000) {
        return { ok: false, status: 400, error: "Mission invalide." };
    }
    const rows = await db.query(
        `INSERT INTO desktop_tasks
            (device_id, user_id, workspace_id, community_slug, task_type, payload)
         SELECT d.id, d.user_id, d.workspace_id, d.community_slug, 'llm.generate',
                jsonb_build_object('prompt', $5::text)
           FROM desktop_devices d
           JOIN utilisateurs u ON u.id = d.user_id
          WHERE d.id = $1 AND d.user_id = $2 AND d.community_slug = $3
            AND d.workspace_id IS NOT DISTINCT FROM $4
            AND d.revoked_at IS NULL
            AND d.created_at > NOW() - INTERVAL '90 days'
            AND u.actif = TRUE
            AND COALESCE(u.statut_acces, 'actif') = 'actif'
            AND NOT EXISTS (
                SELECT 1 FROM desktop_tasks active
                 WHERE active.device_id = d.id
                   AND active.status IN ('queued', 'leased')
            )
            AND (
                SELECT COUNT(*) FROM desktop_tasks recent
                 WHERE recent.device_id = d.id
                   AND recent.created_at > NOW() - INTERVAL '15 minutes'
            ) < 10
         RETURNING id, status, created_at`,
        [String(deviceId), userId, communaute, workspaceId, prompt.trim()],
    );
    if (!rows.length) return { ok: false, status: 404, error: "Appareil indisponible pour ce QG." };
    return { ok: true, task: rows[0] };
}

async function creerMissionVoxis({ db, deviceId, userId, workspaceId = null, communaute, tool, args = {} }) {
    const outils = new Set(["voxis_observe", "voxis_decide", "voxis_run_task", "voxis_task_status", "voxis_tasks", "voxis_stop", "voxis_set_mode"]);
    if (!idValide(deviceId) || !userId || typeof communaute !== "string"
        || !/^[a-z0-9-]{1,64}$/.test(communaute) || !outils.has(tool)
        || !args || typeof args !== "object" || Array.isArray(args)) {
        return { ok: false, status: 400, error: "Mission Voxis invalide." };
    }
    if (tool === "voxis_run_task" && (typeof args.text !== "string" || !args.text.trim()
        || args.text.length > 4000 || !["dry-run", "guide"].includes(args.mode))) {
        return { ok: false, status: 400, error: "Mission Voxis limitée aux modes dry-run et guide." };
    }
    if (tool === "voxis_decide" && (!Array.isArray(args.questions) || args.questions.length < 1 || args.questions.length > 10\n        || args.questions.some((q) => !q || typeof q !== "object" || Array.isArray(q)\n            || typeof q.name !== "string" || !q.name.trim() || q.name.length > 120\n            || typeof q.instructions !== "string" || !q.instructions.trim() || q.instructions.length > 1000\n            || (q.kind !== undefined && !["predicate", "choice", "score"].includes(q.kind))\n            || (q.options !== undefined && q.options !== null && (!Array.isArray(q.options) || q.options.length > 20\n                || q.options.some((v) => typeof v !== "string" || v.length > 200)))\n            || (q.levels !== undefined && q.levels !== null && (!Number.isInteger(q.levels) || q.levels < 2 || q.levels > 10))))) {\n        return { ok: false, status: 400, error: "Questions Voxis invalides." };\n    }\n    if (tool === "voxis_set_mode" && !["dry-run", "guide"].includes(args.mode)) {
        return { ok: false, status: 400, error: "Mode Voxis non autorisé." };
    }
    if (tool === "voxis_task_status" && (!Number.isInteger(args.id) || args.id < 0)) {
        return { ok: false, status: 400, error: "Identifiant de tâche Voxis invalide." };
    }
    const autorises = {
        voxis_observe: [],
        voxis_run_task: ["text", "mode"],
        voxis_task_status: ["id"],
        voxis_tasks: [],
        voxis_decide: ["questions"],
        voxis_stop: [],
        voxis_set_mode: ["mode"],
    };
    if (Object.keys(args).some((key) => !autorises[tool].includes(key))) {
        return { ok: false, status: 400, error: "Arguments Voxis non autorisés." };
    }
    const rows = await db.query(
        `INSERT INTO desktop_tasks
            (device_id, user_id, workspace_id, community_slug, task_type, payload)
         SELECT d.id, d.user_id, d.workspace_id, d.community_slug, 'voxis.mcp',
                jsonb_build_object('tool', $5::text, 'arguments', $6::jsonb)
           FROM desktop_devices d
           JOIN utilisateurs u ON u.id = d.user_id
          WHERE d.id = $1 AND d.user_id = $2 AND d.community_slug = $3
            AND d.workspace_id IS NOT DISTINCT FROM $4
            AND d.revoked_at IS NULL
            AND d.created_at > NOW() - INTERVAL '90 days'
            AND u.actif = TRUE
            AND COALESCE(u.statut_acces, 'actif') = 'actif'
            AND NOT EXISTS (
                SELECT 1 FROM desktop_tasks active
                 WHERE active.device_id = d.id AND active.status IN ('queued', 'leased')
            )
            AND (
                SELECT COUNT(*) FROM desktop_tasks recent
                 WHERE recent.device_id = d.id
                   AND recent.created_at > NOW() - INTERVAL '15 minutes'
            ) < 10
         RETURNING id, status, created_at`,
        [String(deviceId), userId, communaute, workspaceId, tool, JSON.stringify(args)],
    );
    if (!rows.length) return { ok: false, status: 404, error: "Appareil indisponible pour ce QG." };
    return { ok: true, task: rows[0] };
}

async function lireMission({ db, taskId, userId, workspaceId = null, communaute }) {
    if (!idValide(taskId) || !userId || typeof communaute !== "string"
        || !/^[a-z0-9-]{1,64}$/.test(communaute)) return null;
    const rows = await db.query(
        `SELECT id, status, result, error_code, created_at, started_at, completed_at
           FROM desktop_tasks
          WHERE id = $1 AND user_id = $2 AND community_slug = $3
            AND workspace_id IS NOT DISTINCT FROM $4
          LIMIT 1`,
        [String(taskId), userId, communaute, workspaceId],
    );
    return rows[0] || null;
}

async function prendreMission({ db, device }) {
    if (!device?.id || !device.user_id || !device.community_slug) return null;
    return db.transaction(async (q) => {
        // Verrouille l'appareil : une révocation concurrente attend la fin
        // de cette transaction et aucun nouveau travail ne lui est attribué.
        const appareils = await q(
            `SELECT d.id FROM desktop_devices d
              JOIN utilisateurs u ON u.id = d.user_id
              WHERE d.id = $1 AND d.user_id = $2 AND d.community_slug = $3
                AND d.workspace_id IS NOT DISTINCT FROM $4 AND d.revoked_at IS NULL
                AND d.created_at > NOW() - INTERVAL '90 days'
                AND u.actif = TRUE
                AND COALESCE(u.statut_acces, 'actif') = 'actif'
              FOR UPDATE OF d`,
            [device.id, device.user_id, device.community_slug, device.workspace_id || null],
        );
        if (!appareils.length) return null;

        await q(
            `UPDATE desktop_tasks
                SET status = CASE WHEN attempts < max_attempts THEN 'queued' ELSE 'failed' END,
                    available_at = NOW(),
                    lease_expires_at = NULL,
                    completed_at = CASE WHEN attempts < max_attempts THEN NULL ELSE NOW() END,
                    error_code = CASE WHEN attempts < max_attempts THEN NULL ELSE 'lease_expired' END,
                    updated_at = NOW()
              WHERE device_id = $1 AND user_id = $2 AND community_slug = $3
                AND workspace_id IS NOT DISTINCT FROM $4
                AND status = 'leased' AND lease_expires_at <= NOW()`,
            [device.id, device.user_id, device.community_slug, device.workspace_id || null],
        );

        const missions = await q(
            `SELECT id, task_type, payload
               FROM desktop_tasks
              WHERE device_id = $1 AND user_id = $2 AND community_slug = $3
                AND workspace_id IS NOT DISTINCT FROM $4
                AND status = 'queued' AND available_at <= NOW()
              ORDER BY created_at ASC, id ASC
              LIMIT 1 FOR UPDATE SKIP LOCKED`,
            [device.id, device.user_id, device.community_slug, device.workspace_id || null],
        );
        if (!missions.length) return null;
        const rows = await q(
            `UPDATE desktop_tasks
                SET status = 'leased', attempts = attempts + 1,
                    lease_expires_at = NOW() + INTERVAL '3 minutes',
                    started_at = COALESCE(started_at, NOW()), updated_at = NOW()
              WHERE id = $1 AND device_id = $2 AND user_id = $3
                AND community_slug = $4 AND workspace_id IS NOT DISTINCT FROM $5
                AND status = 'queued'
              RETURNING id, task_type, payload, lease_expires_at`,
            [missions[0].id, device.id, device.user_id, device.community_slug, device.workspace_id || null],
        );
        return rows[0] || null;
    });
}

async function annulerMission({ db, taskId, userId, workspaceId = null, communaute }) {
    if (!idValide(taskId) || !userId || typeof communaute !== "string"
        || !/^[a-z0-9-]{1,64}$/.test(communaute)) return false;
    const rows = await db.query(
        `UPDATE desktop_tasks
            SET status = 'failed', error_code = 'cloud_wait_timeout',
                completed_at = NOW(), lease_expires_at = NULL, updated_at = NOW()
          WHERE id = $1 AND user_id = $2 AND community_slug = $3
            AND workspace_id IS NOT DISTINCT FROM $4
            AND status IN ('queued', 'leased')
          RETURNING id`,
        [String(taskId), userId, communaute, workspaceId],
    );
    return rows.length > 0;
}

async function terminerMission({ db, device, taskId, ok, text: output, errorCode }) {
    if (!idValide(taskId) || !device?.id || typeof ok !== "boolean") {
        return { ok: false, status: 400, error: "Résultat invalide." };
    }
    if (ok && (typeof output !== "string" || !output.trim() || output.length > 32000)) {
        return { ok: false, status: 400, error: "Texte de résultat invalide." };
    }
    const code = typeof errorCode === "string" && /^[a-z0-9_]{1,48}$/.test(errorCode)
        ? errorCode : "local_generation_failed";
    const rows = await db.query(
        `UPDATE desktop_tasks t
            SET status = $6,
                result = CASE WHEN $6 = 'succeeded' THEN jsonb_build_object('text', $7::text) ELSE NULL END,
                error_code = CASE WHEN $6 = 'failed' THEN $8::text ELSE NULL END,
                completed_at = NOW(), lease_expires_at = NULL, updated_at = NOW()
          WHERE t.id = $1 AND t.device_id = $2 AND t.user_id = $3
            AND t.community_slug = $4 AND t.workspace_id IS NOT DISTINCT FROM $5
            AND t.status = 'leased' AND t.lease_expires_at > NOW()
            AND EXISTS (
                SELECT 1 FROM desktop_devices d
                 JOIN utilisateurs u ON u.id = d.user_id
                 WHERE d.id = t.device_id AND d.user_id = t.user_id
                   AND d.community_slug = t.community_slug
                   AND d.workspace_id IS NOT DISTINCT FROM t.workspace_id
                   AND d.revoked_at IS NULL
                   AND d.created_at > NOW() - INTERVAL '90 days'
                   AND u.actif = TRUE
                   AND COALESCE(u.statut_acces, 'actif') = 'actif'
            )
          RETURNING t.id, t.status, t.completed_at`,
        [String(taskId), device.id, device.user_id, device.community_slug,
            device.workspace_id || null, ok ? "succeeded" : "failed",
            ok ? output.trim() : null, code],
    );
    if (!rows.length) return { ok: false, status: 409, error: "Mission expirée, déjà terminée ou non attribuée à cet appareil." };
    return { ok: true, task: rows[0] };
}

module.exports = { creerMission, creerMissionVoxis, lireMission, prendreMission, terminerMission, annulerMission };
