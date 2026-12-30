// copyFFmpeg.js
const fs = require('fs');
const path = require('path');
const ffmpegPath = require('ffmpeg-static');
const ffprobePath = require('ffprobe-static').path;

const ffmpegBinaryDir = path.join(__dirname, 'ffmpeg-binaries');

// Create the directory if it doesn't exist
if (!fs.existsSync(ffmpegBinaryDir)) {
    fs.mkdirSync(ffmpegBinaryDir, { recursive: true });
}

const ffmpegExt = process.platform === 'win32' ? '.exe' : '';
const ffmpegDest = path.join(ffmpegBinaryDir, `ffmpeg${ffmpegExt}`);
if (!fs.existsSync(ffmpegDest)) {
    fs.copyFileSync(ffmpegPath, ffmpegDest);
    console.warn('WARNING: copied the ffmpeg-static build. It is older and lacks some encoders (such as libsvtav1).');
    console.warn('         Releases ship a full GPL build; put that ffmpeg and ffprobe in ffmpeg-binaries/ to match them.');
}

const ffprobeExt = process.platform === 'win32' ? '.exe' : '';
const ffprobeDest = path.join(ffmpegBinaryDir, `ffprobe${ffprobeExt}`);
if (!fs.existsSync(ffprobeDest)) {
    fs.copyFileSync(ffprobePath, ffprobeDest);
}

console.log('FFmpeg binaries copied successfully to:', ffmpegBinaryDir);