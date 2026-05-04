import { apiFetch } from './api.js';
import { toast, updateIcons } from './utils.js';

let _statusSource = null;
let _isConnected = false;

export function initLivePanel() {
    // Tab switching is handled in script.js, but we can add specific init here
    document.getElementById('btn-live-connect')?.addEventListener('click', toggleConnection);
    document.getElementById('btn-live-start')?.addEventListener('click', () => sendControl('start', { scaffold_id: window.App?.scaffoldId }));
    document.getElementById('btn-live-pause')?.addEventListener('click', () => sendControl('pause'));
    document.getElementById('btn-live-stop')?.addEventListener('click',  () => sendControl('stop'));
    document.getElementById('btn-live-step-line')?.addEventListener('click',   () => sendControl('step_line',   { scaffold_id: window.App?.scaffoldId }));
    document.getElementById('btn-live-step-motion')?.addEventListener('click', () => sendControl('step_motion', { scaffold_id: window.App?.scaffoldId }));
    document.getElementById('btn-live-clear-terminal')?.addEventListener('click', () => {
        document.getElementById('live-terminal').innerHTML = '';
    });
    document.getElementById('btn-live-firmware-restart')?.addEventListener('click', () => sendControl('firmware_restart'));

    document.getElementById('btn-live-print')?.addEventListener('click', () => {
        // Switch to live tab
        const liveTab = document.querySelector('[data-tab="live"]');
        if (liveTab) liveTab.click();
    });

    window.addEventListener('bios:gcode-ready', () => {
        document.getElementById('btn-live-print')?.classList.remove('hidden');
    });

    window.addEventListener('bios:reset', () => {
        document.getElementById('btn-live-print')?.classList.add('hidden');
        disconnect(); // Disconnect if resetting
    });

    // Start status listener
    startStatusListener();
}

async function toggleConnection() {
    if (_isConnected) {
        await disconnect();
    } else {
        await connect();
    }
}

async function connect() {
    try {
        const btn = document.getElementById('btn-live-connect');
        btn.disabled = true;
        btn.textContent = 'Connecting...';
        
        await apiFetch('/api/live/connect', {
            method: 'POST',
            body: JSON.stringify({})
        });
        
        logTerminal('Initializing connection...', 'info');
    } catch (err) {
        toast('Connection failed: ' + err.message, 'error');
        logTerminal('Error: ' + err.message, 'err');
        const btn = document.getElementById('btn-live-connect');
        btn.disabled = false;
        btn.textContent = 'Connect Printer';
    }
}

async function disconnect() {
    try {
        await apiFetch('/api/live/disconnect', { method: 'POST' });
        logTerminal('Disconnected', 'info');
    } catch (err) {
        toast('Disconnect failed: ' + err.message, 'error');
    }
}

async function sendControl(command, extra = {}) {
    try {
        await apiFetch('/api/live/control', {
            method: 'POST',
            body: JSON.stringify({ command, ...extra })
        });
        // No logueamos un eco "Sent: X" — la línea G-code real (last_command)
        // o el motivo de fallo (last_response) llegan luego por SSE
    } catch (err) {
        toast('Control failed: ' + err.message, 'error');
        logTerminal('Failed: ' + command.toUpperCase(), 'err');
    }
}

function startStatusListener() {
    if (_statusSource) _statusSource.close();

    _statusSource = new EventSource('/api/live/status');
    
    _statusSource.onmessage = (event) => {
        const status = JSON.parse(event.data);
        updateUI(status);
    };

    _statusSource.onerror = (err) => {
        console.error('Live status SSE error:', err);
        // Retry will happen automatically by EventSource
    };
}

let _lastLoggedCmd = null;
let _lastLoggedResp = null;

