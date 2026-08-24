[CmdletBinding()]
param(
    [string] $ToolsRoot = [Environment]::GetEnvironmentVariable('RBX_CONTROL_TOOLS_ROOT', 'Process')
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib\workspace-paths.ps1')

function Get-RepositoryRoot {
    $candidate = Join-Path -Path $PSScriptRoot -ChildPath '..'
    $resolved = (Resolve-Path -LiteralPath $candidate -ErrorAction Stop).Path
    if (-not (Test-Path -LiteralPath (Join-Path $resolved 'package.json') -PathType Leaf)) {
        throw "Repository root does not contain package.json: $resolved"
    }
    if (-not (Test-Path -LiteralPath (Join-Path $resolved 'Cargo.toml') -PathType Leaf)) {
        throw "Repository root does not contain Cargo.toml: $resolved"
    }
    return $resolved
}

function Resolve-ToolsRoot {
    param(
        [Parameter(Mandatory = $true)][string] $RepositoryRoot,
        [string] $ConfiguredToolsRoot
    )

    if (-not [string]::IsNullOrWhiteSpace($ConfiguredToolsRoot)) {
        return Resolve-RbxControlAbsoluteLocalPath -Path $ConfiguredToolsRoot -DisplayName 'The tools-root override'
    }

    $configuredWorkspaceRoot = [Environment]::GetEnvironmentVariable('RBX_CONTROL_WORKSPACE_ROOT', 'Process')
    if ([string]::IsNullOrWhiteSpace($configuredWorkspaceRoot)) {
        $workspaceRoot = Split-Path -Parent $RepositoryRoot
    }
    else {
        $workspaceRoot = Resolve-RbxControlAbsoluteLocalPath -Path $configuredWorkspaceRoot -DisplayName 'RBX_CONTROL_WORKSPACE_ROOT'
    }
    return [IO.Path]::GetFullPath((Join-Path $workspaceRoot 'Tools'))
}

function Add-ProcessPathEntry {
    param([Parameter(Mandatory = $true)][string] $Path)

    if (-not (Test-Path -LiteralPath $Path -PathType Container)) {
        throw "Required tool directory is missing: $Path"
    }
    $separator = [string][IO.Path]::PathSeparator
    $entries = @($env:PATH -split [Regex]::Escape($separator))
    if ($entries -notcontains $Path) {
        $env:PATH = $Path + $separator + $env:PATH
    }
}

function Assert-NpmScripts {
    param(
        [Parameter(Mandatory = $true)] $Package,
        [Parameter(Mandatory = $true)][string[]] $Names
    )

    $available = @($Package.scripts.PSObject.Properties.Name)
    foreach ($name in $Names) {
        if ($available -notcontains $name) {
            throw "Required npm script is missing from package.json: $name"
        }
    }
}

function Invoke-CheckedCommand {
    param(
        [Parameter(Mandatory = $true)][string] $FilePath,
        [Parameter(Mandatory = $true)][string[]] $Arguments,
        [Parameter(Mandatory = $true)][string] $Description
    )

    Write-Host "==> $Description"
    & $FilePath @Arguments
    $nativeExitCode = $LASTEXITCODE
    if ($nativeExitCode -ne 0) {
        throw "$Description failed with exit code $nativeExitCode."
    }
}

function Assert-RustImportLibraryTool {
    param(
        [Parameter(Mandatory = $true)][string] $RustcPath,
        [Parameter(Mandatory = $true)][string] $DllToolPath
    )

    $versionOutput = @(& $RustcPath '-vV' 2>&1)
    if ($LASTEXITCODE -ne 0) {
        throw "rustc -vV failed: $($versionOutput -join ' ')"
    }
    $hostLine = $versionOutput | Where-Object { $_ -match '^host:\s+' } | Select-Object -First 1
    if ($null -eq $hostLine) {
        throw 'rustc -vV did not report a host triple.'
    }
    $hostTriple = ([string]$hostLine -replace '^host:\s+', '').Trim()
    if ($hostTriple -notlike '*-windows-gnu') {
        return
    }

    if (-not (Test-Path -LiteralPath $DllToolPath -PathType Leaf)) {
        throw "Rust GNU import-library tool is missing: $DllToolPath"
    }
}

$repositoryRoot = Get-RepositoryRoot
$resolvedToolsRoot = Resolve-ToolsRoot -RepositoryRoot $repositoryRoot -ConfiguredToolsRoot $ToolsRoot
$nodeHome = Join-Path $resolvedToolsRoot 'node-v24.19.0-win-x64'
$cargoHome = Join-Path $resolvedToolsRoot 'cargo'
$rustupHome = Join-Path $resolvedToolsRoot 'rustup'
$npmPath = Join-Path $nodeHome 'npm.cmd'
$cargoPath = Join-Path $cargoHome 'bin\cargo.exe'
$rustcPath = Join-Path $cargoHome 'bin\rustc.exe'
$llvmDlltoolPath = Join-Path $resolvedToolsRoot 'llvm-dlltool-22.1.8\bin\llvm-dlltool.exe'
$previousPath = [Environment]::GetEnvironmentVariable('PATH', 'Process')
$previousCargoHome = [Environment]::GetEnvironmentVariable('CARGO_HOME', 'Process')
$previousRustupHome = [Environment]::GetEnvironmentVariable('RUSTUP_HOME', 'Process')
$previousGnuRustFlags = [Environment]::GetEnvironmentVariable('CARGO_TARGET_X86_64_PC_WINDOWS_GNU_RUSTFLAGS', 'Process')
$exitCode = 0

try {
    foreach ($requiredTool in @($npmPath, $cargoPath, $rustcPath, $llvmDlltoolPath)) {
        if (-not (Test-Path -LiteralPath $requiredTool -PathType Leaf)) {
            throw "Required project-local tool is missing: $requiredTool"
        }
    }

    $requiredScripts = @(
        'format:check',
        'lint',
        'typecheck',
        'test:branding',
        'test:upstream',
        'test:renderer',
        'build:host',
        'build:renderer',
        'test:electron',
        'test:ui',
        'smoke:host-protocol'
    )
    $package = Get-Content -LiteralPath (Join-Path $repositoryRoot 'package.json') -Raw | ConvertFrom-Json
    Assert-NpmScripts -Package $package -Names $requiredScripts

    $env:CARGO_HOME = $cargoHome
    $env:RUSTUP_HOME = $rustupHome
    $env:CARGO_TARGET_X86_64_PC_WINDOWS_GNU_RUSTFLAGS = "-C dlltool=$llvmDlltoolPath"
    Add-ProcessPathEntry -Path (Join-Path $cargoHome 'bin')
    Add-ProcessPathEntry -Path $nodeHome

    Push-Location -LiteralPath $repositoryRoot
    try {
        Invoke-CheckedCommand -FilePath $npmPath -Arguments @('run', 'format:check') -Description 'Check JavaScript, TypeScript, JSON, and CSS formatting'
        Invoke-CheckedCommand -FilePath $npmPath -Arguments @('run', 'lint') -Description 'Lint JavaScript and TypeScript'
        Invoke-CheckedCommand -FilePath $npmPath -Arguments @('run', 'typecheck') -Description 'Type-check the renderer'
        Invoke-CheckedCommand -FilePath $npmPath -Arguments @('run', 'test:branding') -Description 'Reject active inherited product identity'
        Invoke-CheckedCommand -FilePath $npmPath -Arguments @('run', 'test:upstream') -Description 'Run upstream Electron main-process tests'
        Invoke-CheckedCommand -FilePath $npmPath -Arguments @('run', 'test:renderer') -Description 'Run renderer tests'
        Invoke-CheckedCommand -FilePath $npmPath -Arguments @('run', 'build:renderer') -Description 'Build the renderer'
        Invoke-CheckedCommand -FilePath $npmPath -Arguments @('run', 'test:electron') -Description 'Run Electron-specific tests'
        Invoke-CheckedCommand -FilePath $npmPath -Arguments @('run', 'test:ui') -Description 'Run responsive Electron UI and screenshot checks'

        Invoke-CheckedCommand -FilePath $cargoPath -Arguments @('fmt', '--all', '--', '--check') -Description 'Check Rust formatting'
        Invoke-CheckedCommand -FilePath $cargoPath -Arguments @('check', '--workspace', '--all-targets', '--all-features') -Description 'Check all Rust targets'
        Invoke-CheckedCommand -FilePath $cargoPath -Arguments @('clippy', '--workspace', '--all-targets', '--all-features', '--', '-D', 'warnings') -Description 'Lint all Rust targets'
        Assert-RustImportLibraryTool -RustcPath $rustcPath -DllToolPath $llvmDlltoolPath
        Invoke-CheckedCommand -FilePath $cargoPath -Arguments @('test', '--workspace', '--all-features') -Description 'Run all Rust tests'
        Invoke-CheckedCommand -FilePath $cargoPath -Arguments @('build', '--workspace', '--release', '--all-features') -Description 'Build optimized Rust binaries'
        Invoke-CheckedCommand -FilePath $npmPath -Arguments @('run', 'build:host') -Description 'Verify the npm host build entrypoint'
        Invoke-CheckedCommand -FilePath $npmPath -Arguments @('run', 'smoke:host-protocol') -Description 'Run the real Host Protocol v1 supervisor smoke'
    }
    finally {
        Pop-Location
    }
}
catch {
    [Console]::Error.WriteLine("Validation failed: $($_.Exception.Message)")
    $exitCode = 1
}
finally {
    [Environment]::SetEnvironmentVariable('PATH', $previousPath, 'Process')
    [Environment]::SetEnvironmentVariable('CARGO_HOME', $previousCargoHome, 'Process')
    [Environment]::SetEnvironmentVariable('RUSTUP_HOME', $previousRustupHome, 'Process')
    [Environment]::SetEnvironmentVariable('CARGO_TARGET_X86_64_PC_WINDOWS_GNU_RUSTFLAGS', $previousGnuRustFlags, 'Process')
}

exit $exitCode
