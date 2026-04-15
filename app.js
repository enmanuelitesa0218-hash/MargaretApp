const DB_NAME = 'SmartTasksDB';
const DB_VERSION = 1;

function openDB() {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, DB_VERSION);
        request.onupgradeneeded = (e) => {
            const db = e.target.result;
            if (!db.objectStoreNames.contains('store')) {
                db.createObjectStore('store');
            }
        };
        request.onsuccess = (e) => resolve(e.target.result);
        request.onerror = (e) => reject(e.target.error);
    });
}

function idbGet(key) {
    return openDB().then(db => new Promise((resolve, reject) => {
        const tx = db.transaction('store', 'readonly');
        const store = tx.objectStore('store');
        const request = store.get(key);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    }));
}

function idbSet(key, value) {
    return openDB().then(db => new Promise((resolve, reject) => {
        const tx = db.transaction('store', 'readwrite');
        const store = tx.objectStore('store');
        const request = store.put(value, key);
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error);
    }));
}

class TaskManager {
    constructor() {
        this.tasks = [];
        this.theme = localStorage.getItem('smart_tasks_theme') || 'light';
        this.history = [];
        this.periodDays = [];
        this.notes = [];
        this.notifiedPeriods = []; // Para candado diario de alarma de periodo
        this.currentCalDate = new Date();
        this.currentEditId = null;
        this.maxZIndex = 110;

        // Catálogo de sonidos por defecto
        this.soundCatalog = [
            { id: 'bell', name: '🔔 Campana', url: 'https://assets.mixkit.co/active_storage/sfx/2869/2869-preview.mp3' },
            { id: 'digital', name: '📟 Digital', url: 'https://assets.mixkit.co/active_storage/sfx/1003/1003-preview.mp3' },
            { id: 'nature', name: '🍃 Naturaleza', url: 'https://assets.mixkit.co/active_storage/sfx/1070/1070-preview.mp3' },
            { id: 'siren', name: '🚨 Sirena', url: 'https://assets.mixkit.co/active_storage/sfx/951/951-preview.mp3' },
            { id: 'ding', name: '✨ Ding', url: 'https://assets.mixkit.co/active_storage/sfx/2568/2568-preview.mp3' }
        ];

        this.alarmSound = new Audio();
        this.alarmSound.loop = true;
        this.init();
        this.requestPersistentStorage();
        this.loadLocalData().then(() => {
            this.renderNotes();
            this.render();
            // Re-render period & populate selectors just in case data arrived late
            this.populateSoundSelectors();
            this.renderPeriod();
        });
    }

    async requestPersistentStorage() {
        if (navigator.storage && navigator.storage.persist) {
            try { await navigator.storage.persist(); } catch (e) {}
        }
    }

    async loadLocalData() {
        // Migración automática de localStorage
        const migKeys = ['smart_tasks', 'smart_tasks_history', 'smart_tasks_period_days', 'smart_tasks_notes'];
        for (const k of migKeys) {
            const old = localStorage.getItem(k);
            if (old) {
                try {
                    await idbSet(k, JSON.parse(old));
                    localStorage.removeItem(k);
                } catch(e) {}
            }
        }
        
        this.tasks = (await idbGet('smart_tasks')) || [];
        this.history = (await idbGet('smart_tasks_history')) || [];
        this.periodDays = (await idbGet('smart_tasks_period_days')) || [];
        this.notes = (await idbGet('smart_tasks_notes')) || [];
        this.notifiedPeriods = (await idbGet('smart_tasks_notified_periods')) || [];
        
        const catalog = await idbGet('smart_tasks_sounds');
        if (catalog && catalog.length > 0) this.soundCatalog = catalog;
    }

