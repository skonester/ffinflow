const { MEDIA_EXTENSIONS } = require('../media/extensions');

const INACTIVITY_TIMEOUT = 3000; // 3 seconds
const MINIMUM_POSITION = 30; // Only store position if user watched more than 30 seconds
const MIN_WINDOW_WIDTH = 800; // Same as the BrowserWindow limits in main.ts
const DOUBLE_CLICK_DELAY = 300; // milliseconds

module.exports = {
    INACTIVITY_TIMEOUT,
    MINIMUM_POSITION,
    MIN_WINDOW_WIDTH,
    DOUBLE_CLICK_DELAY,
    supportedFormats: MEDIA_EXTENSIONS,
};
export {};
