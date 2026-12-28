// ==========================================================================
// OG TECHNOLOGY — SAMII : logique de la page de chat dédiée
// (voix + fichiers réellement envoyés à SAMII + Projets à la Claude)
// ==========================================================================
document.addEventListener('DOMContentLoaded', () => {
    const form        = document.getElementById('samii-page-form');
    const input        = document.getElementById('samii-page-input');
    const feed         = document.getElementById('samii-page-feed');
    const micBtn       = document.getElementById('samii-mic-btn');
    const voiceBtn     = document.getElementById('samii-voice-toggle');
    const voiceOutput  = window.VoixSortie || null;
    if (voiceBtn && voiceOutput) {
        voiceBtn.addEventListener('click', () => {
            if (voiceOutput.estActive()) {
                voiceOutput.desactiver();
                voiceBtn.setAttribute('aria-pressed', 'false');
                voiceBtn.setAttribute('aria-label', 'Activer la voix de SAMII');
            } else {
                voiceOutput.activer();
                voiceBtn.setAttribute('aria-pressed', 'true');
                voiceBtn.setAttribute('aria-label', 'Couper la voix de SAMII');
            }
        });
    }
    function lireReponseSAMII(texte) {
        if (voiceOutput && voiceOutput.estActive() && texte) {
            voiceOutput.parler(texte).catch(err => console.warn('Voix SAMII:', err));
        }
    }
    const attachBtn    = document.getElementById('samii-attach-btn');
    const attachMenu   = document.getElementById('samii-attach-menu');
    const photoInput   = document.getElementById('samii-photo-input');
    const docInput     = document.getElementById('samii-doc-input');
    const attachPreview = document.getElementById('samii-attach-preview');
    const resumeBtn     = document.getElementById('samii-resume-btn');
    const projetSelect  = document.getElementById('samii-projet-select');
    const nouveauProjetBtn = document.getElementById('samii-nouveau-projet-btn');
    const directivesBtn   = document.getElementById('samii-directives-btn');
    const directivesPanel = document.getElementById('samii-directives-panel');
    const directivesText  = document.getElementById('samii-directives-text');
    const directivesMsg   = document.getElementById('samii-directives-msg');
    const connBtn      = document.getElementById('samii-connaissances-btn');
    const connPanel     = document.getElementById('samii-connaissances-panel');
    const connFile      = document.getElementById('samii-connaissance-file');
    const connFileBtn   = document.getElementById('samii-connaissance-fichier-btn');
    const connTexte     = document.getElementById('samii-connaissance-texte');
    const connTitre     = document.getElementById('samii-connaissance-titre');
    const connAjouter   = document.getElementById('samii-connaissance-ajouter');
    const connMsg       = document.getElementById('samii-connaissance-msg');
    const connListe     = document.getElementById('samii-connaissance-liste');
    const sendBtn      = document.getElementById('samii-page-send');
    const plusBtn      = document.getElementById('samii-plus-btn');
    const plusMenu     = document.getElementById('samii-plus-menu');

    // ══════════════════════════════════════════════════════════════════
    // LE COMPOSER
    // ══════════════════════════════════════════════════════════════════

    // ── LE CHAMP GRANDIT AVEC LE TEXTE ────────────────────────────────
    //
    // C'était un <input type="text"> : une ligne, pour toujours. Écrire un
    // paragraphe à SAMII revenait à taper dans une fente. Et Shift+Entrée
    // ne pouvait rien vouloir dire, puisqu'il n'y avait pas de deuxième
    // ligne possible.
    //
    // On remet la hauteur à zéro avant de la relire : sans ça, elle ne
    // redescend jamais quand on efface du texte.
    function ajusterHauteur() {
        if (!input) return;
        input.style.height = 'auto';
        input.style.height = Math.min(input.scrollHeight, 132) + 'px';
    }

    // ── LE BOUTON ENVOYER DIT S'IL PEUT SERVIR ────────────────────────
    //
    // Il était toujours allumé, y compris sur un champ vide : on cliquait,
    // rien ne partait, rien ne l'expliquait. `occupe` le verrouille aussi
    // pendant un envoi — sans quoi deux clics rapides font deux tours, et
    // un tour se facture.
    let occupe = false;
    function rafraichirEnvoi() {
        if (!sendBtn) return;
        const rempli = !!(input && input.value.trim()) || !!pendingAttachment;
        sendBtn.disabled = occupe || !rempli;
    }
    function marquerOccupe(etat) {
        occupe = etat;
        if (sendBtn) sendBtn.classList.toggle('composer__envoi--occupe', etat);
        rafraichirEnvoi();
    }

    if (input) {
        input.addEventListener('input', () => { ajusterHauteur(); rafraichirEnvoi(); });

        // ── ENTRÉE ENVOIE, SHIFT+ENTRÉE VA À LA LIGNE ─────────────────
        //
        // `isComposing` : pendant la saisie d'un caractère composé (arabe,
        // chinois, accents sur certains claviers), Entrée VALIDE le
        // caractère. L'intercepter enverrait un message à moitié écrit, et
        // seulement pour une partie des utilisateurs — le genre de bug
        // qu'on ne reproduit jamais soi-même.
        input.addEventListener('keydown', (e) => {
            if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode === 229) return;
            e.preventDefault();
            if (!sendBtn || !sendBtn.disabled) form.requestSubmit ? form.requestSubmit() : form.dispatchEvent(new Event('submit', { cancelable: true }));
        });
    }

    // ── « ⋯ » : LES OUTILS RARES ──────────────────────────────────────
    function fermerPlus() {
        if (!plusMenu) return;
        plusMenu.classList.remove('samii-attach-menu--open');
        if (plusBtn) plusBtn.setAttribute('aria-expanded', 'false');
    }
    if (plusBtn && plusMenu) {
        plusBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const ouvert = plusMenu.classList.toggle('samii-attach-menu--open');
            plusBtn.setAttribute('aria-expanded', ouvert ? 'true' : 'false');
            if (ouvert && attachMenu) attachMenu.classList.remove('samii-attach-menu--open');
        });
        // Un menu qui ne se referme qu'en cliquant son propre bouton finit
        // par rester ouvert par-dessus la conversation.
        document.addEventListener('click', (e) => {
            if (!plusMenu.contains(e.target) && e.target !== plusBtn) fermerPlus();
        });
        document.addEventListener('keydown', (e) => { if (e.key === 'Escape') fermerPlus(); });
        plusMenu.addEventListener('click', () => fermerPlus());
    }

    // ── LE DÉFILEMENT D'UN VRAI CHAT ──────────────────────────────────
    //
    // C'était `feed.scrollTop = feed.scrollHeight` partout, sans condition.
    // Deux défauts : le fil n'avait aucun `overflow`, donc cette ligne ne
    // déplaçait rien du tout (c'est la PAGE qui bougeait) ; et une fois le
    // fil rendu défilant, elle aurait ramené de force en bas quelqu'un en
    // train de relire un message plus haut, à chaque morceau de flux.
    //
    // On ne suit donc que si la personne était DÉJÀ en bas. Sinon on la
    // laisse lire — c'est elle qui décide de redescendre.
    const PRES_DU_BAS = 120;
    function estEnBas() {
        if (!feed) return true;
        return feed.scrollHeight - feed.scrollTop - feed.clientHeight < PRES_DU_BAS;
    }
    function suivre(force) {
        if (!feed) return;
        if (force || estEnBas()) feed.scrollTop = feed.scrollHeight;
    }


    if (!form || !input || !feed) return;

    const CLOUDINARY_CLOUD_NAME = 'ojwx5hft';
    const CLOUDINARY_UPLOAD_PRESET = 'MARKETPLACE OG';

    let pendingAttachment = null; // { type: 'image'|'document', url, name }
    let projetActuel = localStorage.getItem('samii_projet_actuel') || '';
    const welcomeHtml = feed.innerHTML; // message d'accueil d'origine, réutilisé quand un fil est vide

    // ── TOAST discret (remplace les alert()) ─────────────
    function toast(text) {
        const el = document.createElement('div');
        el.textContent = text;
        el.style.cssText = `
            position:fixed; bottom:100px; left:50%; transform:translateX(-50%);
            background:var(--bg-panel); border:1px solid rgba(95,212,255,0.3);
            color:#fff; padding:10px 18px; border-radius:20px; font-size:.82rem;
            z-index:999; opacity:0; transition:opacity .3s ease;
        `;
        document.body.appendChild(el);
        requestAnimationFrame(() => { el.style.opacity = '1'; });
        setTimeout(() => {
            el.style.opacity = '0';
            setTimeout(() => el.remove(), 300);
        }, 2500);
    }

    // ── MESSAGES ──────────────────────────────────────────
    function addMessage(role, text, imageUrl, fileLabel, messageId) {
        const wrapper = document.createElement('div');
        wrapper.className = `samii-msg samii-msg--${role}`;

        if (imageUrl) {
            const img = document.createElement('img');
            img.src = imageUrl;
            img.style.cssText = 'max-width:220px;border-radius:12px;margin-bottom:6px;display:block;box-shadow:0 4px 16px rgba(0,0,0,0.3);';
            wrapper.appendChild(img);
        }

        if (fileLabel) {
            const fileTag = document.createElement('div');
            fileTag.style.cssText = 'display:flex;align-items:center;gap:6px;background:rgba(95,212,255,0.1);border:1px solid rgba(95,212,255,0.25);border-radius:10px;padding:8px 12px;margin-bottom:6px;font-size:.78rem;color:var(--cyan-tech);';
            fileTag.innerHTML = `<i data-lucide="file-text" style="width:14px;height:14px;"></i> ${fileLabel}`;
            wrapper.appendChild(fileTag);
        }

        if (text) {
            const bubble = document.createElement('div');
            bubble.className = 'samii-msg__bubble';
            bubble.textContent = text;
            wrapper.appendChild(bubble);
        }

        // 👍/👎 : construit un historique de ce qui marche/marche pas
        // pendant qu'on entraîne SAMII, en attendant le vrai volume de
        // clients — uniquement sur les réponses de SAMII, jamais sur ses
        // propres messages.
        if (role === 'bot' && text) {
            const feedbackRow = document.createElement('div');
            feedbackRow.className = 'samii-msg__feedback';
            feedbackRow.innerHTML = `
                ${messageId ? `<button type="button" data-feedback="up" aria-label="Bonne réponse">👍</button>
                <button type="button" data-feedback="down" aria-label="Mauvaise réponse">👎</button>` : ''}
            `;
            feedbackRow.querySelectorAll('button[data-feedback]').forEach(btn => {
                btn.addEventListener('click', async () => {
                    const boutonsFeedback = feedbackRow.querySelectorAll('button[data-feedback]');
                    if (feedbackRow.dataset.envoye) return;
                    feedbackRow.dataset.envoye = '1';
                    boutonsFeedback.forEach(b => b.disabled = true);
                    btn.classList.add('samii-msg__feedback--actif');
                    try {
                        await fetch('/api/chat/feedback', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ messageId, feedback: btn.dataset.feedback }),
                        });
                    } catch (err) {
                        console.error('❌ Feedback :', err);
                    }
                });
            });
            wrapper.appendChild(feedbackRow);
        }

        feed.appendChild(wrapper);
        suivre(false);
        if (typeof lucide !== 'undefined') lucide.createIcons();
    }

    // ── DIRE À QUEL NIVEAU SAMII A RÉPONDU ───────────────────────────
    //
    // Discret, sous la réponse, et seulement quand il y a quelque chose à
    // dire : un niveau élevé choisi tout seul, ou un plafond qui a mordu.
    // Afficher « Rapide » sur chaque bonjour transformerait l'écran en
    // tableau de bord technique — ce qu'on veut justement éviter.
    function afficherNiveau(data) {
        const n = data && data.niveau;
        if (!n || !n.id) return;

        const interessant = (n.auto && (n.id === 'pro' || n.id === 'maitre')) || n.borne;
        if (!interessant) return;

        const note = document.createElement('div');
        note.className = 'samii-msg__niveau';
        note.style.cssText = 'font-size:.72rem;color:var(--text-muted);opacity:.75;margin:2px 0 10px 4px;';
        note.textContent = n.borne
            ? "SAMII est resté en mode simplifié — un abonnement débloque la réflexion approfondie."
            : "SAMII a réfléchi plus profondément.";
        feed.appendChild(note);
        suivre(false);
    }

    function addTypingIndicator() {
        const el = document.createElement('div');
        el.className = 'samii-msg samii-msg--bot samii-typing';
        el.innerHTML = `
            <div class="samii-msg__bubble" style="display:flex;gap:4px;align-items:center;padding:14px 18px;">
                <span class="samii-dot"></span><span class="samii-dot"></span><span class="samii-dot"></span>
            </div>`;
        feed.appendChild(el);
        suivre(false);
        return el;
    }

    // ── PROJETS (à la Claude Projects) ───────────────────
    async function chargerProjets() {
        if (!projetSelect) return;
        try {
            const res = await fetch('/api/projets');
            const data = await res.json();
            if (!data.success) return;

            projetSelect.querySelectorAll('option[data-projet]').forEach(o => o.remove());
            data.projets.forEach(p => {
                const opt = document.createElement('option');
                opt.value = String(p.id);
                opt.dataset.projet = '1';
                opt.textContent = '📁 ' + p.nom;
                projetSelect.appendChild(opt);
            });

            if (projetActuel && data.projets.some(p => String(p.id) === projetActuel)) {
                projetSelect.value = projetActuel;
            } else {
                projetActuel = '';
                localStorage.removeItem('samii_projet_actuel');
            }
        } catch (err) {
            console.error('❌ chargerProjets :', err);
        }
    }

    async function chargerHistorique() {
        try {
            const url = projetActuel ? `/api/chat/historique?projetId=${projetActuel}` : '/api/chat/historique';
            const res = await fetch(url);
            const data = await res.json();
            if (!data.success) return;

            if (!data.historique.length) {
                feed.innerHTML = welcomeHtml;
                return;
            }
            feed.innerHTML = '';
            data.historique.forEach(m => addMessage(m.role === 'user' ? 'user' : 'bot', m.message));
        } catch (err) {
            console.error('❌ chargerHistorique :', err);
        }
    }

    projetSelect?.addEventListener('change', () => {
        projetActuel = projetSelect.value || '';
        if (projetActuel) localStorage.setItem('samii_projet_actuel', projetActuel);
        else localStorage.removeItem('samii_projet_actuel');
        chargerHistorique();
    });

    nouveauProjetBtn?.addEventListener('click', async () => {
        const nom = prompt('Nom du projet (ex : "Ouvrir ma boutique", "Mon mariage"...)');
        if (!nom || !nom.trim()) return;
        try {
            const res = await fetch('/api/projets', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ nom: nom.trim() }),
            });
            const data = await res.json();
            if (!data.success) { toast(data.error || 'Erreur'); return; }
            await chargerProjets();
            projetSelect.value = String(data.projet.id);
            projetActuel = String(data.projet.id);
            localStorage.setItem('samii_projet_actuel', projetActuel);
            chargerHistorique();
            toast('📁 Projet créé : ' + data.projet.nom);
        } catch {
            toast('Erreur réseau.');
        }
    });

    chargerProjets().then(() => {
        if (projetActuel) chargerHistorique();
    });

    // ── ENVOI ─────────────────────────────────────────────
    async function sendMessage(message) {
        const attachment = pendingAttachment;
        if (!message && !attachment) return;
        // Deux clics rapides, ou un Entrée pendant qu'un envoi court, font
        // DEUX tours — et un tour se facture. Le verrou est ici, au seul
        // endroit par lequel tout passe, plutôt qu'à chaque déclencheur.
        if (occupe) return;
        marquerOccupe(true);

        addMessage(
            'user',
            message,
            attachment?.type === 'image' ? attachment.url : null,
            attachment?.type === 'document' ? attachment.name : null
        );

        input.value = '';
        ajusterHauteur();
        clearAttachment();
        // On redescend SANS condition : c'est la personne elle-même qui
        // vient d'écrire, elle veut évidemment voir sa phrase partir.
        suivre(true);

        const typingEl = addTypingIndicator();

        // Le niveau d'intelligence choisi dans le composeur. « auto » par
        // défaut — le serveur le borne de toute façon selon l'abonnement, on
        // ne lui fait pas confiance ici.
        const selNiveau = document.getElementById('samii-niveau');
        const charge = {
            message: message || '',
            imageUrl: attachment?.type === 'image' ? attachment.url : null,
            documentUrl: attachment?.type === 'document' ? attachment.url : null,
            documentName: attachment?.type === 'document' ? attachment.name : null,
            projetId: projetActuel || null,
            niveau: selNiveau ? selNiveau.value : null,
        };

        try {
            // ── LA RÉPONSE AU FIL ────────────────────────────────────────
            //
            // On lit le flux SSE et on écrit dans la bulle au fur et à
            // mesure. Le serveur n'appelle pas l'IA plus souvent pour
            // autant : c'est le même tour, transporté autrement.
            const res = await fetch('/api/chat/flux', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(charge),
            });

            if (!res.ok || !res.body) throw new Error('flux indisponible');

            const lecteur = res.body.getReader();
            const decodeur = new TextDecoder();
            let reste = '';
            let texte = '';
            let bulle = null;
            let final = null;
            let typingEl2 = null;

            // On écrit dans une bulle PROVISOIRE, pas via addMessage :
            // celui-ci ne crée rien pour un texte vide, et il attache les
            // boutons 👍/👎 qui ont besoin de l'identifiant du message —
            // identifiant qu'on n'a qu'à la fin. La bulle provisoire est
            // remplacée par la vraie une fois le flux terminé.
            const ecrire = (morceau) => {
                texte += morceau;
                if (!bulle) {
                    typingEl.remove();
                    bulle = document.createElement('div');
                    bulle.className = 'samii-msg samii-msg--bot';
                    const corps = document.createElement('div');
                    corps.className = 'samii-msg__bubble';
                    bulle.appendChild(corps);
                    feed.appendChild(bulle);
                }
                bulle.firstChild.textContent = texte;
                suivre(false);
            };

            for (;;) {
                const { done, value } = await lecteur.read();
                if (done) break;
                reste += decodeur.decode(value, { stream: true });
                const blocs = reste.split('\n\n');
                reste = blocs.pop();
                for (const bloc of blocs) {
                    const ligneEvt = bloc.split('\n').find((l) => l.startsWith('event:'));
                    const ligneData = bloc.split('\n').find((l) => l.startsWith('data:'));
                    if (!ligneData) continue;
                    let donnees;
                    try { donnees = JSON.parse(ligneData.slice(5).trim()); } catch { continue; }
                    const evt = ligneEvt ? ligneEvt.slice(6).trim() : 'morceau';
                    if (evt === 'morceau' && donnees.t) ecrire(donnees.t);
                    // SAMII a commencé une phrase puis a appelé un outil :
                    // ce début n'était pas la réponse, on l'efface.
                    if (evt === 'reprise') {
                        texte = '';
                        if (bulle) { bulle.remove(); bulle = null; }
                        typingEl2 = typingEl2 || addTypingIndicator();
                    }
                    if (evt === 'fin') final = donnees;
                }
            }

            typingEl.remove();
            if (typingEl2) typingEl2.remove();

            // La charge finale fait foi : elle porte le texte complet, le
            // niveau retenu et l'identifiant du message. Si rien n'a été
            // streamé (quota épuisé, outil appelé), c'est elle qui affiche.
            const reply = (final && final.reply) || texte || "Je n'ai pas de réponse pour l'instant.";
            // La bulle provisoire cède la place à la vraie : même texte, mais
            // avec les boutons 👍/👎 et l'identifiant du message.
            if (bulle) bulle.remove();
            addMessage('bot', reply, null, null, final?.messageId);
            lireReponseSAMII(reply);
            afficherNiveau(final);
        } catch (err) {
            console.error(err);
            typingEl.remove();
            // ── LE REPLI : LA RÉPONSE D'UN BLOC ──────────────────────────
            //
            // Un proxy qui met en tampon, un navigateur sans flux lisible :
            // on retombe sur /api/chat, qui rend exactement la même chose
            // d'un seul coup. Mieux vaut une réponse d'un bloc que pas de
            // réponse.
            try {
                const res2 = await fetch('/api/chat', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(charge),
                });
                const data = await res2.json();
                const reply = data.reply || "Je n'ai pas de réponse pour l'instant.";
                addMessage('bot', reply, null, null, data.messageId);
                lireReponseSAMII(reply);
                afficherNiveau(data);
            } catch (err2) {
                console.error(err2);
                addMessage('bot', 'SAMII réfléchit un peu plus longtemps que prévu. Réessaie dans un instant.');
            }
        } finally {
            // `finally` et pas une ligne à la fin : une panne réseau, un flux
            // coupé, une réponse illisible — chacun de ces chemins laissait
            // sinon le bouton éteint pour toujours, et la conversation morte
            // sans un mot. Le composer doit TOUJOURS revenir.
            marquerOccupe(false);
            if (input) input.focus();
        }
    }

    form.addEventListener('submit', (e) => {
        e.preventDefault();
        const message = input.value.trim();
        if (message || pendingAttachment) sendMessage(message);
    });

    // ── PIÈCE JOINTE : upload Cloudinary réel, puis aperçu ───
    function showAttachmentPreview(attachment, previewSrc) {
        if (!attachPreview) return;
        attachPreview.style.display = 'flex';
        attachPreview.innerHTML = '';

        if (attachment.type === 'image') {
            const img = document.createElement('img');
            img.src = previewSrc || attachment.url;
            img.style.cssText = 'width:40px;height:40px;object-fit:cover;border-radius:8px;';
            attachPreview.appendChild(img);
        } else {
            const icon = document.createElement('div');
            icon.innerHTML = '<i data-lucide="file-text"></i>';
            icon.style.cssText = 'width:40px;height:40px;display:flex;align-items:center;justify-content:center;background:rgba(95,212,255,0.1);border-radius:8px;color:var(--cyan-tech);';
            attachPreview.appendChild(icon);
        }

        const label = document.createElement('span');
        label.textContent = attachment.name || 'Image';
        label.style.cssText = 'font-size:.78rem;color:var(--text-muted);flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
        attachPreview.appendChild(label);

        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.innerHTML = '<i data-lucide="x"></i>';
        removeBtn.style.cssText = 'background:none;border:none;color:var(--text-muted);cursor:pointer;padding:4px;';
        removeBtn.addEventListener('click', clearAttachment);
        attachPreview.appendChild(removeBtn);

        if (typeof lucide !== 'undefined') lucide.createIcons();
    }

    function clearAttachment() {
        pendingAttachment = null;
        rafraichirEnvoi();
        if (attachPreview) { attachPreview.style.display = 'none'; attachPreview.innerHTML = ''; }
    }

    async function uploaderVersCloudinary(file) {
        const formData = new FormData();
        formData.append('file', file);
        formData.append('upload_preset', CLOUDINARY_UPLOAD_PRESET);
        const response = await fetch(`https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/image/upload`, { method: 'POST', body: formData });
        const json = await response.json();
        if (!response.ok || !json.secure_url) throw new Error('upload échoué');
        return json.secure_url;
    }

    // ── MENU PIÈCE JOINTE (photo ou document) ────────────
    if (attachBtn && attachMenu) {
        attachBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            attachMenu.classList.toggle('samii-attach-menu--open');
        });
        document.addEventListener('click', () => attachMenu.classList.remove('samii-attach-menu--open'));

        attachMenu.querySelectorAll('[data-attach-type]').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const type = btn.dataset.attachType;
                attachMenu.classList.remove('samii-attach-menu--open');
                if (type === 'image') photoInput?.click();
                if (type === 'document') docInput?.click();
            });
        });
    }

    if (photoInput) {
        photoInput.addEventListener('change', async () => {
            const file = photoInput.files[0];
            if (!file) return;
            photoInput.value = '';

            const previewLocal = URL.createObjectURL(file);
            toast('⏳ Envoi de la photo...');
            try {
                const url = await uploaderVersCloudinary(file);
                pendingAttachment = { type: 'image', url, name: file.name };
                rafraichirEnvoi();
                showAttachmentPreview(pendingAttachment, previewLocal);
                toast('📷 Image prête à envoyer');
            } catch {
                toast('❌ Échec de l\'envoi, réessaie.');
            }
        });
    }

    if (docInput) {
        docInput.addEventListener('change', async () => {
            const file = docInput.files[0];
            if (!file) return;
            docInput.value = '';
            if (file.size > 8 * 1024 * 1024) {
                toast('⚠️ Fichier trop lourd (max 8 Mo)');
                return;
            }
            toast('⏳ Envoi du document...');
            try {
                const url = await uploaderVersCloudinary(file);
                pendingAttachment = { type: 'document', url, name: file.name };
                rafraichirEnvoi();
                showAttachmentPreview(pendingAttachment);
                toast('📄 Document prêt à envoyer');
            } catch {
                toast('❌ Échec de l\'envoi, réessaie.');
            }
        });
    }

    // ── MICRO : enregistrement + transcription Groq Whisper ──────────────
    // Remplace l'ancienne reconnaissance vocale native du navigateur
    // (indisponible sur Firefox, qualité très inégale en darija) par le même
    // moteur que WhatsApp/Telegram : on enregistre localement, on envoie
    // l'audio à /api/chat/transcribe, et le texte revient prêt à envoyer.
    if (micBtn) {
        if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
            // ── IL ÉTAIT MIS EN `display:none` ────────────────────────────
            //
            // Un bouton qui DISPARAÎT ne laisse rien à comprendre : on
            // cherche un micro qui n'est plus là, on conclut que le chat est
            // mal fini, et personne ne saura jamais que c'est le navigateur
            // qui refuse (page non sécurisée, Firefox sans MediaRecorder,
            // permission coupée).
            //
            // Il reste donc en place, éteint, et il dit pourquoi — au
            // survol comme au lecteur d'écran.
            const raison = "Ton navigateur ne permet pas d'enregistrer ici. Écris ton message.";
            micBtn.disabled = true;
            micBtn.title = raison;
            micBtn.setAttribute('aria-label', raison);
            micBtn.setAttribute('aria-disabled', 'true');
        } else {
            let mediaRecorder = null;
            let chunks = [];
            let recording = false;

            async function startRecording() {
                const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
                chunks = [];
                mediaRecorder = new MediaRecorder(stream);
                mediaRecorder.addEventListener('dataavailable', (e) => { if (e.data.size) chunks.push(e.data); });
                mediaRecorder.addEventListener('stop', async () => {
                    stream.getTracks().forEach(t => t.stop());
                    await envoyerAudio(new Blob(chunks, { type: mediaRecorder.mimeType || 'audio/webm' }));
                });
                mediaRecorder.start();
                recording = true;
                micBtn.classList.add('samii-mic-btn--active');
            }

            function stopRecording() {
                recording = false;
                micBtn.classList.remove('samii-mic-btn--active');
                mediaRecorder?.stop();
            }

            async function envoyerAudio(blob) {
                toast('🎙️ SAMII écoute...');
                try {
                    const form = new FormData();
                    form.append('audio', blob, 'audio.webm');
                    const res = await fetch('/api/chat/transcribe', { method: 'POST', body: form });
                    const data = await res.json();
                    if (data.success && data.text) {
                        sendMessage(data.text);
                    } else {
                        toast(data.error || '🎙️ Je n\'ai pas bien entendu, réessaie');
                    }
                } catch (err) {
                    console.error('❌ Transcription :', err);
                    toast('🎙️ Erreur réseau, réessaie');
                }
            }

            micBtn.addEventListener('click', async () => {
                if (recording) { stopRecording(); return; }
                try {
                    await startRecording();
                } catch (err) {
                    console.error('❌ Micro :', err);
                    toast('🎙️ Autorise le micro dans ton navigateur');
                }
            });
        }
    }

    // ── RÉSUMÉ DE LA SEMAINE : copiable pour repartir de là, pas de zéro ──
    if (resumeBtn) {
        resumeBtn.addEventListener('click', async () => {
            resumeBtn.disabled = true;
            toast('📋 Génération du résumé...');
            try {
                const res = await fetch('/api/samii-resume', { method: 'POST' });
                const data = await res.json();
                if (!data.success || !data.resume) {
                    toast(data.message || 'Impossible de générer le résumé pour le moment');
                    return;
                }
                addMessage('bot', `📋 Résumé de ta semaine (colle-le au début d'une nouvelle conversation pour repartir de là) :\n\n${data.resume}`);
                if (navigator.clipboard) {
                    navigator.clipboard.writeText(data.resume).then(() => toast('✅ Résumé copié dans le presse-papier'));
                }
            } catch (err) {
                console.error(err);
                toast('⚠️ Erreur pendant la génération du résumé');
            } finally {
                resumeBtn.disabled = false;
            }
        });
    }

    // ── DIRECTIVES PERMANENTES : réglage fiable, valable partout sur la
    // plateforme (QG, Academy, Entraînement admin), pas juste ici ──
    if (directivesBtn && directivesPanel && directivesText) {
        let charge = false;

        async function ouvrirPanel() {
            directivesPanel.style.display = directivesPanel.style.display === 'none' ? 'block' : 'none';
            if (directivesPanel.style.display === 'none' || charge) return;
            try {
                const res = await fetch('/api/directives');
                const data = await res.json();
                directivesText.value = data.directives || '';
                charge = true;
            } catch (err) {
                console.error('❌ Chargement directives :', err);
            }
        }

        directivesBtn.addEventListener('click', ouvrirPanel);

        document.getElementById('samii-directives-fermer')?.addEventListener('click', () => {
            directivesPanel.style.display = 'none';
        });

        document.getElementById('samii-directives-sauver')?.addEventListener('click', async () => {
            const btn = document.getElementById('samii-directives-sauver');
            btn.disabled = true;
            directivesMsg.textContent = '';
            try {
                const res = await fetch('/api/directives', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ directives: directivesText.value }),
                });
                const data = await res.json();
                directivesMsg.textContent = data.success ? '✅ Enregistré — s\'applique dès maintenant, partout.' : '❌ Erreur, réessaie.';
            } catch (err) {
                directivesMsg.textContent = '❌ Erreur réseau.';
            }
            btn.disabled = false;
        });
    }

    // ── BASE DE CONNAISSANCES : PDF/image/texte que SAMII retient pour
    // toujours, partout sur la plateforme (QG, Academy, Entraînement admin) ──
    if (connBtn && connPanel) {
        let connChargeFileUrl = null;
        let connChargeFileNom = null;

        async function chargerListeConnaissances() {
            connListe.innerHTML = '<div style="font-size:.75rem;color:var(--text-muted);">Chargement...</div>';
            try {
                const res = await fetch('/api/connaissances');
                const data = await res.json();
                const items = data.connaissances || [];
                connListe.innerHTML = items.length
                    ? ''
                    : '<div style="font-size:.75rem;color:var(--text-muted);">Rien pour l\'instant.</div>';
                items.forEach(item => {
                    const row = document.createElement('div');
                    row.className = 'samii-connaissance-item';
                    row.innerHTML = `<span title="${item.titre.replace(/"/g, '&quot;')}">📄 ${item.titre}</span><button type="button">Retirer</button>`;
                    row.querySelector('button').addEventListener('click', async () => {
                        row.remove();
                        await fetch('/api/connaissances/' + item.id, { method: 'DELETE' });
                    });
                    connListe.appendChild(row);
                });
            } catch (err) {
                connListe.innerHTML = '<div style="font-size:.75rem;color:#ff5470;">Erreur de chargement.</div>';
            }
        }

        connBtn.addEventListener('click', () => {
            connPanel.style.display = connPanel.style.display === 'none' ? 'block' : 'none';
            if (connPanel.style.display === 'block') chargerListeConnaissances();
        });

        document.getElementById('samii-connaissances-fermer')?.addEventListener('click', () => {
            connPanel.style.display = 'none';
        });

        connFileBtn?.addEventListener('click', () => connFile.click());

        connFile?.addEventListener('change', async () => {
            const file = connFile.files[0];
            if (!file) return;
            connMsg.textContent = '⏳ Envoi du fichier...';
            try {
                connChargeFileUrl = await uploaderVersCloudinary(file);
                connChargeFileNom = file.name;
                if (!connTitre.value) connTitre.value = file.name;
                connMsg.textContent = '✅ Fichier prêt — clique "Ajouter" pour que SAMII le lise.';
            } catch (err) {
                connMsg.textContent = '❌ Échec de l\'envoi, réessaie.';
            }
            connFile.value = '';
        });

        connAjouter?.addEventListener('click', async () => {
            const texte = connTexte.value.trim();
            if (!connChargeFileUrl && !texte) {
                connMsg.textContent = '⚠️ Choisis un fichier ou écris du texte.';
                return;
            }
            connAjouter.disabled = true;
            connMsg.textContent = '⏳ SAMII lit et retient...';
            try {
                const res = await fetch('/api/connaissances', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        titre: connTitre.value.trim(),
                        fichierUrl: connChargeFileUrl,
                        fichierNom: connChargeFileNom,
                        texte: connChargeFileUrl ? null : texte,
                    }),
                });
                const data = await res.json();
                if (data.success) {
                    connMsg.textContent = '✅ Retenu pour toujours.';
                    connTexte.value = '';
                    connTitre.value = '';
                    connChargeFileUrl = null;
                    connChargeFileNom = null;
                    chargerListeConnaissances();
                } else {
                    connMsg.textContent = '❌ ' + (data.error || 'Erreur, réessaie.');
                }
            } catch (err) {
                connMsg.textContent = '❌ Erreur réseau.';
            }
            connAjouter.disabled = false;
        });
    }
});