function updateUI(status) {
    const connDot = document.getElementById('live-conn-status');
    const connBtn = document.getElementById('btn-live-connect');
    const ctrlCard = document.getElementById('live-control-card');
    const progCard = document.getElementById('live-progress-card');
    const printBadge = document.getElementById('live-print-badge');

    _isConnected = status.status === 'connected';

    // Connection UI
    if (connDot) {
        const name = status.printer_name || 'Printer';
        const detail = status.port ? ` (${status.port})` : '';
        connDot.className = 'flex items-center gap-1.5 text-[10px] font-bold uppercase ' + status.status;
        connDot.innerHTML = `<span class="w-2 h-2 rounded-full ${status.status === 'connected' ? 'bg-emerald-500' : (status.status === 'connecting' ? 'bg-amber-500' : 'bg-slate-300')}"></span> ${name}${detail} — ${status.status}`;
    }

    if (connBtn) {
        connBtn.disabled = status.status === 'connecting';
        connBtn.textContent = _isConnected ? 'Disconnect' : (status.status === 'connecting' ? 'Connecting...' : 'Connect Printer');
        connBtn.classList.toggle('bg-rose-600', _isConnected);
        connBtn.classList.toggle('bg-slate-800', !_isConnected);
    }

    // Control UI
    if (ctrlCard) {
        ctrlCard.classList.toggle('opacity-50', !_isConnected);
        ctrlCard.classList.toggle('pointer-events-none', !_isConnected);
    }

    // Step controls (solo válidos en modo stream)
    const stepBtns = ['btn-live-step-line', 'btn-live-step-motion'].map(id => document.getElementById(id));
    const stepEnabled = _isConnected && status.mode === 'stream';
    stepBtns.forEach(b => {
        if (!b) return;
        b.disabled = !stepEnabled;
        b.classList.toggle('opacity-40', !stepEnabled);
        b.classList.toggle('cursor-not-allowed', !stepEnabled);
        if (status.mode === 'upload') {
            b.title = 'Step controls no disponibles en modo Upload (Klipper imprime el archivo entero). Cambia el modo de la impresora a "Stream" para usarlos.';
        } else {
            b.title = '';
        }
    });

    // Printer State Card (Klipper upload mode)
    const stateCard = document.getElementById('live-printer-state-card');
    if (stateCard) {
        const showState = _isConnected && status.mode === 'upload' && (status.klipper_state || Object.keys(status.temps || {}).length > 0);
        stateCard.classList.toggle('hidden', !showState);
        if (showState) {
            const stateEl = document.getElementById('live-klipper-state');
            if (stateEl) {
                stateEl.textContent = status.klipper_state || '—';
                const s = (status.klipper_state || '').toLowerCase();
                stateEl.className = 'text-[10px] font-bold uppercase tracking-wider ' +
                    (s === 'printing' ? 'text-rose-600' :
                     s === 'paused' ? 'text-amber-600' :
                     s === 'complete' ? 'text-emerald-600' :
                     (s === 'error' || s === 'shutdown') ? 'text-rose-700' :
                     'text-slate-500');
            }
            const fmtT = t => t ? `${(t.actual ?? 0).toFixed(1)}° / ${(t.target ?? 0).toFixed(0)}°` : '— / —';
            const tEl = document.getElementById('live-temp-hotend');
            const bEl = document.getElementById('live-temp-bed');
            if (tEl) tEl.textContent = fmtT(status.temps?.extruder);
            if (bEl) bEl.textContent = fmtT(status.temps?.heater_bed);

            const fwBtn = document.getElementById('btn-live-firmware-restart');
            if (fwBtn) {
                const needsRestart = ['error', 'shutdown'].includes((status.klipper_state || '').toLowerCase());
                fwBtn.classList.toggle('hidden', !needsRestart);
            }
        }
    }

    if (printBadge) {
        const isPrinting = _isConnected && status.current_line > 0 && status.current_line < status.total_lines && !status.is_paused;
        printBadge.classList.toggle('hidden', !isPrinting);
    }

    // Progress UI
    if (progCard) {
        progCard.classList.toggle('hidden', status.total_lines === 0);
        const pct = status.total_lines > 0 ? Math.round((status.current_line / status.total_lines) * 100) : 0;
        document.getElementById('live-progress-text').textContent = pct + '%';
        document.getElementById('live-line-text').textContent = `Line ${status.current_line} / ${status.total_lines}`;
        document.getElementById('live-progress-bar').style.width = pct + '%';
    }

    // 3D Viewer Sync
    if (window._biosprintViewer && status.current_line >= 0) {
        window._biosprintViewer.setLiveStep(status.current_line);
    }

    // Log command and response to terminal
    if (status.last_command && status.last_command !== _lastLoggedCmd) {
        logTerminal(status.last_command, 'out');
        _lastLoggedCmd = status.last_command;
    }
    if (status.last_response && status.last_response !== _lastLoggedResp) {
        logTerminal(status.last_response, 'in');
        _lastLoggedResp = status.last_response;
    }
}

function logTerminal(msg, type = 'info') {
    const terminal = document.getElementById('live-terminal');
    if (!terminal) return;

    const line = document.createElement('div');
    line.className = 'terminal-line terminal-' + type;
    
    const dir = document.createElement('span');
    dir.className = 'terminal-dir';
    dir.textContent = type === 'out' ? '>>' : (type === 'in' ? '<<' : '•');
    
    const text = document.createElement('span');
    text.className = 'terminal-msg';
    text.textContent = msg;
    
    line.appendChild(dir);
    line.appendChild(text);
    terminal.appendChild(line);
    
    // Auto scroll
    terminal.scrollTop = terminal.scrollHeight;

    // Limit lines
    while (terminal.children.length > 100) {
        terminal.removeChild(terminal.firstChild);
    }
}
