param(
    [ValidateSet('patch', 'minor', 'major', 'none')]
    [string]$Bump = 'patch',
    [switch]$Prebuild,
    [switch]$Push,
    [switch]$SkipTests
)

$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path -Parent $PSScriptRoot
Push-Location $RepoRoot

try {
    # 1. Compute and sync version across app.json, package.json, and android/app/build.gradle
    $versionInfoJson = node -e @'
const fs = require('fs');
const bump = process.argv[1];
const appPath = 'app.json';
const pkgPath = 'package.json';
const app = JSON.parse(fs.readFileSync(appPath, 'utf8'));
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));

const currentVersion = String(app.expo?.version || '2.0.0');
const parts = currentVersion.split('.').map((n) => parseInt(n, 10) || 0);
while (parts.length < 3) parts.push(0);
let [major, minor, patch] = parts;

let versionCode = Number(app.expo?.android?.versionCode || 1);
if (bump === 'major') {
  major += 1; minor = 0; patch = 0; versionCode += 1;
} else if (bump === 'minor') {
  minor += 1; patch = 0; versionCode += 1;
} else if (bump === 'patch') {
  patch += 1; versionCode += 1;
}

const nextVersion = [major, minor, patch].join('.');
app.expo = app.expo || {};
app.expo.version = nextVersion;
app.expo.android = app.expo.android || {};
app.expo.android.versionCode = versionCode;
pkg.version = nextVersion;

if (bump !== 'none') {
  fs.writeFileSync(appPath, JSON.stringify(app, null, 2) + '\n', 'utf8');
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8');
}

console.log(JSON.stringify({ version: nextVersion, versionCode }));
'@ $Bump

    if ($LASTEXITCODE -ne 0) {
        throw "Failed to update version metadata in app.json / package.json."
    }

    $versionMeta = $versionInfoJson | ConvertFrom-Json
    $NewVersion = [string]$versionMeta.version
    $NewVersionCode = [int]$versionMeta.versionCode
    Write-Host "Target Release Version: v$NewVersion (versionCode: $NewVersionCode)"

    if ($Prebuild) {
        Write-Host "Running npx expo prebuild --platform android..."
        npx expo prebuild --platform android
        if ($LASTEXITCODE -ne 0) {
            throw "npx expo prebuild failed."
        }
    }

    $buildGradlePath = Join-Path $RepoRoot "android\app\build.gradle"
    if (Test-Path $buildGradlePath) {
        $gradleContent = Get-Content $buildGradlePath -Raw -Encoding UTF8
        $gradleContent = [regex]::Replace($gradleContent, 'versionCode\s+\d+', "versionCode $NewVersionCode")
        $gradleContent = [regex]::Replace($gradleContent, 'versionName\s+"[^"]+"', "versionName `"$NewVersion`"")
        [System.IO.File]::WriteAllText($buildGradlePath, $gradleContent, (New-Object System.Text.UTF8Encoding($false)))
        Write-Host "Synced android/app/build.gradle -> versionCode=$NewVersionCode, versionName=`"$NewVersion`""
    }

    # 2. Pre-flight verification
    if (-not $SkipTests) {
        Write-Host "Running TypeScript typecheck and unit tests..."
        npx tsc --noEmit
        if ($LASTEXITCODE -ne 0) { throw "TypeScript check failed." }
        npm test
        if ($LASTEXITCODE -ne 0) { throw "Vitest unit tests failed." }
    }

    # 3. Load .env variables into current process without logging secrets
    $envPath = Join-Path $RepoRoot ".env"
    if (Test-Path $envPath) {
        Get-Content $envPath | ForEach-Object {
            $line = $_.Trim()
            if ($line -and -not $line.StartsWith('#') -and $line.Contains('=')) {
                $kv = $line -split '=', 2
                [Environment]::SetEnvironmentVariable($kv[0].Trim(), $kv[1].Trim().Trim('"').Trim("'"), 'Process')
            }
        }
    }

    # 4. Configure Android SDK & JBR paths if unset
    if (-not $env:ANDROID_HOME) {
        $env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
    }
    if (-not $env:JAVA_HOME) {
        $env:JAVA_HOME = "C:\Program Files\Android\Android Studio\jbr"
    }

    # 5. Build Release APK
    Push-Location (Join-Path $RepoRoot "android")
    try {
        .\gradlew.bat assembleRelease
        if ($LASTEXITCODE -ne 0) {
            throw "Gradle assembleRelease failed with exit code $LASTEXITCODE."
        }
    } finally {
        Pop-Location
    }

    # 6. Copy versioned APK artifact
    $releaseDir = Join-Path $RepoRoot "android\app\build\outputs\apk\release"
    $baseApk = Join-Path $releaseDir "app-release.apk"
    $versionedApkName = "GeoVoice-v$NewVersion-b$NewVersionCode.apk"
    $versionedApkPath = Join-Path $releaseDir $versionedApkName

    if (-not (Test-Path $baseApk)) {
        throw "Expected APK not found at $baseApk"
    }

    Copy-Item -Path $baseApk -Destination $versionedApkPath -Force
    $apkItem = Get-Item $versionedApkPath
    Write-Host "APK Built Successfully:"
    Write-Host "  Versioned APK : $($apkItem.FullName)"
    Write-Host "  Standard APK  : $baseApk"
    Write-Host "  Size (bytes)  : $($apkItem.Length)"

    # 7. Optional ADB push/check
    if ($Push) {
        $adbExe = Join-Path $env:ANDROID_HOME "platform-tools\adb.exe"
        if (Test-Path $adbExe) {
            $devices = & $adbExe devices | Select-String "device$"
            if ($devices) {
                & $adbExe push $versionedApkPath "/sdcard/Download/$versionedApkName"
            } else {
                Write-Host "ADB: No attached device found; skipped push."
            }
        }
    }
} finally {
    Pop-Location
}
