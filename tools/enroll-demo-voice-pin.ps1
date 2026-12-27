$ErrorActionPreference = 'Stop'

$envPath = Join-Path (Get-Location) '.env'
if (-not (Test-Path -LiteralPath $envPath)) {
    throw 'Run this from the Swagat repository root, where .env is stored.'
}

$settings = @{}
foreach ($line in Get-Content -LiteralPath $envPath) {
    if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$') {
        $settings[$Matches[1]] = $Matches[2].Trim('"', "'")
    }
}

$patientId = Read-Host 'Synthetic patient ID (200001 to 200006)'
if ($patientId -notmatch '^20000[1-6]$') {
    throw 'Choose one of the six synthetic patient IDs: 200001 to 200006.'
}

$securePin = Read-Host 'Patient-chosen six-digit PIN' -AsSecureString
$pinPointer = [IntPtr]::Zero
try {
    $pinPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($securePin)
    $pin = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pinPointer)
    if ($pin -notmatch '^[0-9]{6}$') {
        throw 'PIN must contain exactly six digits.'
    }

    $apiUrl = $settings['SWAGAT_API_URL']
    if (-not $apiUrl) { $apiUrl = 'http://127.0.0.1:4100/v1' }
    $receptionToken = $settings['SWAGAT_PIN_RECEPTION_TOKEN']
    if (-not $receptionToken) { throw 'SWAGAT_PIN_RECEPTION_TOKEN is missing from .env.' }

    $body = @{ patientId = $patientId; pin = $pin } | ConvertTo-Json -Compress
    try {
        $null = Invoke-RestMethod -Method Post -Uri ($apiUrl.TrimEnd('/') + '/staff/voice-pin') `
            -Headers @{ Authorization = 'Bearer ' + $receptionToken } `
            -ContentType 'application/json' -Body $body
    }
    catch {
        throw 'PIN enrollment failed. Confirm the local API is running, the patient ID is valid, and .env has the separate reception token.'
    }
    Write-Host "PIN enrolled for synthetic patient $patientId. The PIN was not displayed."
}
finally {
    if ($pinPointer -ne [IntPtr]::Zero) {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pinPointer)
    }
    if ($securePin) { $securePin.Dispose() }
    $pin = $null
    $body = $null
}
