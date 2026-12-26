const { ipcRenderer: hwIpcRenderer } = require('electron');
const Store = require('electron-store');
const store = new Store();

class HardwareAcceleration {
    mediaPlayer: HTMLVideoElement;
    isHardwareAccelerated: boolean;

    constructor(mediaPlayer) {
        this.mediaPlayer = mediaPlayer;
        this.isHardwareAccelerated = store.get('hardwareAcceleration', true);
    }

    checkSupport() {
        const canvas = document.createElement('canvas');
        const gl = (canvas.getContext('webgl') || canvas.getContext('experimental-webgl')) as WebGLRenderingContext | null;
        
        if (!gl) {
            console.warn('WebGL not supported - hardware acceleration may be limited');
            return false;
        }
    
        // Check for video texture support
        const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
        if (debugInfo) {
            const renderer = gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL);
            console.log('Graphics hardware:', renderer);
        }
    
        return true;
    }

    toggle(enabled) {
        this.isHardwareAccelerated = enabled;
        store.set('hardwareAcceleration', enabled);
        
        if (this.mediaPlayer) {
            if (enabled) {
                // Enable hardware acceleration
                this.mediaPlayer.style.transform = 'translateZ(0)';
                this.mediaPlayer.style.willChange = 'transform';
                this.mediaPlayer.classList.remove('no-hardware-acceleration');
                
                // Force video decoder hardware acceleration when available
                this.mediaPlayer.setAttribute('x-webkit-airplay', 'allow');
                this.mediaPlayer.setAttribute('webkit-playsinline', '');
                this.mediaPlayer.setAttribute('playsinline', '');
                
                // Add hardware accelerated video rendering
                this.mediaPlayer.style.backfaceVisibility = 'hidden';
                this.mediaPlayer.style.perspective = '1000px';
                this.mediaPlayer.style.transform = 'translate3d(0,0,0)'; // Force GPU layer
                
                // Force video rendering to happen on GPU
                this.mediaPlayer.style.position = 'relative';
                this.mediaPlayer.style.zIndex = '1';
            } else {
                // Disable hardware acceleration
                this.mediaPlayer.style.transform = 'none';
                this.mediaPlayer.style.willChange = 'auto';
                this.mediaPlayer.classList.add('no-hardware-acceleration');
                this.mediaPlayer.removeAttribute('x-webkit-airplay');
                this.mediaPlayer.removeAttribute('webkit-playsinline');
                this.mediaPlayer.removeAttribute('playsinline');
                this.mediaPlayer.style.backfaceVisibility = 'visible';
                this.mediaPlayer.style.perspective = 'none';
            }
        }
    }

    handleError(error, currentPath, onRetry) {
        if (error && this.isHardwareAccelerated) {
            const errorCode = error.code;
            // Check for common hardware acceleration related errors
            if (errorCode === MediaError.MEDIA_ERR_DECODE || 
                errorCode === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED) {
                console.warn('Possible hardware acceleration error, falling back to software decoding');
                this.toggle(false);
                
                // Retry playback if callback provided
                if (onRetry && currentPath) {
                    onRetry(currentPath);
                }
            }
        }
    }

    addCodecSupport(filePath) {
        if (this.isHardwareAccelerated && filePath.toLowerCase().endsWith('.mp4')) {
            this.mediaPlayer.setAttribute('type', 'video/mp4; codecs="avc1.42E01E"');
        }
    }

    isEnabled() {
        return this.isHardwareAccelerated;
    }

    getDetectedRenderer() {
        try {
            const canvas = document.createElement('canvas');
            const gl = (canvas.getContext('webgl') || canvas.getContext('experimental-webgl')) as WebGLRenderingContext | null;
            if (!gl) return 'Unavailable (WebGL not supported)';
            const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
            if (debugInfo) {
                return String(gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) || 'Unknown GPU');
            }
            return 'Hardware GPU (details unavailable)';
        } catch {
            return 'Unknown GPU';
        }
    }
}

