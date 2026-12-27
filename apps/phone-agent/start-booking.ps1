param([switch]$TwoCallers, [switch]$PatientPin, [int]$ApiPort = 4101, [int]$PhonePort = 5003)
if ($PatientPin) { throw 'PIN booking is restricted to synthetic tests pending provider validation.' }
$ErrorActionPreference = 'Stop'
$demo = (Join-Path $env:TEMP 'swagat-exotel-demo').Replace('\','/')
$env:MOCK_API_PORT = "$ApiPort"
$health = Invoke-RestMethod "http://127.0.0.1:$ApiPort/health"
if ($health.profile -ne 'care' -or $health.mode -ne 'mock') { throw 'The Care mock API is required.' }
if ([bool]$health.patientPin -ne [bool]$PatientPin) { throw 'Phone and API PIN modes must match.' }
$slots = Invoke-RestMethod "http://127.0.0.1:$ApiPort/v1/slots"
if (!$slots.Count) { throw 'No available slots in the mock API.' }

try {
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
    $body = @{ model='gpt-4.1-mini'; input='Reply OK'; store=$false; max_output_tokens=16 } | ConvertTo-Json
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
    Write-Host "Sarvam speech check passed. Starting booking agent on port $PhonePort."
    uv run --offline --env-file "$demo/demo.env" --script "$PSScriptRoot/exotel_greeting.py" "$demo/greeting.wav" --sarvam --demo-booking --handoff --port $PhonePort --rate-limit-audio "$demo/rate-limit.wav"
} finally {
    Remove-Item Env:OPENAI_API_KEY,Env:SARVAM_API_KEY -ErrorAction SilentlyContinue
    $firstId = Read-Host 'First Care patient ID'
    $first = Read-Host "Test phone for patient $firstId"
    $env:SWAGAT_DEMO_CALLER_MAP = "$first=$firstId"
    if ($TwoCallers) { Remove-Item Env:SWAGAT_DEMO_CALLER_MAP -ErrorAction SilentlyContinue }
}
