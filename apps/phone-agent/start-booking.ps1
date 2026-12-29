param([switch]$AccountBooking, [switch]$LowLatency, [switch]$TwoCallers, [switch]$PatientPin, [int]$ApiPort = 4101, [int]$PhonePort = 5003)
if ($PatientPin) { throw 'PIN booking is restricted to synthetic tests pending provider validation.' }
$ErrorActionPreference = 'Stop'
$demo = (Join-Path $env:TEMP 'swagat-exotel-demo').Replace('\','/')
if ($AccountBooking) {
    if ($TwoCallers) { throw 'Account booking supports one mapped demo caller.' }
    if (!$PSBoundParameters.ContainsKey('PhonePort')) { $PhonePort = 5002 }
    foreach ($file in 'account.env','greeting.wav','rate-limit.wav') {
        if (!(Test-Path -LiteralPath "$demo/$file" -PathType Leaf)) { throw "Missing $file in the demo folder." }
    }
    $settings = @{}
    foreach ($line in Get-Content -LiteralPath "$demo/account.env" -Encoding utf8) {
        if ($line -match '^\s*(OPENAI_API_KEY|SARVAM_API_KEY|SWAGAT_EXOTEL_HANDOFF_TOKEN|SWAGAT_BOOKING_ORIGIN|SWAGAT_BOOKING_PASSWORD|SWAGAT_DEMO_CALLER_MAP|EXOTEL_GREETING_ROUTE_TOKEN|SWAGAT_OPENAI_MODEL)\s*=\s*(.*)$') {
            $settings[$Matches[1]] = $Matches[2].Trim().Trim('"', "'")
        }
    }
    foreach ($name in 'OPENAI_API_KEY','SARVAM_API_KEY','SWAGAT_BOOKING_ORIGIN','SWAGAT_BOOKING_PASSWORD','SWAGAT_DEMO_CALLER_MAP','EXOTEL_GREETING_ROUTE_TOKEN') {
        if (!$settings[$name]) { throw "Set $name in account.env." }
    }
} else {
    $env:MOCK_API_PORT = "$ApiPort"
    $health = Invoke-RestMethod "http://127.0.0.1:$ApiPort/health"
    if ($health.profile -ne 'care' -or $health.mode -ne 'mock') { throw 'The Care mock API is required.' }
    if ([bool]$health.patientPin -ne [bool]$PatientPin) { throw 'Phone and API PIN modes must match.' }
    $slots = Invoke-RestMethod "http://127.0.0.1:$ApiPort/v1/slots"
    if (!$slots.Count) { throw 'No available slots in the mock API.' }
}
$previousOpenAI = $env:OPENAI_API_KEY
$previousSarvam = $env:SARVAM_API_KEY
$previousHandoff = $env:SWAGAT_EXOTEL_HANDOFF_TOKEN
$previousLatency = $env:SWAGAT_LOW_LATENCY
$previousModel = $env:SWAGAT_OPENAI_MODEL
$previousCallers = $env:SWAGAT_DEMO_CALLER_MAP
$previousOrigin = $env:SWAGAT_BOOKING_ORIGIN
$previousPassword = $env:SWAGAT_BOOKING_PASSWORD
$previousRoute = $env:EXOTEL_GREETING_ROUTE_TOKEN

try {
    if ($AccountBooking) {
        $env:OPENAI_API_KEY = $settings['OPENAI_API_KEY']
        $env:SARVAM_API_KEY = $settings['SARVAM_API_KEY']
        $env:SWAGAT_EXOTEL_HANDOFF_TOKEN = $settings['SWAGAT_EXOTEL_HANDOFF_TOKEN']
        $env:SWAGAT_OPENAI_MODEL = $settings['SWAGAT_OPENAI_MODEL']
        $env:SWAGAT_LOW_LATENCY = if ($LowLatency) { '1' } else { '0' }
        $env:SWAGAT_DEMO_CALLER_MAP = $settings['SWAGAT_DEMO_CALLER_MAP']
        $env:SWAGAT_BOOKING_ORIGIN = $settings['SWAGAT_BOOKING_ORIGIN']
        $env:SWAGAT_BOOKING_PASSWORD = $settings['SWAGAT_BOOKING_PASSWORD']
        $env:EXOTEL_GREETING_ROUTE_TOKEN = $settings['EXOTEL_GREETING_ROUTE_TOKEN']
    } else {
        $firstId = Read-Host 'First Care patient ID'
        $first = Read-Host "Test phone for patient $firstId"
        $env:SWAGAT_DEMO_CALLER_MAP = "$first=$firstId"
        if ($TwoCallers) {
            $secondId = Read-Host 'Second Care patient ID'
            $second = Read-Host "Test phone for patient $secondId"
            $env:SWAGAT_DEMO_CALLER_MAP = "$first=$firstId,$second=$secondId"
        }
        $env:OPENAI_API_KEY = [Net.NetworkCredential]::new('', (Read-Host 'OpenAI key' -AsSecureString)).Password.Trim()
        $env:SARVAM_API_KEY = [Net.NetworkCredential]::new('', (Read-Host 'Sarvam key' -AsSecureString)).Password.Trim()
    }
    $model = 'gpt-4.1-mini'
    if ($AccountBooking) {
        $model = if ($env:SWAGAT_OPENAI_MODEL) { $env:SWAGAT_OPENAI_MODEL } else { 'gpt-6-luna' }
    }
    $check = @{ model=$model; input='Reply OK'; store=$false; max_output_tokens=128 }
    if ($model -eq 'gpt-6-luna') { $check.reasoning = @{effort='none'} }
    $body = $check | ConvertTo-Json
    try {
        Invoke-RestMethod 'https://api.openai.com/v1/responses' -Method Post -ContentType 'application/json' -Body $body -Headers @{Authorization="Bearer $env:OPENAI_API_KEY"} | Out-Null
    } catch {
        if ([int]$_.Exception.Response.StatusCode -eq 429) {
            $reason = $null
            try { $reason = ($_.ErrorDetails.Message | ConvertFrom-Json).error.code } catch {}
            if ($reason -eq 'insufficient_quota') {
                throw 'OpenAI quota exhausted. Ask the project owner to check API credits and billing limits.'
            }
            if ($reason -eq 'rate_limit_exceeded') {
                throw 'OpenAI rate limit reached. Wait a minute before retrying.'
            }
            throw 'OpenAI returned 429. Check project usage and rate limits with the project owner.'
        }
        throw "OpenAI check failed ($($_.Exception.Response.StatusCode)). Check the key and Responses Write access."
    }
    Write-Host 'OpenAI check passed.'
    $welcome = if ($PatientPin) {
         'Welcome to Swagat. If you are new, say new patient. Otherwise, enter your patient ID followed by hash. You can also ask for a nurse.'
     } else { 'Welcome to Swagat.' }
     $speech = @{text=$welcome; model='bulbul:v3'; speaker='shubh'; target_language_code='en-IN'; speech_sample_rate=8000; output_audio_codec='wav'} | ConvertTo-Json
    try {
        $result = Invoke-RestMethod 'https://api.sarvam.ai/text-to-speech' -Method Post -ContentType 'application/json' -Body $speech -Headers @{'api-subscription-key'=$env:SARVAM_API_KEY}
        if (!$result.audios[0]) { throw 'Missing audio' }
    } catch {
        throw "Sarvam speech check failed ($($_.Exception.Response.StatusCode)). Check the key and credits."
    }
    Write-Host 'Sarvam speech check passed.'
    if ($AccountBooking) {
        $handoffArgs = @()
        if ($env:SWAGAT_EXOTEL_HANDOFF_TOKEN) {
            $origin = [uri]$settings['SWAGAT_BOOKING_ORIGIN']
            if ($origin.Scheme -ne 'https' -or $origin.UserInfo -or $origin.GetLeftPart('Authority') -ne $settings['SWAGAT_BOOKING_ORIGIN']) {
                throw 'Use the HTTPS portal origin without a path or credentials.'
            }
            if ($env:SWAGAT_EXOTEL_HANDOFF_TOKEN.Length -lt 32) { throw 'Invalid portal handoff token.' }
            try {
                $ready = Invoke-RestMethod "$($settings['SWAGAT_BOOKING_ORIGIN'])/exotel-handoff/status" -Headers @{'x-swagat-handoff'=$env:SWAGAT_EXOTEL_HANDOFF_TOKEN} -MaximumRedirection 0 -TimeoutSec 10
                if ($ready.enabled -ne $true) { throw 'Handoff disabled.' }
            } catch { throw 'Portal handoff verification failed.' }
            $handoffArgs = @('--handoff')
            Write-Host 'Portal handoff verified.'
            if (!(Test-Path -LiteralPath "$demo/hold-message.wav")) {
                $holdSpeech = $speech | ConvertFrom-Json
                $holdSpeech.text = 'Please stay on the line while we connect you to a nurse.'
                $announcement = Invoke-RestMethod 'https://api.sarvam.ai/text-to-speech' -Method Post -ContentType 'application/json' -Body ($holdSpeech | ConvertTo-Json) -Headers @{'api-subscription-key'=$env:SARVAM_API_KEY}
                [IO.File]::WriteAllBytes("$demo/hold-message.wav", [Convert]::FromBase64String($announcement.audios[0]))
            }
        } else {
            Write-Host 'Booking only. Set SWAGAT_EXOTEL_HANDOFF_TOKEN for nurse transfers.'
        }
        if ($env:SWAGAT_DEMO_CALLER_MAP -notmatch '^(?:\+?91|0)?[0-9]{10}=[0-9]+$' -or
            $env:EXOTEL_GREETING_ROUTE_TOKEN -notmatch '^[a-zA-Z0-9]{24,}$') {
            throw 'Check the single demo caller mapping and private Exotel route token.'
        }
        $listener = Get-NetTCPConnection -LocalPort $PhonePort -State Listen -ErrorAction SilentlyContinue
        if ($listener) {
            $old = Get-CimInstance Win32_Process -Filter "ProcessId=$($listener.OwningProcess)"
            if ($old.CommandLine -notmatch 'exotel_greeting.py' -or $old.CommandLine -notmatch '--account-booking' -or $old.CommandLine -notmatch '--sarvam') {
                throw "Port $PhonePort is in use by a different process."
            }
            if (Get-NetTCPConnection -LocalPort $PhonePort -State Established -ErrorAction SilentlyContinue) {
                throw 'A call is active. Wait until it ends.'
            }
            Stop-Process -Id $old.ProcessId -ErrorAction Stop
        }
        Write-Host "Starting account booking on port $PhonePort."
        uv run --offline --script "$PSScriptRoot/exotel_greeting.py" "$demo/greeting.wav" --sarvam --demo-booking --account-booking --port $PhonePort --rate-limit-audio "$demo/rate-limit.wav" @handoffArgs
        if ($LASTEXITCODE) { throw 'Account agent exited unsuccessfully.' }
        return
    }
    Write-Host "Starting booking agent on port $PhonePort."
    uv run --offline --env-file "$demo/demo.env" --script "$PSScriptRoot/exotel_greeting.py" "$demo/greeting.wav" --sarvam --demo-booking --handoff --port $PhonePort --rate-limit-audio "$demo/rate-limit.wav"
} finally {
    $env:OPENAI_API_KEY = $previousOpenAI
    $env:SARVAM_API_KEY = $previousSarvam
    $env:SWAGAT_EXOTEL_HANDOFF_TOKEN = $previousHandoff
    $env:SWAGAT_LOW_LATENCY = $previousLatency
    $env:SWAGAT_OPENAI_MODEL = $previousModel
    $env:SWAGAT_DEMO_CALLER_MAP = $previousCallers
    $env:SWAGAT_BOOKING_ORIGIN = $previousOrigin
    $env:SWAGAT_BOOKING_PASSWORD = $previousPassword
    $env:EXOTEL_GREETING_ROUTE_TOKEN = $previousRoute
}
