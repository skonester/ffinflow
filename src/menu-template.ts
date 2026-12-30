const { app, shell, ipcMain } = require('electron');
const { randomUUID } = require('crypto');
const { getCurrentTheme } = require('./modules/themes');
const store = require('./modules/store');
const { setAsDefaultMediaPlayer } = require('./modules/fileAssociations');

const PROJECT_URL = 'https://github.com/skonester/ffinflow';

// Shows a themed in-app dialog (rendered in the window) instead of the native
// OS message box, so Help menu popups match the app's own dark UI.
function askRendererDialog(mainWindow, options) {
    return new Promise<{ response: number }>((resolve) => {
        // The id keeps an answer to one dialog from being taken as the answer to another.
        const id = randomUUID();
        const finish = (response) => {
            ipcMain.off('app-dialog-response', onResponse);
            mainWindow.off('closed', onClosed);
            resolve({ response });
        };
        const onResponse = (_event, result) => { if (result?.id === id) finish(result.response); };
        const onClosed = () => finish(-1);
        ipcMain.on('app-dialog-response', onResponse);
        mainWindow.once('closed', onClosed);
        mainWindow.webContents.send('show-app-dialog', { ...options, id });
    });
}

// Shown in the menu only. The page handles these keys (see shortcuts in renderer.ts), because it
// knows whether the user is typing; registering them here as well would run every action twice.
const shortcut = (accelerator) => ({ accelerator, registerAccelerator: false });

