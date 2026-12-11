$ErrorActionPreference = "Stop"

$arch = if ($env:PROCESSOR_ARCHITECTURE) { $env:PROCESSOR_ARCHITECTURE } else { [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture }
Write-Host "Zorvex Installer (Windows / $arch)" -ForegroundColor Cyan
Write-Host ""

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Host "Error: Node.js 18+ is required but was not found." -ForegroundColor Red
    Write-Host "Install Node.js LTS via winget: winget install OpenJS.NodeJS.LTS"
    Write-Host "Or download from: https://nodejs.org/"
    exit 1
}

$nodeVersion = (& node -v).Trim()
$nodeMajor = [int]($nodeVersion.TrimStart('v').Split('.')[0])
if ($nodeMajor -lt 18) {
    Write-Host "Error: Node.js 18+ is required (found $nodeVersion)." -ForegroundColor Red
    exit 1
}

if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
    Write-Host "Error: npm was not found in PATH." -ForegroundColor Red
    exit 1
}

Write-Host "Installing @cmk001/zorvex globally via npm..."
& npm install -g @cmk001/zorvex
if ($LASTEXITCODE -ne 0) {
    Write-Host "Installation failed (exit code $LASTEXITCODE)." -ForegroundColor Red
    exit $LASTEXITCODE
}

Write-Host ""
Write-Host "Zorvex installed successfully!" -ForegroundColor Green
Write-Host ""
Write-Host "Next steps:"
Write-Host "  1. cd C:\path\to\your\project"
Write-Host "  2. Run 'zorvex' to launch the TUI and paste your API key (OpenRouter, Anthropic, OpenAI, Gemini, or Custom)"
Write-Host "  3. Or run anytime without installing: npx @cmk001/zorvex"
Write-Host ""
