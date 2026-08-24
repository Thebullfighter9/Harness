[CmdletBinding()]
param(
    [switch] $Json,
    [string] $LockPath,
    [string] $ToolsRoot = [Environment]::GetEnvironmentVariable('RBX_CONTROL_TOOLS_ROOT', 'Process'),
    [ValidateRange(1, 60000)][int] $ProbeTimeoutMilliseconds = 10000,
    [Parameter(DontShow = $true)][switch] $TestOnlyForceRokitTimeout
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib\workspace-paths.ps1')

$probeContracts = [ordered]@{
    'rokit' = [PSCustomObject]@{ Required = $true; Version = '1.2.0'; Arguments = @('--version'); OutputContains = 'rokit 1.2.0' }
    'rojo' = [PSCustomObject]@{ Required = $true; Version = '7.7.0'; Arguments = @('--version'); OutputContains = 'Rojo 7.7.0' }
    'wally' = [PSCustomObject]@{ Required = $true; Version = '0.3.2'; Arguments = @('--version'); OutputContains = 'wally 0.3.2' }
    'selene' = [PSCustomObject]@{ Required = $true; Version = '0.31.0'; Arguments = @('--version'); OutputContains = 'selene 0.31.0' }
    'stylua' = [PSCustomObject]@{ Required = $true; Version = '2.5.2'; Arguments = @('--version'); OutputContains = 'stylua 2.5.2' }
    'luau' = [PSCustomObject]@{ Required = $true; Version = '0.735'; Arguments = @('--help'); OutputContains = 'Usage:' }
    'luau-analyze' = [PSCustomObject]@{ Required = $true; Version = '0.735'; Arguments = @('--help'); OutputContains = 'Usage:' }
    'luau-ast' = [PSCustomObject]@{ Required = $false; Version = '0.735'; Arguments = @('--help'); OutputContains = 'Usage:' }
    'luau-compile' = [PSCustomObject]@{ Required = $false; Version = '0.735'; Arguments = @('--help'); OutputContains = 'Usage:' }
}

function Get-RepositoryRoot {
    $candidate = Join-Path -Path $PSScriptRoot -ChildPath '..'
    $resolved = (Resolve-Path -LiteralPath $candidate -ErrorAction Stop).Path
    if (-not (Test-Path -LiteralPath (Join-Path $resolved 'config\roblox-toolchain.lock.json') -PathType Leaf)) {
        throw "Repository root does not contain the Roblox toolchain lock: $resolved"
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

function Test-ChildPath {
    param(
        [Parameter(Mandatory = $true)][string] $Parent,
        [Parameter(Mandatory = $true)][string] $Child
    )

    $parentFull = [IO.Path]::GetFullPath($Parent).TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
    $childFull = [IO.Path]::GetFullPath($Child)
    return $childFull.StartsWith($parentFull, [StringComparison]::OrdinalIgnoreCase)
}

function Test-PathWithoutReparsePoints {
    param(
        [Parameter(Mandatory = $true)][string] $Parent,
        [Parameter(Mandatory = $true)][string] $Child
    )

    if (-not (Test-ChildPath -Parent $Parent -Child $Child)) {
        return $false
    }

    $parentFull = [IO.Path]::GetFullPath($Parent).TrimEnd([IO.Path]::DirectorySeparatorChar)
    $childFull = [IO.Path]::GetFullPath($Child)
    $current = $parentFull
    $paths = @($parentFull)
    $relative = $childFull.Substring($parentFull.Length).TrimStart([IO.Path]::DirectorySeparatorChar)
    foreach ($segment in @($relative -split '[\\/]')) {
        if ([string]::IsNullOrWhiteSpace($segment)) {
            continue
        }
        $current = Join-Path $current $segment
        $paths += $current
    }

    foreach ($path in $paths) {
        if (-not (Test-Path -LiteralPath $path)) {
            return $false
        }
        $item = Get-Item -LiteralPath $path -Force
        if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
            return $false
        }
    }
    return $true
}

function Get-FileSha256Hex {
    param([Parameter(Mandatory = $true)][string] $Path)

    $stream = [IO.File]::OpenRead($Path)
    $sha256 = [Security.Cryptography.SHA256]::Create()
    try {
        return ([BitConverter]::ToString($sha256.ComputeHash($stream))).Replace('-', '').ToLowerInvariant()
    }
    finally {
        $sha256.Dispose()
        $stream.Dispose()
    }
}

function Assert-LockContract {
    param([Parameter(Mandatory = $true)] $Lock)

    if ($Lock.schemaVersion -ne 1) {
        throw "Unsupported Roblox toolchain lock schema: $($Lock.schemaVersion)"
    }

    if (-not [string]::Equals([string]$Lock.pathBase, 'repositoryParent', [StringComparison]::Ordinal)) {
        throw "Unexpected toolchain path base: $($Lock.pathBase)"
    }
    $configuredToolsRoot = ([string]$Lock.toolsRoot).Replace('/', '\')
    $configuredRokitRoot = ([string]$Lock.rokitRoot).Replace('/', '\')
    if (-not [string]::Equals($configuredToolsRoot, 'Tools', [StringComparison]::OrdinalIgnoreCase)) {
        throw "Unexpected portable tools root: $($Lock.toolsRoot)"
    }
    if (-not [string]::Equals($configuredRokitRoot, 'Tools\rokit-home', [StringComparison]::OrdinalIgnoreCase)) {
        throw "Unexpected Rokit root: $($Lock.rokitRoot)"
    }

    $tools = @($Lock.portableTools)
    if ($tools.Count -ne $probeContracts.Count) {
        throw "Toolchain lock must contain exactly $($probeContracts.Count) portable tool records; found $($tools.Count)."
    }

    $seen = @{}
    foreach ($tool in $tools) {
        $fields = @($tool.PSObject.Properties.Name)
        foreach ($requiredField in @(
                'id',
                'required',
                'version',
                'installDirectory',
                'executable',
                'executableSha256',
                'versionArguments',
                'outputContains'
            )) {
            if ($fields -notcontains $requiredField) {
                throw "Portable tool record is missing '$requiredField'."
            }
        }

        $id = [string]$tool.id
        if (-not $probeContracts.Contains($id)) {
            throw "Unexpected portable tool id: $id"
        }
        if ($seen.ContainsKey($id)) {
            throw "Duplicate portable tool id: $id"
        }
        $seen[$id] = $true

        $contract = $probeContracts[$id]
        if ($tool.required -isnot [bool] -or [bool]$tool.required -ne [bool]$contract.Required) {
            throw "Portable tool '$id' has an invalid required flag."
        }
        if (-not [string]::Equals([string]$tool.version, [string]$contract.Version, [StringComparison]::Ordinal)) {
            throw "Portable tool '$id' has an unexpected version: $($tool.version)"
        }
        if ([string]$tool.executableSha256 -notmatch '^[a-fA-F0-9]{64}$') {
            throw "Portable tool '$id' has an invalid executable SHA-256."
        }

        foreach ($relativeName in @([string]$tool.installDirectory, [string]$tool.executable)) {
            if (
                [string]::IsNullOrWhiteSpace($relativeName) -or
                $relativeName -in @('.', '..') -or
                [IO.Path]::IsPathRooted($relativeName) -or
                $relativeName -ne [IO.Path]::GetFileName($relativeName)
            ) {
                throw "Portable tool '$id' contains an unsafe path component: $relativeName"
            }
        }

        $configuredArguments = @($tool.versionArguments | ForEach-Object { [string]$_ })
        if (($configuredArguments -join "`0") -ne (@($contract.Arguments) -join "`0")) {
            throw "Portable tool '$id' has a non-approved version probe."
        }
        if (-not [string]::Equals([string]$tool.outputContains, [string]$contract.OutputContains, [StringComparison]::Ordinal)) {
            throw "Portable tool '$id' has a non-approved version output contract."
        }
    }

    foreach ($expectedId in $probeContracts.Keys) {
        if (-not $seen.ContainsKey($expectedId)) {
            throw "Portable tool lock is missing '$expectedId'."
        }
    }

    if (-not [string]::Equals([string]$Lock.rojoPlugin.relativeToLocalAppData, 'Roblox\Plugins\RojoManagedPlugin.rbxm', [StringComparison]::OrdinalIgnoreCase)) {
        throw 'Unexpected Rojo managed-plugin path.'
    }
    if ([string]$Lock.rojoPlugin.installedSha256 -notmatch '^[a-fA-F0-9]{64}$') {
        throw 'Rojo managed-plugin hash is invalid.'
    }
}

function Invoke-BoundedTaskKill {
    param(
        [Parameter(Mandatory = $true)][string] $TaskKillPath,
        [Parameter(Mandatory = $true)][int] $TargetProcessId
    )

    $startInfo = New-Object Diagnostics.ProcessStartInfo
    $startInfo.FileName = $TaskKillPath
    $startInfo.Arguments = "/PID $TargetProcessId /T /F"
    $startInfo.UseShellExecute = $false
    $startInfo.CreateNoWindow = $true
    $startInfo.RedirectStandardOutput = $true
    $startInfo.RedirectStandardError = $true

    $killer = New-Object Diagnostics.Process
    $killer.StartInfo = $startInfo
    $started = $false
    try {
        if (-not $killer.Start()) {
            return $false
        }
        $started = $true
        if (-not $killer.WaitForExit(5000)) {
            $killer.Kill()
            $null = $killer.WaitForExit(1000)
            return $false
        }
        return $killer.ExitCode -eq 0
    }
    finally {
        if ($started -and -not $killer.HasExited) {
            $killer.Kill()
            $null = $killer.WaitForExit(1000)
        }
        $killer.Dispose()
    }
}

function Stop-ProcessTree {
    param([Parameter(Mandatory = $true)][Diagnostics.Process] $Process)

    if ($Process.HasExited) {
        return
    }

    $taskkill = Join-Path $env:SystemRoot 'System32\taskkill.exe'
    $treeKillFailure = $null
    if (Test-Path -LiteralPath $taskkill -PathType Leaf) {
        try {
            if (-not (Invoke-BoundedTaskKill -TaskKillPath $taskkill -TargetProcessId $Process.Id)) {
                $treeKillFailure = 'taskkill returned a non-zero exit code or exceeded its timeout.'
            }
        }
        catch {
            $treeKillFailure = "taskkill failed: $($_.Exception.Message)"
        }
    }
    else {
        $treeKillFailure = "taskkill is unavailable at $taskkill"
    }

    if (-not $Process.WaitForExit(2000)) {
        try {
            $Process.Kill()
        }
        catch {
            if (-not $Process.HasExited) {
                throw "Could not terminate timed-out process $($Process.Id): $($_.Exception.Message)"
            }
        }
        if (-not $Process.WaitForExit(2000)) {
            throw "Timed-out process $($Process.Id) did not exit after bounded termination."
        }
    }

    if ($null -ne $treeKillFailure) {
        throw "Direct process cleanup completed, but descendant cleanup was not verified: $treeKillFailure"
    }
}

function Invoke-BoundedProcess {
    param(
        [Parameter(Mandatory = $true)][string] $FilePath,
        [Parameter(Mandatory = $true)][string[]] $Arguments,
        [int] $TimeoutMilliseconds = 10000,
        [int] $MaximumOutputCharacters = 16384,
        [switch] $ForceTimeout
    )

    $startInfo = New-Object Diagnostics.ProcessStartInfo
    $startInfo.FileName = $FilePath
    $startInfo.Arguments = ($Arguments -join ' ')
    $startInfo.UseShellExecute = $false
    $startInfo.CreateNoWindow = $true
    $startInfo.RedirectStandardOutput = $true
    $startInfo.RedirectStandardError = $true

    $process = New-Object Diagnostics.Process
    $process.StartInfo = $startInfo
    $started = $false
    try {
        if (-not $process.Start()) {
            throw "Process did not start: $FilePath"
        }
        $started = $true
        $stdoutTask = $process.StandardOutput.ReadToEndAsync()
        $stderrTask = $process.StandardError.ReadToEndAsync()
        if ($ForceTimeout) {
            if (-not $process.HasExited) {
                Stop-ProcessTree -Process $process
            }
            throw "Process timed out after $TimeoutMilliseconds ms (forced deterministic test path): $FilePath"
        }
        if (-not $process.WaitForExit($TimeoutMilliseconds)) {
            Stop-ProcessTree -Process $process
            throw "Process timed out after $TimeoutMilliseconds ms: $FilePath"
        }
        $stdout = $stdoutTask.GetAwaiter().GetResult()
        $stderr = $stderrTask.GetAwaiter().GetResult()
        $combinedOutput = ($stdout + [Environment]::NewLine + $stderr).Trim()
        if ($combinedOutput.Length -gt $MaximumOutputCharacters) {
            $combinedOutput = $combinedOutput.Substring(0, $MaximumOutputCharacters) + [Environment]::NewLine + '[output truncated]'
        }
        return [PSCustomObject]@{
            ExitCode = $process.ExitCode
            Output = $combinedOutput
        }
    }
    finally {
        if ($started -and -not $process.HasExited) {
            Stop-ProcessTree -Process $process
        }
        $process.Dispose()
    }
}

function New-CheckResult {
    param(
        [Parameter(Mandatory = $true)][string] $Id,
        [Parameter(Mandatory = $true)][bool] $Required,
        [Parameter(Mandatory = $true)][string] $Status,
        [Parameter(Mandatory = $true)][string] $Detail,
        [string] $Path = $null,
        [string] $Version = $null
    )

    return [PSCustomObject]@{
        id = $Id
        required = $Required
        status = $Status
        detail = $Detail
        path = $Path
        version = $Version
    }
}

function Test-PortableTool {
    param(
        [Parameter(Mandatory = $true)] $Tool,
        [Parameter(Mandatory = $true)][string] $ToolsRoot,
        [Parameter(Mandatory = $true)][int] $TimeoutMilliseconds,
        [switch] $ForceTimeout
    )

    $toolPath = Join-Path $ToolsRoot (Join-Path ([string]$Tool.installDirectory) ([string]$Tool.executable))
    if (-not (Test-ChildPath -Parent $ToolsRoot -Child $toolPath)) {
        return New-CheckResult -Id $Tool.id -Required $Tool.required -Status 'invalid_path' -Detail 'Configured executable escapes the tools root.' -Path $toolPath -Version $Tool.version
    }
    if (-not (Test-Path -LiteralPath $toolPath -PathType Leaf)) {
        return New-CheckResult -Id $Tool.id -Required $Tool.required -Status 'missing' -Detail 'Pinned executable is missing.' -Path $toolPath -Version $Tool.version
    }
    if (-not (Test-PathWithoutReparsePoints -Parent $ToolsRoot -Child $toolPath)) {
        return New-CheckResult -Id $Tool.id -Required $Tool.required -Status 'invalid_path' -Detail 'Pinned executable path contains a reparse point.' -Path $toolPath -Version $Tool.version
    }

    $actualHash = Get-FileSha256Hex -Path $toolPath
    $expectedHash = ([string]$Tool.executableSha256).ToLowerInvariant()
    if ($actualHash -ne $expectedHash) {
        return New-CheckResult -Id $Tool.id -Required $Tool.required -Status 'hash_mismatch' -Detail "Expected $expectedHash but found $actualHash." -Path $toolPath -Version $Tool.version
    }

    try {
        $probe = $probeContracts[[string]$Tool.id]
        $versionResult = Invoke-BoundedProcess -FilePath $toolPath -Arguments @($probe.Arguments) -TimeoutMilliseconds $TimeoutMilliseconds -ForceTimeout:$ForceTimeout
    }
    catch {
        return New-CheckResult -Id $Tool.id -Required $Tool.required -Status 'execution_failed' -Detail $_.Exception.Message -Path $toolPath -Version $Tool.version
    }
    if ($versionResult.ExitCode -ne 0) {
        return New-CheckResult -Id $Tool.id -Required $Tool.required -Status 'execution_failed' -Detail "Version probe exited with code $($versionResult.ExitCode)." -Path $toolPath -Version $Tool.version
    }
    if ($versionResult.Output -notlike "*$($probe.OutputContains)*") {
        return New-CheckResult -Id $Tool.id -Required $Tool.required -Status 'version_mismatch' -Detail "Version probe did not contain '$($probe.OutputContains)'." -Path $toolPath -Version $Tool.version
    }

    return New-CheckResult -Id $Tool.id -Required $Tool.required -Status 'ready' -Detail 'Executable hash and bounded version probe match the lock.' -Path $toolPath -Version $Tool.version
}

function Test-RojoPlugin {
    param([Parameter(Mandatory = $true)] $Plugin)

    $localAppData = [Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)
    $pluginPath = Join-Path $localAppData ([string]$Plugin.relativeToLocalAppData)
    if (-not (Test-ChildPath -Parent $localAppData -Child $pluginPath)) {
        return New-CheckResult -Id 'rojo-plugin' -Required $true -Status 'invalid_path' -Detail 'Configured plugin path escapes LocalAppData.' -Path $pluginPath
    }
    if (-not (Test-Path -LiteralPath $pluginPath -PathType Leaf)) {
        return New-CheckResult -Id 'rojo-plugin' -Required $true -Status 'missing' -Detail 'The official Rojo-managed plugin is missing.' -Path $pluginPath
    }
    if (-not (Test-PathWithoutReparsePoints -Parent $localAppData -Child $pluginPath)) {
        return New-CheckResult -Id 'rojo-plugin' -Required $true -Status 'invalid_path' -Detail 'Managed plugin path contains a reparse point.' -Path $pluginPath
    }

    $actualHash = Get-FileSha256Hex -Path $pluginPath
    $expectedHash = ([string]$Plugin.installedSha256).ToLowerInvariant()
    if ($actualHash -ne $expectedHash) {
        return New-CheckResult -Id 'rojo-plugin' -Required $true -Status 'hash_mismatch' -Detail "Expected $expectedHash but found $actualHash." -Path $pluginPath
    }
    return New-CheckResult -Id 'rojo-plugin' -Required $true -Status 'ready' -Detail "Installed by $($Plugin.installedBy); runtime connection remains a separate Studio validation." -Path $pluginPath
}

$repositoryRoot = Get-RepositoryRoot
$defaultLockPath = Join-Path $repositoryRoot 'config\roblox-toolchain.lock.json'
if ([string]::IsNullOrWhiteSpace($LockPath)) {
    $LockPath = $defaultLockPath
}
$lockPath = (Resolve-Path -LiteralPath $LockPath -ErrorAction Stop).Path
$lock = Get-Content -LiteralPath $lockPath -Raw | ConvertFrom-Json
$previousPath = [Environment]::GetEnvironmentVariable('PATH', 'Process')
$hadRokitRoot = Test-Path -LiteralPath 'Env:ROKIT_ROOT'
$previousRokitRoot = [Environment]::GetEnvironmentVariable('ROKIT_ROOT', 'Process')
$results = @()
$exitCode = 0

try {
    Assert-LockContract -Lock $lock
    $resolvedToolsRoot = Resolve-ToolsRoot -RepositoryRoot $repositoryRoot -ConfiguredToolsRoot $ToolsRoot
    if (-not (Test-Path -LiteralPath $resolvedToolsRoot -PathType Container)) {
        throw "Portable tools root is missing: $resolvedToolsRoot"
    }
    if (-not (Test-PathWithoutReparsePoints -Parent (Split-Path -Parent $resolvedToolsRoot) -Child $resolvedToolsRoot)) {
        throw "Portable tools root contains a reparse point: $resolvedToolsRoot"
    }
    $rokitRoot = Join-Path $resolvedToolsRoot 'rokit-home'
    if (-not (Test-Path -LiteralPath $rokitRoot -PathType Container)) {
        throw "Rokit root is missing: $rokitRoot"
    }
    if (-not (Test-PathWithoutReparsePoints -Parent $resolvedToolsRoot -Child $rokitRoot)) {
        throw "Rokit root escapes the tools root or contains a reparse point: $rokitRoot"
    }

    $toolDirectories = @($lock.portableTools | ForEach-Object { Join-Path $resolvedToolsRoot ([string]$_.installDirectory) } | Select-Object -Unique)
    foreach ($toolDirectory in $toolDirectories) {
        if (
            (Test-Path -LiteralPath $toolDirectory) -and
            (
                -not (Test-Path -LiteralPath $toolDirectory -PathType Container) -or
                -not (Test-PathWithoutReparsePoints -Parent $resolvedToolsRoot -Child $toolDirectory)
            )
        ) {
            throw "Portable tool directory is not a safe directory under the tools root: $toolDirectory"
        }
    }
    $separator = [string][IO.Path]::PathSeparator
    $env:PATH = (($toolDirectories + @($previousPath)) -join $separator)
    $env:ROKIT_ROOT = $rokitRoot

    foreach ($tool in @($lock.portableTools)) {
        $forceTimeout = $TestOnlyForceRokitTimeout -and [string]$tool.id -eq 'rokit'
        $results += Test-PortableTool -Tool $tool -ToolsRoot $resolvedToolsRoot -TimeoutMilliseconds $ProbeTimeoutMilliseconds -ForceTimeout:$forceTimeout
    }
    $results += Test-RojoPlugin -Plugin $lock.rojoPlugin

    $failedRequired = @($results | Where-Object { $_.required -and $_.status -ne 'ready' })
    if ($failedRequired.Count -gt 0) {
        $exitCode = 1
    }

    $report = [PSCustomObject]@{
        schemaVersion = 1
        scope = 'portable_roblox_toolchain'
        ready = ($exitCode -eq 0)
        phase4Complete = $false
        lockPath = $lockPath
        toolsRoot = $resolvedToolsRoot
        processPathOnly = $true
        checks = $results
        limitations = @(
            'Roblox Studio discovery and signature verification are recorded separately because Studio is user-scoped and auto-updating.',
            'Rojo plugin installation does not prove a live Studio connection.',
            'Jest Roblox state is outside this doctor; use the isolated smoke-project package and Studio gates.'
        )
    }

    if ($Json) {
        $report | ConvertTo-Json -Depth 6
    }
    else {
        Write-Host 'RBX Control Roblox Toolchain Doctor'
        foreach ($check in $results) {
            Write-Host ("[{0}] {1} {2} - {3}" -f $check.status.ToUpperInvariant(), $check.id, $check.version, $check.detail)
        }
        Write-Host "Process-only PATH: true"
        Write-Host "Portable tool scope ready: $($report.ready)"
    }
}
catch {
    [Console]::Error.WriteLine("Roblox toolchain doctor failed: $($_.Exception.Message)")
    $exitCode = 1
}
finally {
    [Environment]::SetEnvironmentVariable('PATH', $previousPath, 'Process')
    if ($hadRokitRoot) {
        [Environment]::SetEnvironmentVariable('ROKIT_ROOT', $previousRokitRoot, 'Process')
    }
    else {
        Remove-Item -LiteralPath 'Env:ROKIT_ROOT' -ErrorAction SilentlyContinue
    }
}

exit $exitCode
