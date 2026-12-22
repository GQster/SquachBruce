# Host unit tests for the detector module, Windows/MinGW variant of run.sh.
# Compiles the REAL signatures.cpp + remote_id.cpp and #includes the REAL
# detector.cpp against stub headers in stubs/ (same layout as run.sh uses).
# MinGW has no strcasestr; test_detector.cpp already defines one when the
# host lacks it, so we pass -DNO_STRCASESTR and let the suite provide it.
param(
    [string]$CXX = "g++",
    [string]$Sanitize = ""   # ASan/UBSan are unreliable under MinGW; default off
)
$ErrorActionPreference = "Stop"
$root = (Resolve-Path "$PSScriptRoot\..\..").Path
$bin = Join-Path $env:TEMP "test_detector_$PID.exe"

& $CXX -std=c++17 -g -O1 -Wall -Wextra `
    -I "$PSScriptRoot\stubs" `
    -I "$root\src\modules\detector" `
    "$PSScriptRoot\test_detector.cpp" `
    "$root\src\modules\detector\signatures.cpp" `
    "$root\src\modules\detector\remote_id.cpp" `
    -o $bin
if ($LASTEXITCODE -ne 0) { throw "compile failed" }
& $bin
$code = $LASTEXITCODE
Remove-Item $bin -Force -ErrorAction SilentlyContinue
exit $code