const HW_ACCEL_MODES = [
    {
        id: 'auto',
        title: 'Safe / Automatic (Recommended)',
        description: 'Lets Electron choose the safest GPU path automatically. Best stability for multi-GPU, hybrid AMD/NVIDIA, and DisplayLink USB setups.'
    },
    {
        id: 'high-performance',
        title: 'High Performance (Discrete GPU)',
        description: 'Hints Chromium to prefer your dedicated GPU with GPU rasterization and hardware video decode, without bypassing driver safety blocklists.'
    },
    {
        id: 'off',
        title: 'Software Only (Off)',
        description: 'Disables hardware acceleration completely. Use this if you experience freezes, flickering, or driver issues.'
    }
];

function initHardwareAccelerationUI(hwInstance) {
    let selectedMode = 'auto';
    let activeMode = 'auto';

    const overlay = document.createElement('div');
    overlay.id = 'hw-accel-overlay';
    Object.assign(overlay.style, {
        position: 'fixed', inset: '0', backgroundColor: 'rgba(0, 0, 0, 0.6)',
        zIndex: '10001', display: 'none', alignItems: 'center', justifyContent: 'center'
    });

    const box = document.createElement('div');
    Object.assign(box.style, {
        background: 'var(--bg-dark, #232323)', color: 'var(--text-color, #e0e0e0)',
        borderRadius: '10px', width: 'min(540px, 92vw)', padding: '20px',
        boxShadow: '0 10px 40px rgba(0, 0, 0, 0.5)', border: '1px solid rgba(255, 255, 255, 0.08)',
        fontFamily: 'system-ui, -apple-system, sans-serif'
    });

    const header = document.createElement('div');
    Object.assign(header.style, {
        display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '12px'
    });
    const titleEl = document.createElement('h2');
    titleEl.innerText = 'Hardware Acceleration';
    Object.assign(titleEl.style, { margin: '0', color: 'var(--primary-color, #ff6600)', fontSize: '17px' });
    header.appendChild(titleEl);

    const detectedEl = document.createElement('div');
    Object.assign(detectedEl.style, {
        fontSize: '12px', color: 'rgba(255, 255, 255, 0.6)', marginBottom: '14px',
        padding: '8px 10px', borderRadius: '6px', background: 'rgba(255, 255, 255, 0.04)'
    });

    const listEl = document.createElement('div');
    Object.assign(listEl.style, { display: 'flex', flexDirection: 'column', gap: '8px', marginBottom: '14px' });

    const noteEl = document.createElement('div');
    noteEl.innerText = 'Changes take effect after restarting ffinflow.';
    Object.assign(noteEl.style, { fontSize: '12px', color: 'rgba(255, 255, 255, 0.5)', marginBottom: '14px' });

    const statusEl = document.createElement('div');
    Object.assign(statusEl.style, { fontSize: '12px', color: '#ff9b9b', marginBottom: '10px', display: 'none' });

    const footer = document.createElement('div');
    Object.assign(footer.style, { display: 'flex', justifyContent: 'flex-end', gap: '8px' });

    function makeButton(label, variant?) {
        const isPrimary = variant === 'primary';
        const btn = document.createElement('button');
        btn.innerText = label;
        Object.assign(btn.style, {
            padding: '8px 14px', borderRadius: '5px', fontSize: '13px', cursor: 'pointer',
            border: isPrimary ? '1px solid var(--primary-color, #ff6600)' : '1px solid rgba(255, 255, 255, 0.12)',
            background: isPrimary ? 'var(--primary-color, #ff6600)' : 'rgba(255, 255, 255, 0.05)',
            color: isPrimary ? '#fff' : 'var(--text-color, #e0e0e0)'
        });
        return btn;
    }

    const cancelBtn = makeButton('Cancel');
    const saveLaterBtn = makeButton('Save (Restart Later)');
    const saveRestartBtn = makeButton('Save & Restart', 'primary');
    footer.appendChild(cancelBtn);
    footer.appendChild(saveLaterBtn);
    footer.appendChild(saveRestartBtn);

    box.appendChild(header);
    box.appendChild(detectedEl);
    box.appendChild(listEl);
    box.appendChild(noteEl);
    box.appendChild(statusEl);
    box.appendChild(footer);
    overlay.appendChild(box);
    document.body.appendChild(overlay);

    const cardMap = new Map();
    const radioMap = new Map();

    function renderSelection() {
        HW_ACCEL_MODES.forEach((opt) => {
            const on = opt.id === selectedMode;
            const card = cardMap.get(opt.id);
            const radio = radioMap.get(opt.id);
            if (radio) radio.checked = on;
            if (card) {
                card.style.borderColor = on ? 'var(--primary-color, #ff6600)' : 'rgba(255, 255, 255, 0.1)';
                card.style.background = on ? 'rgba(255, 102, 0, 0.08)' : 'rgba(255, 255, 255, 0.03)';
            }
        });
    }

    HW_ACCEL_MODES.forEach((opt) => {
        const card = document.createElement('label');
        Object.assign(card.style, {
            display: 'flex', alignItems: 'flex-start', gap: '10px', padding: '10px 12px',
            borderRadius: '6px', border: '1px solid rgba(255, 255, 255, 0.1)',
            background: 'rgba(255, 255, 255, 0.03)', cursor: 'pointer'
        });
        const radio = document.createElement('input');
        radio.type = 'radio';
        radio.name = 'hw-accel-mode';
        radio.value = opt.id;
        Object.assign(radio.style, { marginTop: '3px', accentColor: 'var(--primary-color, #ff6600)' });
        radio.addEventListener('change', () => {
            selectedMode = opt.id;
            renderSelection();
        });

        const textWrap = document.createElement('div');
        const labelTitle = document.createElement('div');
        labelTitle.innerText = opt.title;
        Object.assign(labelTitle.style, { fontSize: '13px', fontWeight: '600', marginBottom: '2px' });
        const labelDesc = document.createElement('div');
        labelDesc.innerText = opt.description;
        Object.assign(labelDesc.style, { fontSize: '11.5px', color: 'rgba(255, 255, 255, 0.6)', lineHeight: '1.4' });
        textWrap.appendChild(labelTitle);
        textWrap.appendChild(labelDesc);

        card.appendChild(radio);
        card.appendChild(textWrap);
        listEl.appendChild(card);
        cardMap.set(opt.id, card);
        radioMap.set(opt.id, radio);
    });

    function closeModal() { overlay.style.display = 'none'; }

    async function openModal() {
        statusEl.style.display = 'none';
        const gpu = hwInstance?.getDetectedRenderer ? hwInstance.getDetectedRenderer() : 'Unknown GPU';
        detectedEl.innerText = `Detected graphics: ${gpu}`;
        try {
            const current = await hwIpcRenderer.invoke('hw-accel:get-settings');
            selectedMode = current?.mode || 'auto';
            activeMode = current?.activeMode || selectedMode;
            noteEl.innerText = selectedMode !== activeMode
                ? `Saved mode (${selectedMode}) differs from running mode (${activeMode}). Restart to apply.`
                : `Currently running: ${activeMode}. Changes take effect after restarting ffinflow.`;
        } catch {
            selectedMode = store.get('hardwareAccelerationMode', store.get('hardwareAcceleration', true) === false ? 'off' : 'auto');
            noteEl.innerText = 'Changes take effect after restarting ffinflow.';
        }
        renderSelection();
        overlay.style.display = 'flex';
    }

    async function save(restartNow) {
        statusEl.style.display = 'none';
        saveLaterBtn.disabled = true;
        saveRestartBtn.disabled = true;
        try {
            await hwIpcRenderer.invoke('hw-accel:set-mode', selectedMode, restartNow);
            if (!restartNow) closeModal();
        } catch (error) {
            statusEl.innerText = error instanceof Error ? error.message : 'Could not save hardware acceleration settings.';
            statusEl.style.display = 'block';
        } finally {
            saveLaterBtn.disabled = false;
            saveRestartBtn.disabled = false;
        }
    }

    cancelBtn.addEventListener('click', closeModal);
    saveLaterBtn.addEventListener('click', () => save(false));
    saveRestartBtn.addEventListener('click', () => save(true));
    overlay.addEventListener('click', (e) => { if (e.target === overlay) closeModal(); });
    document.addEventListener('keydown', (e) => {
        if (overlay.style.display === 'flex' && e.key === 'Escape') closeModal();
    });
    hwIpcRenderer.on('menu-open-hw-accel', openModal);
}

(HardwareAcceleration as any).initHardwareAccelerationUI = initHardwareAccelerationUI;
module.exports = HardwareAcceleration;
export {};
