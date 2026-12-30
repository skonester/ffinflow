const formatTime = (seconds) => {
    if (!Number.isFinite(seconds) || seconds <= 0) return '00:00';

    const hours = Math.floor(seconds / 3600);
    const mins = Math.floor((seconds % 3600) / 60);
    const secs = Math.floor(seconds % 60);

    if (hours > 0) {
        return `${hours}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
    } else {
        return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
    }
};

const debounce = (func, wait) => {
    let timeout;
    return function executedFunction(...args) {
        clearTimeout(timeout);
        timeout = setTimeout(() => func(...args), wait);
    };
};

const escapeHtml = (value) => String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

/** Fields the user types in. Sliders and checkboxes are inputs too, but shortcuts keep working on them. */
const isEditableTarget = (target) => {
    if (!target || !target.tagName) return false;
    if (target.isContentEditable || ['TEXTAREA', 'SELECT'].includes(target.tagName)) return true;
    return target.tagName === 'INPUT' && !['range', 'checkbox', 'radio', 'button'].includes(target.type);
};

const MODAL_IDS = ['app-dialog-overlay', 'convert-dialog-overlay', 'downloader-overlay', 'hw-accel-overlay'];
const isModalOpen = () => MODAL_IDS.some((id) => document.getElementById(id)?.style.display === 'flex');

module.exports = {
    formatTime,
    debounce,
    escapeHtml,
    isEditableTarget,
    isModalOpen
};
export {};