const createMenuTemplate = (mainWindow, checkForUpdates) => [
    {
        label: 'File',
        submenu: [
            {
                label: 'Open Files',
                accelerator: 'CmdOrCtrl+O',
                click: () => mainWindow.webContents.send('menu-open-files')
            },
            {
                label: 'Open Folder',
                accelerator: 'CmdOrCtrl+Shift+O',
                click: () => mainWindow.webContents.send('menu-open-folder')
            },
            {
                label: 'Clear Playlist',
                accelerator: 'CmdOrCtrl+Shift+C',
                click: () => mainWindow.webContents.send('menu-clear-playlist')
            },
            { type: 'separator' },
            {
                label: 'Convert Media...',
                accelerator: 'CmdOrCtrl+Shift+V',
                click: () => mainWindow.webContents.send('menu-convert-file')
            },
            {
                label: 'Download Media...',
                accelerator: 'CmdOrCtrl+Shift+D',
                click: () => mainWindow.webContents.send('menu-open-downloader')
            },
            { type: 'separator' },
            {
                label: 'Exit',
                accelerator: process.platform === 'darwin' ? 'Cmd+Q' : 'Alt+F4',
                click: () => app.quit()
            }
        ]
    },
    {
        label: 'View',
        submenu: [
            {
                label: 'Toggle Media Info',
                ...shortcut('I'),
                click: () => mainWindow.webContents.send('toggle-media-info')
            },
            { type: 'separator' },
            {
                label: 'Themes',
                submenu: [
                    {
                        label: 'Aurora Breeze',
                        type: 'radio',
                        checked: getCurrentTheme() === 'auroraBreeze',
                        click: () => mainWindow.webContents.send('change-theme', 'auroraBreeze')
                    },
                    {
                        label: 'Tokyo Night (Default)',
                        type: 'radio',
                        checked: getCurrentTheme() === 'tokyoNight',
                        click: () => mainWindow.webContents.send('change-theme', 'tokyoNight')
                    },
                    {
                        label: 'Catppuccin Mocha',
                        type: 'radio',
                        checked: getCurrentTheme() === 'catppuccinMocha',
                        click: () => mainWindow.webContents.send('change-theme', 'catppuccinMocha')
                    },
                    {
                        label: "Synthwave '84",
                        type: 'radio',
                        checked: getCurrentTheme() === 'synthwave84',
                        click: () => mainWindow.webContents.send('change-theme', 'synthwave84')
                    },
                    {
                        label: 'Nordic Frost',
                        type: 'radio',
                        checked: getCurrentTheme() === 'nordicFrost',
                        click: () => mainWindow.webContents.send('change-theme', 'nordicFrost')
                    },
                    {
                        label: 'Cyberpunk 2077',
                        type: 'radio',
                        checked: getCurrentTheme() === 'cyberpunk2077',
                        click: () => mainWindow.webContents.send('change-theme', 'cyberpunk2077')
                    },
                    {
                        label: 'Deep Abyss',
                        type: 'radio',
                        checked: getCurrentTheme() === 'deepAbyss',
                        click: () => mainWindow.webContents.send('change-theme', 'deepAbyss')
                    },
                    {
                        label: 'Rosé Pine',
                        type: 'radio',
                        checked: getCurrentTheme() === 'rosePine',
                        click: () => mainWindow.webContents.send('change-theme', 'rosePine')
                    },
                    {
                        label: 'Dracula',
                        type: 'radio',
                        checked: getCurrentTheme() === 'draculaVamp',
                        click: () => mainWindow.webContents.send('change-theme', 'draculaVamp')
                    },
                    {
                        label: 'Cosmos',
                        type: 'radio',
                        checked: getCurrentTheme() === 'cosmos',
                        click: () => mainWindow.webContents.send('change-theme', 'cosmos')
                    },
                    {
                        label: 'Neon Dreams',
                        type: 'radio',
                        checked: getCurrentTheme() === 'neonDreams',
                        click: () => mainWindow.webContents.send('change-theme', 'neonDreams')
                    },
                    {
                        label: 'Quantum Matrix',
                        type: 'radio',
                        checked: getCurrentTheme() === 'quantum',
                        click: () => mainWindow.webContents.send('change-theme', 'quantum')
                    },
                    {
                        label: 'Crystal Wave',
                        type: 'radio',
                        checked: getCurrentTheme() === 'crystalWave',
                        click: () => mainWindow.webContents.send('change-theme', 'crystalWave')
                    },
                    {
                        label: 'Emerald Forest',
                        type: 'radio',
                        checked: getCurrentTheme() === 'emeraldForest',
                        click: () => mainWindow.webContents.send('change-theme', 'emeraldForest')
                    },
                    {
                        label: 'Blood Moon',
                        type: 'radio',
                        checked: getCurrentTheme() === 'bloodMoon',
                        click: () => mainWindow.webContents.send('change-theme', 'bloodMoon')
                    },
                    {
                        label: 'Crimson Night',
                        type: 'radio',
                        checked: getCurrentTheme() === 'crimsonNight',
                        click: () => mainWindow.webContents.send('change-theme', 'crimsonNight')
                    },
                    {
                        label: 'Solar Flare',
                        type: 'radio',
                        checked: getCurrentTheme() === 'solarFlare',
                        click: () => mainWindow.webContents.send('change-theme', 'solarFlare')
                    },
                    {
                        label: 'Classic Orange',
                        type: 'radio',
                        checked: getCurrentTheme() === 'defaultOrange',
                        click: () => mainWindow.webContents.send('change-theme', 'defaultOrange')
                    }
                ]
            },
        ]
    },
    {
        label: 'Playback',
        submenu: [
            {
                label: 'Play/Pause',
                ...shortcut('Space'),
                click: () => mainWindow.webContents.send('menu-play-pause')
            },
            {
                label: 'Stop',
                accelerator: 'CmdOrCtrl+.',
                click: () => mainWindow.webContents.send('menu-stop')
            },
            { type: 'separator' },
            {
                label: 'Previous',
                ...shortcut('CmdOrCtrl+Left'),
                click: () => mainWindow.webContents.send('menu-previous')
            },
            {
                label: 'Next',
                ...shortcut('CmdOrCtrl+Right'),
                click: () => mainWindow.webContents.send('menu-next')
            },
            { type: 'separator' },
            {
                label: 'Rewind 10 Seconds',
                ...shortcut('Left'),
                click: () => mainWindow.webContents.send('menu-seek-relative', -10)
            },
            {
                label: 'Fast Forward 10 Seconds',
                ...shortcut('Right'),
                click: () => mainWindow.webContents.send('menu-seek-relative', 10)
            },
            { type: 'separator' },
            {
                label: 'Shuffle',
                ...shortcut('S'),
                click: () => mainWindow.webContents.send('menu-toggle-shuffle')
            },
            {
                label: 'Repeat',
                ...shortcut('L'),
                click: () => mainWindow.webContents.send('menu-toggle-repeat')
            },
            {
                label: 'Play Speed',
                submenu: [
                    {
                        label: '0.5x',
                        click: () => mainWindow.webContents.send('menu-set-playback-speed', 0.5)
                    },
                    {
                        label: '1.0x',
                        accelerator: 'CmdOrCtrl+0',
                        click: () => mainWindow.webContents.send('menu-set-playback-speed', 1)
                    },
                    {
                        label: '1.25x',
                        click: () => mainWindow.webContents.send('menu-set-playback-speed', 1.25)
                    },
                    {
                        label: '1.5x',
                        click: () => mainWindow.webContents.send('menu-set-playback-speed', 1.5)
                    },
                    {
                        label: '2.0x',
                        click: () => mainWindow.webContents.send('menu-set-playback-speed', 2)
                    }
                ]
            },
            { type: 'separator' },
            {
                label: 'Mute',
                ...shortcut('M'),
                click: () => mainWindow.webContents.send('menu-toggle-mute')
            },
            {
                label: 'Volume Up',
                ...shortcut('Up'),
                click: () => mainWindow.webContents.send('menu-volume-relative', 0.1)
            },
            {
                label: 'Volume Down',
                ...shortcut('Down'),
                click: () => mainWindow.webContents.send('menu-volume-relative', -0.1)
            },
            { type: 'separator' },
            {
                label: 'Toggle Fullscreen',
                ...shortcut('F'),
                click: () => mainWindow.webContents.send('menu-fullscreen')
            }
        ]
    },
    {
        label: 'Help',
        submenu: [
            {
                label: 'Remember Playback Position',
                type: 'checkbox',
                checked: store.get('rememberPlayback', true), // Default to true for existing users
                click: (menuItem) => {
                    store.set('rememberPlayback', menuItem.checked);
                    mainWindow.webContents.send('toggle-remember-playback', menuItem.checked);
                }
            },
            {
                label: 'Hardware Acceleration...',
                click: () => mainWindow.webContents.send('menu-open-hw-accel')
            },
            {
                label: 'Set as Default Player (Associate Media Files)',
                visible: process.platform === 'win32',
                click: async () => {
                    if (!await setAsDefaultMediaPlayer()) {
                        askRendererDialog(mainWindow, {
                            title: 'Default Media Player',
                            message: 'ffinflow could not be registered for media files.',
                            detail: 'Windows did not accept the change. You can still right-click a file, choose "Open with", and pick ffinflow.',
                            buttons: ['OK']
                        });
                        return;
                    }
                    shell.openExternal('ms-settings:defaultapps?registeredAppUser=ffinflow');
                    askRendererDialog(mainWindow, {
                        title: 'Default Media Player',
                        message: 'ffinflow is registered for all media formats!',
                        detail: 'Windows leaves the last step to you: in the Settings window that just opened, choose "Set default" at the top, or pick ffinflow for each file type.',
                        buttons: ['OK']
                    });
                }
            },
            {
                label: 'Keyboard Shortcuts',
                click: () => {
                    askRendererDialog(mainWindow, {
                        title: 'Keyboard Shortcuts',
                        message: [
                            'Space: Play/Pause', 'Left / Right: Back / forward 10 seconds', '0-9: Jump to 0%-90%',
                            'Up / Down: Volume', 'M: Mute', 'F: Fullscreen', 'S: Shuffle', 'L: Repeat',
                            'I: Media info', 'T: Show or hide the playlist', '[ and ]: Subtitle delay, \\: Reset it',
                            'Ctrl+Left / Ctrl+Right: Previous / next', 'Ctrl+.: Stop', 'Ctrl+0: Normal speed',
                            'Ctrl+O: Open files', 'Ctrl+Shift+O: Open folder', 'Ctrl+Shift+C: Clear playlist',
                            'Ctrl+Shift+V: Convert media', 'Ctrl+Shift+D: Download media'
                        ].join('\n'),
                        buttons: ['OK']
                    });
                }
            },
            {
                label: 'Check for Updates',
                click: async () => {
                    try {
                        await checkForUpdates();
                    } catch (error) {
                        console.error('Error checking for updates:', error);
                        const result = await askRendererDialog(mainWindow, {
                            title: 'Unable to Check for Updates',
                            message: 'ffinflow could not check for updates automatically.',
                            detail: `You can check releases manually at:\n${PROJECT_URL}`,
                            buttons: ['Open GitHub', 'OK'],
                            defaultId: 0,
                            cancelId: 1
                        });

                        if (result.response === 0) {
                            shell.openExternal(PROJECT_URL);
                        }
                    }
                }
            },
            {
                label: 'About',
                click: async () => {
                    const result = await askRendererDialog(mainWindow, {
                        title: 'About ffinflow',
                        message: 'ffinflow',
                        detail: `Version ${app.getVersion()}\nFFmpeg-powered video and audio player\n\nCreated by Skonester\n${PROJECT_URL}`,
                        buttons: ['Visit GitHub', 'OK'],
                        defaultId: 1,
                        cancelId: 1
                    });

                    if (result.response === 0) {
                        shell.openExternal(PROJECT_URL);
                    }
                }
            },
            ...(!app.isPackaged ? [{
                label: 'Toggle Developer Tools',
                accelerator: process.platform === 'darwin' ? 'Cmd+Alt+I' : 'Ctrl+Shift+I',
                click: () => mainWindow.webContents.toggleDevTools()
            }] : [])
        ]
    }
];

module.exports = createMenuTemplate;
export {};
