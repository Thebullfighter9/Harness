[CmdletBinding()]
param(
    [switch] $Renderer,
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

function Assert-NpmScript {
    param(
        [Parameter(Mandatory = $true)] $Package,
        [Parameter(Mandatory = $true)][string] $Name
    )

    if ($Package.scripts.PSObject.Properties.Name -notcontains $Name) {
        throw "Required npm script is missing from package.json: $Name"
    }
}

$repositoryRoot = Get-RepositoryRoot
$resolvedToolsRoot = Resolve-ToolsRoot -RepositoryRoot $repositoryRoot -ConfiguredToolsRoot $ToolsRoot
$nodeHome = Join-Path $resolvedToolsRoot 'node-v24.19.0-win-x64'
$cargoHome = Join-Path $resolvedToolsRoot 'cargo'
$rustupHome = Join-Path $resolvedToolsRoot 'rustup'
$npmPath = Join-Path $nodeHome 'npm.cmd'
$previousPath = [Environment]::GetEnvironmentVariable('PATH', 'Process')
$previousCargoHome = [Environment]::GetEnvironmentVariable('CARGO_HOME', 'Process')
$previousRustupHome = [Environment]::GetEnvironmentVariable('RUSTUP_HOME', 'Process')
$exitCode = 0

try {
    if (-not (Test-Path -LiteralPath $npmPath -PathType Leaf)) {
        throw "Verified project-local npm launcher is missing: $npmPath"
    }
    if (-not (Test-Path -LiteralPath (Join-Path $repositoryRoot 'node_modules\electron\dist\electron.exe') -PathType Leaf)) {
        throw 'Electron is not prepared. Run scripts\setup.ps1 first.'
    }

    $package = Get-Content -LiteralPath (Join-Path $repositoryRoot 'package.json') -Raw | ConvertFrom-Json
    Assert-NpmScript -Package $package -Name 'start'
    Assert-NpmScript -Package $package -Name 'build:preload'
    Assert-NpmScript -Package $package -Name 'build:renderer'

    $env:CARGO_HOME = $cargoHome
    $env:RUSTUP_HOME = $rustupHome
    Add-ProcessPathEntry -Path (Join-Path $cargoHome 'bin')
    Add-ProcessPathEntry -Path $nodeHome

    Push-Location -LiteralPath $repositoryRoot
    try {
        if ($Renderer) {
            Write-Host 'The custom renderer is now integrated. The -Renderer switch is retained as a compatibility alias; npm start performs a fresh local renderer build.'
        }

        Write-Host 'Starting RBX Control Desktop with the built local renderer. Press Ctrl+C or close the app to stop.'
        & $npmPath 'run' 'start'
        $exitCode = $LASTEXITCODE
        if ($exitCode -ne 0) {
            [Console]::Error.WriteLine("RBX Control Desktop exited with code $exitCode.")
        }
    }
    finally {
        Pop-Location
    }
}
catch {
    [Console]::Error.WriteLine("Development startup failed: $($_.Exception.Message)")
    $exitCode = 1
}
finally {
    [Environment]::SetEnvironmentVariable('PATH', $previousPath, 'Process')
    [Environment]::SetEnvironmentVariable('CARGO_HOME', $previousCargoHome, 'Process')
    [Environment]::SetEnvironmentVariable('RUSTUP_HOME', $previousRustupHome, 'Process')
}

exit $exitCode