    init() {
        // Service Worker
        if ('serviceWorker' in navigator) {
            navigator.serviceWorker.register('./sw.js')
                .then(() => console.log('Service Worker V3 Registrado'))
                .catch(err => console.log('Error al registrar SW', err));
        }

        console.log("Estado actual de notificaciones:", Notification.permission);
        // Apply theme
        document.documentElement.setAttribute('data-theme', this.theme);

        // Elements
        this.fab = document.getElementById('fab');
        this.formOverlay = document.getElementById('form-overlay');
        this.cancelTaskBtn = document.getElementById('cancel-task-btn');
        this.addTaskBtn = document.getElementById('add-task-btn');
        this.themeBtn = document.getElementById('theme-toggle');
        this.diagBtn = document.getElementById('diag-btn');
        this.helpBtn = document.getElementById('help-install-btn');
        this.installBtn = document.getElementById('install-app-btn');
        this.closeHelpBtn = document.getElementById('close-help');
        this.voiceBtn = document.getElementById('voice-btn');

        // Nav Buttons
        this.navBar = document.getElementById('bottom-nav');
        this.navHandle = document.getElementById('nav-toggle-handle');
        this.navBoard = document.getElementById('nav-board');
        this.navHistory = document.getElementById('nav-history');
        this.navPeriod = document.getElementById('nav-period');
        this.navDraft = document.getElementById('nav-draft');

        // Listeners
        this.fab.addEventListener('click', () => this.showForm());
        this.cancelTaskBtn.addEventListener('click', () => this.hideForm());
        this.addTaskBtn.addEventListener('click', () => {
            this.addTask();
            this.requestNotificationPermission();
        });

        this.navHandle.addEventListener('click', () => this.toggleNav());
        this.navBoard.addEventListener('click', () => { this.switchView('board'); this.toggleNav(false); });
        this.navHistory.addEventListener('click', () => { this.switchView('history'); this.toggleNav(false); });
        this.navPeriod.addEventListener('click', () => { this.switchView('period'); this.toggleNav(false); });
        this.navDraft.addEventListener('click', () => { this.switchView('draft'); this.toggleNav(false); });

        if (this.helpBtn) this.helpBtn.addEventListener('click', () => this.openHelp());

        // Calendar Listeners
        document.getElementById('prev-month').addEventListener('click', () => this.changeMonth(-1));
        document.getElementById('next-month').addEventListener('click', () => this.changeMonth(1));

        // Draft / Notes Listeners
        const addNoteBtn = document.getElementById('add-note-btn');
        if (addNoteBtn) addNoteBtn.addEventListener('click', () => this.addNote());
        const noteInput = document.getElementById('note-text');
        if (noteInput) noteInput.addEventListener('keypress', (e) => { if (e.key === 'Enter') this.addNote(); });

        // Cerrar menú al tocar fuera
        window.addEventListener('click', (e) => {
            if (!this.navBar.contains(e.target) && !this.navHandle.contains(e.target)) {
                this.toggleNav(false);
            }
        });

        if (this.voiceBtn) this.voiceBtn.addEventListener('click', () => this.startVoiceRecognition());
        this.themeBtn.addEventListener('click', () => {
            this.toggleTheme();
            this.requestNotificationPermission();
        });
        if (this.diagBtn) this.diagBtn.addEventListener('click', () => this.testAlerts());
        this.setupInstallPrompt();
        this.setupDaySelectors();
        this.requestNotificationPermission();
        this.requestWakeLock();
        this.populateSoundSelectors();
        this.setupAudioUpload();
        this.render();
        this.syncTasksWithSW();

        // Loop principal
        setInterval(() => {
            this.checkNotifications();
            this.updateAllColors();
            this.handlePersistentAlarms();
            if (Math.random() > 0.9) this.syncTasksWithSW();
        }, 5000); // Frecuencia aumentada a 5s para que la alarma sea continua
    }

    addNote() {
        const input = document.getElementById('note-text');
        const text = input.value.trim();
        if (!text) return;

        const newNote = {
            id: Date.now(),
            text: text,
            createdAt: new Date().toISOString()
        };

        this.notes.unshift(newNote);
        this.saveNotes();
        this.renderNotes();
        input.value = '';
    }

    deleteNote(id) {
        this.notes = this.notes.filter(n => n.id !== id);
        this.saveNotes();
        this.renderNotes();
    }

    async saveNotes() {
        await idbSet('smart_tasks_notes', this.notes);
    }

    renderNotes() {
        const list = document.getElementById('notes-list');
        if (!list) return;
        list.innerHTML = '';

        this.notes.forEach(note => {
            const card = document.createElement('div');
            card.className = 'note-card';
            card.innerHTML = `
                <p>${this.escapeHtml(note.text)}</p>
                <button class="delete-note" onclick="app.deleteNote(${note.id})">eliminar</button>
            `;
            list.appendChild(card);
        });
    }

    escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }

    handlePersistentAlarms() {
        const alarmingTask = this.tasks.find(t => t.isAlarming);
        if (alarmingTask) {
            this.triggerFlash();
            if (this.alarmSound.src !== alarmingTask.sounds['0']) {
                this.alarmSound.src = alarmingTask.sounds['0'];
            }
            this.alarmSound.play().catch(e => console.log("Interacción requerida para audio"));
        } else {
            this.alarmSound.pause();
            this.alarmSound.currentTime = 0;
            document.body.classList.remove('flash-active');
        }
    }

    openHelp() { document.getElementById('help-modal').style.display = 'flex'; }
    closeHelp() { document.getElementById('help-modal').style.display = 'none'; }

    populateSoundSelectors() {
        const selects = ['sound-5m', 'sound-3m', 'sound-1m', 'sound-0m', 'edit-sound-5m', 'edit-sound-3m', 'edit-sound-1m', 'edit-sound-0m'];
        selects.forEach(id => {
            const select = document.getElementById(id);
            if (!select) return;
            select.innerHTML = '';

            // Sonidos por defecto
            this.soundCatalog.forEach(s => {
                const opt = document.createElement('option');
                opt.value = s.url;
                opt.textContent = s.name;
                select.appendChild(opt);
            });

            // Opción para navegar archivos del teléfono
            const browseOpt = document.createElement('option');
            browseOpt.value = 'browse';
            browseOpt.textContent = '📁 Seleccionar del celular...';
            select.appendChild(browseOpt);

            select.addEventListener('change', () => {
                if (select.value === 'browse') {
                    this.currentSelectingFor = select;
                    document.getElementById('audio-upload').click();
                } else {
                    const preview = new Audio(select.value);
                    preview.play().catch(() => { });
                    setTimeout(() => { preview.pause(); preview.currentTime = 0; }, 10000); // Límite de 10 segundos
                }
            });
        });

        this.setDefaultSounds();
    }

    setDefaultSounds() {
        if (document.getElementById('sound-5m')) {
            document.getElementById('sound-5m').value = this.soundCatalog[4].url; // Ding
            document.getElementById('sound-3m').value = this.soundCatalog[0].url; // Bell
            document.getElementById('sound-1m').value = this.soundCatalog[1].url; // Digital
            document.getElementById('sound-0m').value = this.soundCatalog[3].url; // Siren
        }
    }

    setupAudioUpload() {
        const fileInput = document.getElementById('audio-upload');
        if (!fileInput) return;

        fileInput.addEventListener('change', (e) => {
            const file = e.target.files[0];
            if (file && this.currentSelectingFor) {
                const reader = new FileReader();
                reader.onload = async (event) => {
                    const customUrl = event.target.result;
                    const newSound = { id: 'custom-' + Date.now(), name: '🎵 ' + file.name.substring(0, 10), url: customUrl };

                    this.soundCatalog.push(newSound);
                    await idbSet('smart_tasks_sounds', this.soundCatalog);
                    
                    this.populateSoundSelectors();
                    this.currentSelectingFor.value = customUrl;

                    const preview = new Audio(customUrl);
                    preview.play().catch(() => { });
                    setTimeout(() => { preview.pause(); preview.currentTime = 0; }, 10000);
                    
                    fileInput.value = ''; // Limpiar input
                };
                reader.readAsDataURL(file);
            }
        });
    }

    async requestWakeLock() {
        if ('wakeLock' in navigator) {
            try {
                this.wakeLock = await navigator.wakeLock.request('screen');
                console.log('Pantalla siempre encendida (Wake Lock)');
            } catch (err) {
                console.log('Wake Lock no permitido');
            }
        }
    }

    syncTasksWithSW() {
        if (navigator.serviceWorker.controller) {
            navigator.serviceWorker.controller.postMessage({
                type: 'SYNC_TASKS',
                tasks: this.tasks
            });
        }
    }

    requestNotificationPermission() {
        if ("Notification" in window && Notification.permission !== "granted") {
            Notification.requestPermission();
        }
    }

    toggleTheme() {
        this.theme = this.theme === 'light' ? 'dark' : 'light';
        document.documentElement.setAttribute('data-theme', this.theme);
        localStorage.setItem('smart_tasks_theme', this.theme);
        this.themeBtn.textContent = this.theme === 'light' ? '🌓' : '☀️';
    }

    showForm() { this.formOverlay.style.display = 'flex'; }
    hideForm() {
        this.formOverlay.style.display = 'none';
        document.getElementById('task-title').value = '';
        document.getElementById('task-deadline').value = '';
    }

    setupInstallPrompt() {
        this.deferredPrompt = null;
        window.addEventListener('beforeinstallprompt', (e) => {
            // Prevenir que Chrome muestre el mini-infobar por defecto
            e.preventDefault();
            // Guardar el evento para dispararlo después
            this.deferredPrompt = e;
            // Mostrar nuestro botón de instalación
            if (this.installBtn) this.installBtn.style.display = 'block';
            console.log('PWA: Ready to install');
        });

        if (this.installBtn) {
            this.installBtn.addEventListener('click', async () => {
                if (!this.deferredPrompt) return;
                // Mostrar el prompt nativo
                this.deferredPrompt.prompt();
                // Esperar a la respuesta del usuario
                const { outcome } = await this.deferredPrompt.userChoice;
                console.log(`PWA: User response to install prompt: ${outcome}`);
                // Limpiar el guardado
                this.deferredPrompt = null;
                // Ocultar botón
                this.installBtn.style.display = 'none';
            });
        }

        window.addEventListener('appinstalled', (evt) => {
            console.log('PWA: Installed successfully');
            if (this.installBtn) this.installBtn.style.display = 'none';
        });
    }

    setupDaySelectors() {
        const containers = ['.day-selector', '#edit-day-selector'];
        containers.forEach(selector => {
            const container = document.querySelector(selector);
            if (!container) return;
            container.querySelectorAll('.day-btn').forEach(btn => {
                btn.addEventListener('click', () => {
                    btn.classList.toggle('selected');
                });
            });
        });

        const dailyAll = document.getElementById('task-daily-all');
        if (dailyAll) {
            dailyAll.addEventListener('change', () => {
                const dayBtns = document.querySelector('.day-selector').querySelectorAll('.day-btn');
                dayBtns.forEach(btn => {
                    if (dailyAll.checked) btn.classList.add('selected');
                    else btn.classList.remove('selected');
                });
            });
        }
    }

    addTask() {
        const title = document.getElementById('task-title').value;
        const deadline = document.getElementById('task-deadline').value;
        if (!title || !deadline) return alert('Por favor llena todos los campos');

        // Capturar días seleccionados
        const selectedDays = Array.from(document.querySelector('.day-selector').querySelectorAll('.day-btn.selected'))
            .map(btn => parseInt(btn.dataset.day));

        const newTask = {
            id: Date.now(),
            title,
            deadline,
            updateCount: 0,
            x: Math.random() * (window.innerWidth - 300) + 20,
            y: Math.random() * (window.innerHeight - 400) + 150,
            zIndex: ++this.maxZIndex,
            isMini: false,
            isAlarming: false,
            notified: [],
            repeat: selectedDays, // Array de números (0-6)
            sounds: {
                '5': document.getElementById('sound-5m').value,
                '3': document.getElementById('sound-3m').value,
                '1': document.getElementById('sound-1m').value,
                '0': document.getElementById('sound-0m').value
            }
        };

        this.tasks.push(newTask);
        this.save();
        this.syncTasksWithSW();
        this.render();
        this.hideForm();
    }

    toggleSize(id) {
        const task = this.tasks.find(t => t.id === id);
        task.isMini = !task.isMini;
        this.save();
        this.render();
    }

    triggerFlash() {
        console.log("Triggering Flash...");
        document.body.classList.add('flash-active');
        // Asegurar que el sonido suene al menos una vez (algunos navegadores requieren interacción previa)
        this.alarmSound.play().catch(e => console.log("Audio bloqueado, esperando interacción."));

        setTimeout(() => {
            document.body.classList.remove('flash-active');
        }, 3000); // Duración extendida para el flash intenso
    }

    testAlerts() {
        alert("Probando Alertas: Deberías ver un flash (rojo), sentir vibración y ver una notificación de prueba.");

        // 1. Flash
        this.triggerFlash();

        // 2. Vibración
        if ("vibrate" in navigator) {
            navigator.vibrate([200, 100, 200, 100, 500]);
        } else {
            console.log("Vibración no soportada en este dispositivo.");
        }

        // 3. Notificación
        if ("Notification" in window) {
            if (Notification.permission === "granted") {
                new Notification("Prueba de Smart Tasks", { body: "Si ves esto, las notificaciones funcionan." });
            } else {
                Notification.requestPermission();
            }
        }
    }

    checkNotifications() {
        const now = new Date();
        this.tasks.forEach(task => {
            const due = new Date(task.deadline);
            const diffSecs = (due - now) / 1000;
            const diffMins = Math.floor(diffSecs / 60);

            [5, 3, 1, 0].forEach(min => {
                if (diffMins === min && !task.notified.includes(min)) {
                    if (diffSecs > -30) {
                        this.triggerAlert(task, min);
                    }
                }
            });
        });

        // 7:00 AM y 7:00 PM (19:00) Chequeo diario de Periodo
        const hr = now.getHours();
        const min = now.getMinutes();
        if ((hr === 7 || hr === 19) && min === 0) {
            const key = `period_${now.getFullYear()}_${now.getMonth()}_${now.getDate()}_${hr}`;
            if (!this.notifiedPeriods.includes(key)) {
                this.notifiedPeriods.push(key);
                idbSet('smart_tasks_notified_periods', this.notifiedPeriods);
                this.triggerPeriodPredictionAlert();
            }
        }
    }

    triggerPeriodPredictionAlert() {
        const prediction = this.calculatePrediction();
        if (!prediction || prediction.futureStarts.length === 0) return;
        
        const now = new Date();
        const nextStart = prediction.futureStarts.find(d => d > now);
        if (!nextStart) return;

        const diffTime = nextStart - now;
        const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
        let titleMsg = "Pronóstico Menstrual";
        let msg = `Tu próximo ciclo llegaría en ${diffDays} días aprox. (${nextStart.toLocaleDateString('es-ES', { day: 'numeric', month: 'short' })})`;

        if ('serviceWorker' in navigator && Notification.permission === "granted") {
            navigator.serviceWorker.ready.then(reg => {
                reg.showNotification(titleMsg, { body: msg, icon: "./icon.png", vibrate: [200, 100, 200] });
            });
        } else if ("Notification" in window && Notification.permission === "granted") {
            new Notification(titleMsg, { body: msg, icon: "./icon.png" });
        }
    }

    triggerAlert(task, min) {
        let msg = min === 0 ? `¡TIEMPO CUMPLIDO!: ${task.title}` : `Solo faltan ${min} min para: ${task.title}`;

        // 0. Sonido puntual (para 5, 3, 1 min) - Dura solo 10 segundos
        if (min > 0 && task.sounds[min]) {
            const tempAudio = new Audio(task.sounds[min]);
            tempAudio.play().catch(() => { });
            setTimeout(() => { tempAudio.pause(); tempAudio.currentTime = 0; }, 10000);
        }

        // 1. Notificación via Service Worker (MÁXIMA PRIORIDAD)
        if ('serviceWorker' in navigator && Notification.permission === "granted") {
            navigator.serviceWorker.ready.then(registration => {
                registration.showNotification("Smart Tasks", {
                    body: msg,
                    icon: "./icon.png",
                    vibrate: [300, 100, 300, 100, 500],
                    tag: 'task-alert-' + task.id,
                    renotify: true,
                    requireInteraction: true
                });
            });
        } else if ("Notification" in window && Notification.permission === "granted") {
            // Fallback si el SW no está listo
            new Notification("Smart Tasks", { body: msg, icon: "./icon.png" });
        }

        // 2. Vibración
        if ("vibrate" in navigator) {
            navigator.vibrate([300, 100, 300]);
        }

        // 3. Flash
        this.triggerFlash();

        if (min === 0) {
            task.isAlarming = true;
            this.render();
        }

        task.notified.push(min);
        this.save();
    }

    stopAlarm(id) {
        const task = this.tasks.find(t => t.id === id);
        if (task) {
            task.isAlarming = false;
            this.save();
            this.render();
            this.handlePersistentAlarms();
        }
    }

    completeTask(id) {
        const index = this.tasks.findIndex(t => t.id === id);
        const task = this.tasks[index];

        if (task.repeat && task.repeat.length > 0) {
            // Recurrente: Buscar el siguiente día en la lista
            const currentDeadline = new Date(task.deadline);
            let nextDate = new Date(currentDeadline);
            let found = false;

            // Buscamos en los próximos 7 días
            for (let i = 1; i <= 7; i++) {
                nextDate.setDate(nextDate.getDate() + 1);
                if (task.repeat.includes(nextDate.getDay())) {
                    found = true;
                    break;
                }
            }

            if (found) {
                task.deadline = nextDate.toISOString().slice(0, 16);
                task.notified = [];
                task.updateCount = 0;
                task.isAlarming = false;
                alert(`¡Tarea repetida! Próxima fecha: ${nextDate.toLocaleDateString()} ${nextDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`);
            } else {
                this.history.unshift({ ...task, finishedAt: new Date().toISOString() });
                this.tasks.splice(index, 1);
            }
        } else {
            // Normal: Al historial
            this.history.unshift({ ...task, finishedAt: new Date().toISOString() });
            this.tasks.splice(index, 1);
        }

        this.save();
        this.render();
    }

    renderHistory() {
        const list = document.getElementById('history-list');
        list.innerHTML = '';
        this.history.forEach(task => {
            const card = document.createElement('div');
            card.className = 'history-card done';
            card.innerHTML = `
                <div>
                    <strong>${task.title}</strong><br>
                    <small>Terminada: ${new Date(task.finishedAt).toLocaleString()}</small>
                </div>
                <span>✔️</span>
            `;
            list.appendChild(card);
        });
    }

    deleteTask(id) {
        if (confirm('¿Estás seguro de borrarla?')) {
            this.tasks = this.tasks.filter(t => t.id !== id);
            this.save();
            this.render();
        }
    }

    openEditModal(id) {
        const task = this.tasks.find(t => t.id === id);
        if (task.updateCount >= 2) return alert('Límite de 2 actualizaciones.');
        this.currentEditId = id;
        document.getElementById('edit-title').value = task.title;
        document.getElementById('edit-deadline').value = task.deadline;

        // Cargar días en modal edición
        const editDayBtns = document.getElementById('edit-day-selector').querySelectorAll('.day-btn');
        editDayBtns.forEach(btn => {
            if (task.repeat && Array.isArray(task.repeat) && task.repeat.includes(parseInt(btn.dataset.day))) {
                btn.classList.add('selected');
            } else {
                btn.classList.remove('selected');
            }
        });

        // Load sounds into edit modal
        if (task.sounds) {
            document.getElementById('edit-sound-5m').value = task.sounds['5'];
            document.getElementById('edit-sound-3m').value = task.sounds['3'];
            document.getElementById('edit-sound-1m').value = task.sounds['1'];
            document.getElementById('edit-sound-0m').value = task.sounds['0'];
        }

        document.getElementById('update-warning').textContent = `Quedan ${2 - task.updateCount}.`;
        document.getElementById('edit-modal').style.display = 'flex';
    }

    saveEdit() {
        const task = this.tasks.find(t => t.id === this.currentEditId);
        task.title = document.getElementById('edit-title').value;
        task.deadline = document.getElementById('edit-deadline').value;

        // Guardar nuevos días
        task.repeat = Array.from(document.getElementById('edit-day-selector').querySelectorAll('.day-btn.selected'))
            .map(btn => parseInt(btn.dataset.day));

        // Save new sounds
        task.sounds = {
            '5': document.getElementById('edit-sound-5m').value,
            '3': document.getElementById('edit-sound-3m').value,
            '1': document.getElementById('edit-sound-1m').value,
            '0': document.getElementById('edit-sound-0m').value
        };

        task.updateCount++;
        task.notified = []; // Reset notifications on edit
        this.save();
        this.render();
        this.closeModal();
    }

    closeModal() {
        document.getElementById('edit-modal').style.display = 'none';
        this.currentEditId = null;
    }

    toggleNav(force) {
        const isOpen = force !== undefined ? force : !this.navBar.classList.contains('open');
        if (isOpen) {
            this.navBar.classList.add('open');
            this.navHandle.classList.add('hidden');
        } else {
            this.navBar.classList.remove('open');
            this.navHandle.classList.remove('hidden');
        }
    }

    switchView(viewName) {
        document.querySelectorAll('.view-section').forEach(s => s.classList.remove('active'));
        document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));

        // Header minimalist logic
        const mainHeader = document.querySelector('.header-main');
        const viewTitles = document.querySelectorAll('.view-title');

        if (viewName === 'board') {
            document.getElementById('task-list').classList.add('active');
            this.navBoard.classList.add('active');
            this.fab.style.display = 'flex';
            if (mainHeader) mainHeader.style.display = 'block';
            viewTitles.forEach(t => t.style.display = 'block');
        } else {
            if (mainHeader) mainHeader.style.display = 'none';
            viewTitles.forEach(t => t.style.display = 'none');

            if (viewName === 'history') {
                document.getElementById('history-view').classList.add('active');
                this.navHistory.classList.add('active');
                this.fab.style.display = 'none';
                this.renderHistory();
            } else if (viewName === 'period') {
                document.getElementById('period-view').classList.add('active');
                this.navPeriod.classList.add('active');
                this.fab.style.display = 'none';
                this.renderPeriod();
            } else if (viewName === 'draft') {
                document.getElementById('draft-view').classList.add('active');
                this.navDraft.classList.add('active');
                this.fab.style.display = 'none';
            }
        }
    }

    changeMonth(delta) {
        this.currentCalDate.setMonth(this.currentCalDate.getMonth() + delta);
        this.renderPeriod();
    }

    renderPeriod() {
        // Obtenemos los días primero para calcular la predicción
        const prediction = this.calculatePrediction();
        this.renderCalendar(prediction);
        this.renderPeriodStats(prediction);
    }

    calculatePrediction() {
        if (this.periodDays.length < 2) return null;

        const starts = this.getCycleStarts();
        const cycles = this.getCycleLengths(starts);

        if (cycles.length === 0) return null;

        const recentCycles = cycles.slice(-4);
        const avg = Math.round(recentCycles.reduce((a, b) => a + b, 0) / recentCycles.length);

        const lastStart = starts[starts.length - 1];

        const predictionDates = [];
        const futureStarts = [];

        // Generar 4 predicciones
        for (let j = 1; j <= 4; j++) {
            const nextStart = new Date(lastStart.getTime() + (avg * j) * 86400000);
            futureStarts.push(nextStart);
            for (let i = 0; i < 5; i++) {
                const d = new Date(nextStart.getTime() + i * 86400000);
                predictionDates.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);
            }
        }

        return {
            dates: predictionDates,
            avg: avg,
            futureStarts: futureStarts
        };
    }

    getCycleStarts() {
        const sortedDays = [...this.periodDays].sort();
        const starts = [];
        sortedDays.forEach((day, i) => {
            if (i === 0) {
                starts.push(new Date(day));
            } else {
                const prev = new Date(sortedDays[i - 1]);
                const curr = new Date(day);
                const diffDays = (curr - prev) / (1000 * 3600 * 24);
                if (diffDays > 4) { // Umbral para nuevo ciclo
                    starts.push(curr);
                }
            }
        });
        return starts;
    }

    getCycleLengths(starts) {
        const cycles = [];
        for (let i = 1; i < starts.length; i++) {
            const diff = (starts[i] - starts[i - 1]) / (1000 * 3600 * 24);
            cycles.push(Math.round(diff));
        }
        return cycles;
    }

    renderCalendar(prediction = null) {
        const grid = document.getElementById('calendar-grid');
        const display = document.getElementById('current-month-display');
        if (!grid || !display) return;
        grid.innerHTML = '';

        const year = this.currentCalDate.getFullYear();
        const month = this.currentCalDate.getMonth();
        display.textContent = new Intl.DateTimeFormat('es-ES', { month: 'long', year: 'numeric' }).format(this.currentCalDate);

        const firstDay = new Date(year, month, 1).getDay();
        const daysInMonth = new Date(year, month + 1, 0).getDate();
        const offset = firstDay === 0 ? 6 : firstDay - 1;

        for (let i = 0; i < offset; i++) {
            grid.appendChild(document.createElement('div'));
        }

        const today = new Date();
        const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;

        for (let d = 1; d <= daysInMonth; d++) {
            const dateStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
            const dayEl = document.createElement('div');
            dayEl.className = 'calendar-day';
            dayEl.textContent = d;

            if (dateStr === todayStr) {
                dayEl.classList.add('today');
            }

            if (this.periodDays.includes(dateStr)) {
                dayEl.classList.add('is-period');
            } else if (prediction && prediction.dates.includes(dateStr)) {
                dayEl.classList.add('is-predicted');
            }

            dayEl.addEventListener('click', async () => {
                if (this.periodDays.includes(dateStr)) {
                    this.periodDays = this.periodDays.filter(day => day !== dateStr);
                } else {
                    this.periodDays.push(dateStr);
                    this.periodDays.sort();
                }
                await idbSet('smart_tasks_period_days', this.periodDays);
                this.renderPeriod();
            });

            grid.appendChild(dayEl);
        }
    }

    renderPeriodStats(prediction = null) {
        const chart = document.getElementById('period-chart');
        const avgDisplay = document.getElementById('cycle-average');
        if (!chart || !avgDisplay) return;
        chart.innerHTML = '';

        if (!prediction) {
            avgDisplay.textContent = "Anota al menos 2 periodos para ver gráficas.";
            return;
        }

        const starts = this.getCycleStarts();
        const cycles = this.getCycleLengths(starts);

        // Mostrar últimas 6 barras
        cycles.slice(-6).forEach((val, i) => {
            const barWrapper = document.createElement('div');
            barWrapper.className = 'chart-wrapper';

            const bar = document.createElement('div');
            bar.className = 'chart-bar';
            bar.style.height = `${Math.min(val * 2, 110)}px`;
            bar.setAttribute('data-val', val);

            const label = document.createElement('div');
            label.className = 'chart-label';
            label.textContent = `C${i + 1}`;

            barWrapper.appendChild(bar);
            barWrapper.appendChild(label);
            chart.appendChild(barWrapper);
        });

        avgDisplay.innerHTML = `
            <div>Ciclo promedio: <strong>${prediction.avg} días</strong></div>
            <div class="prediction-list">
                ${prediction.futureStarts.map((date, i) => `
                    <div class="prediction-item">
                        <span>P${i + 1}:</span> <strong>${date.toLocaleDateString('es-ES', { day: 'numeric', month: 'short' })}</strong>
                    </div>
                `).join('')}
            </div>
        `;
    }

    startVoiceRecognition() {
        if (!('webkitSpeechRecognition' in window)) return alert('Voz no soportada');
        const recognition = new webkitSpeechRecognition();
        recognition.lang = 'es-ES';
        this.voiceBtn.textContent = '🛑';
        recognition.start();

        recognition.onresult = (e) => {
            document.getElementById('task-title').value = e.results[0][0].transcript;
            this.voiceBtn.textContent = '🎙️';
        };
        recognition.onend = () => { this.voiceBtn.textContent = '🎙️'; };
    }

    async save() {
        try {
            await idbSet('smart_tasks', this.tasks);
            await idbSet('smart_tasks_history', this.history);
        } catch(e) {
            console.error("Storage Error", e);
        }
    }

    getStatusColor(deadline) {
        const now = new Date();
        const due = new Date(deadline);
        const diffMins = (due - now) / (1000 * 60);
        if (diffMins < 5) return '#ef4444';
        if (diffMins < 60) return '#f59e0b';
        return '#10b981';
    }

    updateAllColors() {
        this.tasks.forEach(task => {
            const icon = document.querySelector(`[data-id="${task.id}"] .task-status-icon`);
            if (icon) icon.style.backgroundColor = this.getStatusColor(task.deadline);
        });
    }

    render() {
        const list = document.getElementById('task-list');
        const deleteZone = document.getElementById('delete-zone');
        list.innerHTML = '';

        this.tasks.forEach(task => {
            const color = this.getStatusColor(task.deadline);
            const card = document.createElement('div');
            card.className = `task-card ${task.isMini ? 'mini' : ''} ${task.isAlarming ? 'alarming' : ''}`;
            card.setAttribute('data-id', task.id);
            card.style.left = `${task.x}px`;
            card.style.top = `${task.y}px`;
            card.style.zIndex = task.zIndex || 100;

            card.innerHTML = `
                <div class="task-status-icon" style="background-color: ${color}"></div>
                <h3>${task.title}</h3>
                <p class="task-deadline">🕒 ${new Date(task.deadline).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</p>
                <div class="task-actions">
                    <button class="btn-icon-mobile" onclick="app.completeTask(${task.id}); event.stopPropagation();">✔️</button>
                    <button class="btn-icon-mobile" onclick="app.toggleSize(${task.id}); event.stopPropagation();">${task.isMini ? '➕' : '➖'}</button>
                    ${!task.isMini ? `<button class="btn-icon-mobile" onclick="app.openEditModal(${task.id}); event.stopPropagation();">✏️</button>` : ''}
                    <button class="btn-icon-mobile" onclick="app.deleteTask(${task.id}); event.stopPropagation();">🗑️</button>
                </div>
            `;

            let startX, startY, initialCardX, initialCardY;

            const onMoveStart = (clientX, clientY) => {
                task.zIndex = ++this.maxZIndex;
                card.style.zIndex = task.zIndex;
                card.classList.add('dragging');
                deleteZone.classList.add('active');
                startX = clientX; startY = clientY;
                initialCardX = task.x; initialCardY = task.y;
            };

            const onMoving = (clientX, clientY) => {
                task.x = initialCardX + (clientX - startX);
                task.y = initialCardY + (clientY - startY);
                card.style.left = `${task.x}px`;
                card.style.top = `${task.y}px`;
                const rect = deleteZone.getBoundingClientRect();
                if (clientY > rect.top) deleteZone.classList.add('drag-over');
                else deleteZone.classList.remove('drag-over');
            };

            const onMoveEnd = (clientX, clientY) => {
                card.classList.remove('dragging');
                deleteZone.classList.remove('active');
                if (clientY > deleteZone.getBoundingClientRect().top) {
                    this.deleteTask(task.id);
                    deleteZone.classList.remove('drag-over');
                } else this.save();
            };

            card.addEventListener('touchstart', (e) => {
                if (task.isAlarming) {
                    this.stopAlarm(task.id);
                    return;
                }
                onMoveStart(e.touches[0].clientX, e.touches[0].clientY);
            }, { passive: true });
            card.addEventListener('touchmove', (e) => {
                if (task.isAlarming) return;
                onMoving(e.touches[0].clientX, e.touches[0].clientY);
                e.preventDefault();
            }, { passive: false });
            card.addEventListener('touchend', (e) => {
                if (task.isAlarming) return;
                onMoveEnd(e.changedTouches[0].clientX, e.changedTouches[0].clientY);
            });

            card.onmousedown = (e) => {
                if (task.isAlarming) {
                    this.stopAlarm(task.id);
                    return;
                }
                onMoveStart(e.clientX, e.clientY);
                document.onmousemove = (e) => onMoving(e.clientX, e.clientY);
                document.onmouseup = (e) => { document.onmousemove = null; document.onmouseup = null; onMoveEnd(e.clientX, e.clientY); };
            };

            list.appendChild(card);
        });
    }
}
const app = new TaskManager();
