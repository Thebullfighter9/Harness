function Resolve-RbxControlAbsoluteLocalPath {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string] $Path,
        [Parameter(Mandatory = $true)][string] $DisplayName
    )

    $errorMessage = "$DisplayName must be an absolute local path."
    if ([string]::IsNullOrWhiteSpace($Path)) {
        throw $errorMessage
    }

    $normalized = $Path.Replace('/', '\')
    $colonCount = ([regex]::Matches($normalized, ':')).Count
    if (
        $normalized -notmatch '^[A-Za-z]:\\' -or
        $colonCount -ne 1 -or
        $normalized -match '(^|\\)\.{1,2}(\\|$)' -or
        $normalized -match '[\x00-\x1f]'
    ) {
        throw $errorMessage
    }

    try {
        $resolved = [IO.Path]::GetFullPath($normalized)
    }
    catch {
        throw $errorMessage
    }
    if ($resolved -notmatch '^[A-Za-z]:\\' -or ([regex]::Matches($resolved, ':')).Count -ne 1) {
        throw $errorMessage
    }
    return $resolved
}
