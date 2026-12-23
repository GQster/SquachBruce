# Host unit tests (Windows/MinGW variant of run.sh): detector engine, radio
# memory gates, serial JSON helpers. No PlatformIO, no hardware.
param(
    [string]$CXX = "g++",
    [string]$Sanitize = ""   # ASan/UBSan are unreliable under MinGW; default off
)
# Continue: g++ warnings go to stderr and PowerShell would otherwise turn them
# into terminating NativeCommandError. Failures are checked via $LASTEXITCODE.
$ErrorActionPreference = "Continue"
$root = (Resolve-Path "$PSScriptRoot\..\..").Path
$tmp = Join-Path $env:TEMP "bruce_host_$PID"
New-Item -ItemType Directory -Path $tmp -Force | Out-Null
try {
    $common = @("-std=c++17", "-g", "-O1", "-Wall", "-Wextra")
    if ($Sanitize) { $common += $Sanitize.Split(" ") }

    "== detector engine =="
    & $CXX @common -D_GNU_SOURCE -I "$PSScriptRoot\stubs" `
        -I "$root\src\modules\detector" `
        "$PSScriptRoot\test_detector.cpp" `
        "$root\src\modules\detector\signatures.cpp" `
        "$root\src\modules\detector\remote_id.cpp" `
        -o "$tmp\test_detector.exe"
    if ($LASTEXITCODE -ne 0) { throw "detector compile failed" }
    & "$tmp\test_detector.exe"
    if ($LASTEXITCODE -ne 0) { throw "detector tests failed" }

    "== radio memory gates =="
    & $CXX @common -DBRUCE_NO_SDR_JAMMER=1 -I "$PSScriptRoot\stubs" -I "$root\src" `
        "$PSScriptRoot\test_radio_mem.cpp" -o "$tmp\test_radio_mem.exe"
    if ($LASTEXITCODE -ne 0) { throw "radio_mem compile failed" }
    & "$tmp\test_radio_mem.exe"
    if ($LASTEXITCODE -ne 0) { throw "radio_mem tests failed" }

    "== serial JSON helpers =="
    & $CXX @common -I "$PSScriptRoot\stubs" -I "$root\src\core" `
        "$PSScriptRoot\test_serial_json.cpp" "$root\src\core\serial_json.cpp" `
        -o "$tmp\test_serial_json.exe"
    if ($LASTEXITCODE -ne 0) { throw "serial_json compile failed" }
    & "$tmp\test_serial_json.exe"
    if ($LASTEXITCODE -ne 0) { throw "serial_json tests failed" }
} finally {
    Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
}
