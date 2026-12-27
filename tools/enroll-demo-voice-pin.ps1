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

$dateOfBirth = Read-Host 'Date of birth from the synthetic identification (YYYY-MM-DD)'
if ((Read-Host 'Type VERIFIED after checking the synthetic photo ID in person') -cne 'VERIFIED') {
    throw 'Complete the synthetic photo ID check before enrolling a PIN.'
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

    if (([uri]$apiUrl).Host -notin @('localhost', '127.0.0.1', '[::1]')) {
        throw 'The synthetic enrollment tool requires a loopback API.'
    }
    $headers = @{ Authorization = 'Bearer ' + $receptionToken }
    $identity = @{ patientId = $patientId; dateOfBirth = $dateOfBirth; identityCheck = 'IN_PERSON_PHOTO_ID' }
    try {
        $verified = Invoke-RestMethod -Method Post -Uri ($apiUrl.TrimEnd('/') + '/staff/voice-pin/verify-identity') `
            -Headers $headers -MaximumRedirection 0 -ContentType 'application/json' -Body ($identity | ConvertTo-Json -Compress)
        $body = @{ patientId = $patientId; pin = $pin; verificationId = $verified.verificationId } | ConvertTo-Json -Compress
        $null = Invoke-RestMethod -Method Post -Uri ($apiUrl.TrimEnd('/') + '/staff/voice-pin') `
            -Headers @{ Authorization = 'Bearer ' + $receptionToken } `
            -MaximumRedirection 0 -ContentType 'application/json' -Body $body
    }
    catch {
        throw 'PIN enrollment failed. Check the local API, synthetic identity details and reception credential.'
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
