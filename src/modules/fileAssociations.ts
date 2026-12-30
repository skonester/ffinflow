import { app } from "electron";
import { execFile } from "child_process";
import { existsSync } from "fs";
import path from "path";
import { AUDIO_EXTENSIONS, VIDEO_EXTENSIONS } from "../media/extensions";

export function getTargetExecutablePath(): string {
    if (app.isPackaged) return app.getPath("exe");
    const localBuilt = path.join(__dirname, "../../dist/win-unpacked/ffinflow.exe");
    return existsSync(localBuilt) ? localBuilt : process.execPath;
}

const quote = (value: string) => `'${value.replace(/'/g, "''")}'`;

/**
 * Registers ffinflow as a player for its file types. The choice of the default app stays with the
 * user in Windows Settings: Windows protects that setting, and forcing it looks like malware.
 * @param root replaced in tests, so they do not touch the real associations.
 */
export function buildAssociationScript(exePath: string, root = "HKCU:\\Software"): string {
    return `
$ErrorActionPreference = 'Stop'
$root = ${quote(root)}
$exePath = ${quote(exePath)}
$classes = "$root\\Classes"
$capabilities = "$root\\ffinflow\\Capabilities"
$application = "$classes\\Applications\\${path.win32.basename(exePath).replace(/[`"$]/g, "`$&")}"
$command = '"' + $exePath + '" "%1"'
$icon = '"' + $exePath + '",0'

# New-Item -Force would empty a key that exists, including what other programs stored in it.
function Set-Value($key, $name, $value) {
    if (-not (Test-Path -LiteralPath $key)) { New-Item -Path $key -Force | Out-Null }
    Set-ItemProperty -LiteralPath $key -Name $name -Value $value
}

foreach ($kind in 'Video', 'Audio') {
    Set-Value "$classes\\ffinflow.$kind" '(Default)' "ffinflow $kind File"
    Set-Value "$classes\\ffinflow.$kind\\DefaultIcon" '(Default)' $icon
    Set-Value "$classes\\ffinflow.$kind\\shell\\open\\command" '(Default)' $command
}
Set-Value "$application\\shell\\open\\command" '(Default)' $command
Set-Value $capabilities 'ApplicationName' 'ffinflow'
Set-Value $capabilities 'ApplicationDescription' 'ffinflow video and audio player'
Set-Value $capabilities 'ApplicationIcon' $icon

$types = @{ 'ffinflow.Video' = @(${VIDEO_EXTENSIONS.map(quote).join(", ")}); 'ffinflow.Audio' = @(${AUDIO_EXTENSIONS.map(quote).join(", ")}) }
foreach ($progId in $types.Keys) {
    foreach ($ext in $types[$progId]) {
        Set-Value "$application\\SupportedTypes" $ext ''
        Set-Value "$capabilities\\FileAssociations" $ext $progId
        Set-Value "$classes\\$ext" '(Default)' $progId
        Set-Value "$classes\\$ext\\OpenWithProgids" $progId ''
    }
}
Set-Value "$root\\RegisteredApplications" 'ffinflow' 'Software\\ffinflow\\Capabilities'

# Only tells Explorer to refresh its icons, so a failure here is not a failed registration.
try {
    Add-Type -Namespace ffinflow -Name Shell -MemberDefinition '[DllImport("shell32.dll")] public static extern void SHChangeNotify(int e, int f, IntPtr a, IntPtr b);'
    [ffinflow.Shell]::SHChangeNotify(0x08000000, 0, [IntPtr]::Zero, [IntPtr]::Zero)
} catch {}
exit 0
`;
}

export function runAssociationScript(script: string): Promise<boolean> {
    return new Promise((resolve) => {
        const encoded = Buffer.from(script, "utf16le").toString("base64");
        execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded], { windowsHide: true }, (error) => {
            if (error) console.error("Failed to set file associations:", error);
            resolve(!error);
        });
    });
}

export function setAsDefaultMediaPlayer(): Promise<boolean> {
    if (process.platform !== "win32") return Promise.resolve(false);
    return runAssociationScript(buildAssociationScript(getTargetExecutablePath()));
}
